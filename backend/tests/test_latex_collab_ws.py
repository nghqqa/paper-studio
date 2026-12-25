# -*- coding: utf-8 -*-
"""Phase 2D 测试：LaTeX Yjs CRDT 实时多人协同 + 权限隔离 + 外部写回同步 + 人工建议排除 AI 披露。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from pycrdt import (
    Doc,
    Text,
    YMessageType,
    YSyncMessageType,
    create_awareness_message,
    create_sync_message,
    create_update_message,
    handle_sync_message,
    read_message,
    write_var_uint,
)
from starlette.websockets import WebSocketDisconnect

from app import config
from app.domain import latex_collab
from app.domain import paper_proposals as pp
from app.main import app


def _make_latex_project(tmp_path, pid: str = "collab-demo", main_text: str = "Hello LaTeX\n"):
    pdir = tmp_path / pid
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "studio.json").write_text(
        json.dumps(
            {
                "id": pid,
                "title": "Collab Test Paper",
                "document_type": "paper",
                "source_format": "latex",
                "latex": {"main": "main.tex", "engine": "pdflatex"},
            }
        ),
        encoding="utf-8",
    )
    (pdir / "main.tex").write_text(main_text, encoding="utf-8")
    return pdir


def _sync_client_with_server(ws, client_doc: Doc) -> str:
    """完成标准 Yjs SYNC_STEP1 / SYNC_STEP2 初始握手并返回客户端当前文本。"""
    # 接收服务端 SYNC_STEP1，回复 SYNC_STEP2（空文档不产生写更新）
    first = ws.receive_bytes()
    assert first[0] == YMessageType.SYNC
    # 发送客户端 SYNC_STEP1 请求服务端全文
    ws.send_bytes(create_sync_message(client_doc))
    while True:
        msg = ws.receive_bytes()
        if msg[0] == YMessageType.SYNC and msg[1] == YSyncMessageType.SYNC_STEP2:
            handle_sync_message(msg[1:], client_doc)
            break
    return str(client_doc.get("content", type=Text))


def _encode_awareness_state(client_id: int, clock: int, state: dict) -> bytes:
    payload = json.dumps(state).encode("utf-8")
    buf = bytearray()
    buf += write_var_uint(1)
    buf += write_var_uint(client_id)
    buf += write_var_uint(clock)
    buf += write_var_uint(len(payload))
    buf += payload
    return create_awareness_message(bytes(buf))


def _recv_sync_update(ws, doc: Doc) -> str:
    while True:
        msg = ws.receive_bytes()
        if msg[0] == YMessageType.SYNC and msg[1] == YSyncMessageType.SYNC_UPDATE:
            handle_sync_message(msg[1:], doc)
            return str(doc.get("content", type=Text))


@pytest.fixture
def collab_env(tmp_path, monkeypatch):
    from app.domain.projects import ProjectStore

    orig_store = app.state.store
    new_store = ProjectStore(str(tmp_path))
    app.state.store = new_store
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    for cfg_mod in {config, latex_collab.config}:
        monkeypatch.setattr(cfg_mod, "COLLAB_WS_ON", True)
        monkeypatch.setattr(cfg_mod, "COLLAB_DEBOUNCE_S", 0.08)
        monkeypatch.setattr(cfg_mod, "COLLAB_IDLE_TTL_S", 0.15)
        monkeypatch.setattr(cfg_mod, "AUTH_ON", False)
    asyncio.run(latex_collab.close_all_rooms())
    try:
        yield tmp_path
    finally:
        asyncio.run(latex_collab.close_all_rooms())
        app.state.store = orig_store


def test_dual_editor_concurrent_edits_converge_and_flush(collab_env):
    pdir = _make_latex_project(collab_env, "collab-p1", "Base")
    with TestClient(app) as client:
        doc_a = Doc()
        doc_b = Doc()
        with (
            client.websocket_connect("/api/projects/collab-p1/latex/collab?path=main.tex") as ws_a,
            client.websocket_connect("/api/projects/collab-p1/latex/collab?path=main.tex") as ws_b,
        ):
            assert _sync_client_with_server(ws_a, doc_a) == "Base"
            assert _sync_client_with_server(ws_b, doc_b) == "Base"

            # 两位 editor 基于同一状态并发追加（含中文），验证 CRDT 合并收敛且顺序稳定
            ta = doc_a.get("content", type=Text)
            tb = doc_b.get("content", type=Text)

            state_a = doc_a.get_state()
            with doc_a.transaction():
                ta.insert(len(ta), " [A]")
            upd_a = doc_a.get_update(state_a)

            state_b = doc_b.get_state()
            with doc_b.transaction():
                tb.insert(len(tb), " [中文B]")
            upd_b = doc_b.get_update(state_b)

            ws_a.send_bytes(create_update_message(upd_a))
            ws_b.send_bytes(create_update_message(upd_b))

            _recv_sync_update(ws_b, doc_b)
            _recv_sync_update(ws_a, doc_a)

            text_a = str(doc_a.get("content", type=Text))
            text_b = str(doc_b.get("content", type=Text))
            assert text_a == text_b
            assert text_a.startswith("Base")
            assert "[A]" in text_a
            assert "[中文B]" in text_a

            # 等待防抖落盘
            time.sleep(0.25)
            disk_text = (pdir / "main.tex").read_text(encoding="utf-8")
            assert disk_text == text_a


def test_viewer_write_update_is_forcibly_dropped(collab_env, monkeypatch):
    pdir = _make_latex_project(collab_env, "collab-ro", "Protected Text")
    editor_user = SimpleNamespace(
        id="u-editor", email="ed@example.com", display_name="Editor", avatar_color="#2563eb", is_superuser=False
    )
    viewer_user = SimpleNamespace(
        id="u-viewer", email="vw@example.com", display_name="Viewer", avatar_color="#059669", is_superuser=False
    )

    from app import auth

    async def fake_resolve(ws):
        role = ws.headers.get("x-test-role", "viewer")
        return editor_user if role == "editor" else viewer_user

    async def fake_check_access(ws, user, pid, need):
        del ws, pid, need
        if user is None:
            raise AssertionError("expected user")

    async def fake_my_role(pid, user, request=None):
        del pid, request
        return "editor" if user.id == "u-editor" else "viewer"

    monkeypatch.setattr(config, "AUTH_ON", True)
    monkeypatch.setattr(auth, "_resolve_user", fake_resolve)
    monkeypatch.setattr(auth, "check_access", fake_check_access)
    monkeypatch.setattr(auth, "my_role", fake_my_role)

    with TestClient(app) as client:
        doc_ed = Doc()
        doc_vw = Doc()
        with (
            client.websocket_connect(
                "/api/projects/collab-ro/latex/collab?path=main.tex",
                headers={"x-test-role": "editor"},
            ) as ws_ed,
            client.websocket_connect(
                "/api/projects/collab-ro/latex/collab?path=main.tex",
                headers={"x-test-role": "viewer"},
            ) as ws_vw,
        ):
            assert _sync_client_with_server(ws_ed, doc_ed) == "Protected Text"
            assert _sync_client_with_server(ws_vw, doc_vw) == "Protected Text"

            # Viewer 试图发送 Yjs 写更新 → 服务端必须强制丢弃
            state_vw = doc_vw.get_state()
            with doc_vw.transaction():
                doc_vw.get("content", type=Text).insert(0, "HACKED ")
            malicious_update = doc_vw.get_update(state_vw)
            ws_vw.send_bytes(create_update_message(malicious_update))

            # Viewer 仍可正常广播 Awareness（证明连接存活且消息被处理）
            aw_msg = _encode_awareness_state(9999, 1, {"user": {"name": "Viewer", "color": "#059669"}})
            ws_vw.send_bytes(aw_msg)
            got = ws_ed.receive_bytes()
            assert got[0] == YMessageType.AWARENESS

            room = latex_collab.manager().get_room("collab-ro", "main.tex")
            assert room is not None
            assert room.get_text() == "Protected Text"
            time.sleep(0.2)
            assert (pdir / "main.tex").read_text(encoding="utf-8") == "Protected Text"


def test_external_rest_write_syncs_active_room(collab_env):
    _make_latex_project(collab_env, "collab-ext", "Initial 中文正文\n")
    with TestClient(app) as client:
        doc = Doc()
        with client.websocket_connect("/api/projects/collab-ext/latex/collab?path=main.tex") as ws:
            assert _sync_client_with_server(ws, doc) == "Initial 中文正文\n"

            # 外部 REST PUT 写回新文本（含增删改与中文）
            updated = "Updated 中文新正文 and Git Sync!\n"
            r = client.put("/api/projects/collab-ext/latex/files/main.tex", json={"content": updated})
            assert r.status_code == 200, r.text

            synced_text = _recv_sync_update(ws, doc)
            assert synced_text == updated


def test_idle_room_gc_releases_memory(collab_env):
    pdir = _make_latex_project(collab_env, "collab-gc", "Before")
    with TestClient(app) as client:
        doc = Doc()
        with client.websocket_connect("/api/projects/collab-gc/latex/collab?path=main.tex") as ws:
            assert _sync_client_with_server(ws, doc) == "Before"
            assert latex_collab.manager().active_room_count() == 1

            st = doc.get_state()
            with doc.transaction():
                doc.get("content", type=Text).insert(6, " After")
            ws.send_bytes(create_update_message(doc.get_update(st)))
            # 确保服务器处理帧后再断开
            time.sleep(0.05)

        # 等待最后一位协作者退出后的落盘（含首次 git init/commit）与闲置房间回收
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            if (
                (pdir / "main.tex").read_text(encoding="utf-8") == "Before After"
                and latex_collab.manager().active_room_count() == 0
            ):
                break
            time.sleep(0.05)
        assert (pdir / "main.tex").read_text(encoding="utf-8") == "Before After"
        assert latex_collab.manager().active_room_count() == 0


def test_collab_ws_disabled_returns_4453(collab_env, monkeypatch):
    _make_latex_project(collab_env, "collab-off", "Text")
    monkeypatch.setattr(config, "COLLAB_WS_ON", False)
    with TestClient(app) as client:
        r = client.get("/api/projects/collab-off/latex/collab/status")
        assert r.status_code == 200
        assert r.json()["enabled"] is False
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect("/api/projects/collab-off/latex/collab?path=main.tex"):
                pass
        assert exc_info.value.code == 4453


def test_human_proposal_excluded_from_ai_disclosure(collab_env):
    pdir = _make_latex_project(collab_env, "collab-disc", "Original sentence.\n")
    with TestClient(app) as client:
        # 1. 创建人工 Track Changes 建议并采纳
        r = client.post(
            "/api/projects/collab-disc/paper-proposals/human",
            json={
                "mode": "latex",
                "file": "main.tex",
                "base_sha": "a" * 64,
                "original_text": "Original sentence.",
                "suggested_text": "Advisor revised sentence.",
                "offset": 0,
                "rationale": "导师建议修改表达",
            },
        )
        assert r.status_code == 201, r.text
        human_prop = r.json()["proposal"]
        assert human_prop["origin"] == "human"
        assert human_prop["model"] == "human"
        assert human_prop["status"] == "pending"

        r2 = client.post(
            f"/api/projects/collab-disc/paper-proposals/{human_prop['proposal_id']}/status",
            json={"status": "applied", "applied_text": "Advisor revised sentence."},
        )
        assert r2.status_code == 200

        # 2. 即使已采纳人工提案，AI 披露台账（Markdown / LaTeX / AI Card JSON）必须 0 计入！
        for fmt in ("markdown", "latex", "ai_card_json"):
            d = client.get(f"/api/projects/collab-disc/paper-proposals/disclosure?format={fmt}")
            assert d.status_code == 200, d.text
            summary = d.json()["summary"]
            assert summary["used_ai"] is False
            assert summary["total_proposals"] == 0
            assert summary["applied_count"] == 0
            if fmt == "ai_card_json":
                assert d.json()["card"]["used_ai"] is False
                assert d.json()["card"]["proposals"]["total"] == 0

        # 3. 写入 1 条真实 AI 提案后，披露台账仅统计 AI 提案（不混入人工建议）
        ai_prop = pp.Proposal(
            proposal_id=pp.new_id(),
            project_id="collab-disc",
            mode="latex",
            origin="ai",
            action="polish",
            anchor=pp.Anchor(file="main.tex", base_sha="b" * 64, original_text="Draft.", offset=0),
            suggested_text="Polished draft.",
            model="gpt-4o-test",
            status="applied",
            applied_text="Polished draft.",
        )
        pp.append(str(pdir), "collab-disc", ai_prop, by="author@example.com")

        d_after = client.get("/api/projects/collab-disc/paper-proposals/disclosure?format=markdown")
        assert d_after.status_code == 200
        s_after = d_after.json()["summary"]
        assert s_after["used_ai"] is True
        assert s_after["total_proposals"] == 1
        assert s_after["applied_count"] == 1
        assert s_after["models"] == ["gpt-4o-test"]


def test_awareness_frame_parsing_and_update_guard():
    msg = _encode_awareness_state(42, 7, {"user": {"name": "Alice", "color": "#2563eb"}})
    assert msg[0] == YMessageType.AWARENESS
    raw_update = read_message(msg[1:])
    clocks: dict[int, int] = {}
    cids = latex_collab._update_awareness_clocks(raw_update, clocks)
    assert cids == [42]
    assert clocks[42] == 7
    removal = latex_collab._encode_awareness_removal([42], clocks)
    assert removal is not None and removal[0] == YMessageType.AWARENESS
    assert os.path.basename("a/b.tex") == "b.tex"


def test_ws_origin_check_blocks_cross_origin_and_allows_same_origin(collab_env):
    _make_latex_project(collab_env, "collab-orig", "Secret")
    with TestClient(app) as client:
        # 跨站 Origin 必须被 4403 拒绝（绝不 accept）
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect(
                "/api/projects/collab-orig/latex/collab?path=main.tex",
                headers={"origin": "https://evil.example"},
            ):
                pass
        assert exc_info.value.code == 4403

        # 同源 Origin（TestClient 默认 host 为 testserver）允许正常握手
        doc = Doc()
        with client.websocket_connect(
            "/api/projects/collab-orig/latex/collab?path=main.tex",
            headers={"origin": "http://testserver"},
        ) as ws:
            assert _sync_client_with_server(ws, doc) == "Secret"


def test_collab_flush_endpoint_persists_dirty_room(collab_env, monkeypatch):
    pdir = _make_latex_project(collab_env, "collab-flush", "V1")
    # 延长防抖，确保 flush 之前改动尚在内存中
    monkeypatch.setattr(config, "COLLAB_DEBOUNCE_S", 30.0)
    with TestClient(app) as client:
        doc = Doc()
        with client.websocket_connect("/api/projects/collab-flush/latex/collab?path=main.tex") as ws:
            assert _sync_client_with_server(ws, doc) == "V1"
            st = doc.get_state()
            with doc.transaction():
                doc.get("content", type=Text).insert(2, "-V2")
            ws.send_bytes(create_update_message(doc.get_update(st)))
            time.sleep(0.05)

            r = client.post("/api/projects/collab-flush/latex/collab/flush?path=main.tex")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["flushed"] is True
            expected_sha = hashlib.sha256(b"V1-V2").hexdigest()
            assert body["sha"] == expected_sha
            assert (pdir / "main.tex").read_text(encoding="utf-8") == "V1-V2"

            # 再次调用时房间已干净，flushed=False 但仍返回最新 SHA
            r2 = client.post("/api/projects/collab-flush/latex/collab/flush?path=main.tex")
            assert r2.status_code == 200
            assert r2.json() == {"flushed": False, "sha": expected_sha}


def test_evict_room_on_rename_delete_and_project_delete(collab_env, monkeypatch):
    from app.domain import cases

    pdir = _make_latex_project(collab_env, "collab-evict", "Main")
    (pdir / "chap.tex").write_text("Chapter 1", encoding="utf-8")
    monkeypatch.setattr(config, "COLLAB_IDLE_TTL_S", 60.0)
    monkeypatch.setattr(config, "COLLAB_DEBOUNCE_S", 30.0)

    with TestClient(app) as client:
        # 1. 重命名文件 → 驱逐旧路径活动房间
        doc = Doc()
        with client.websocket_connect("/api/projects/collab-evict/latex/collab?path=chap.tex") as ws:
            assert _sync_client_with_server(ws, doc) == "Chapter 1"
            assert latex_collab.manager().active_room_count() == 1
            r = client.post(
                "/api/projects/collab-evict/latex/files/chap.tex/rename",
                json={"new_path": "chap2.tex"},
            )
            assert r.status_code == 200, r.text
            assert latex_collab.manager().active_room_count() == 0

        # 2. 删除文件 → 驱逐被删文件活动房间，不复活已删文件
        doc2 = Doc()
        with client.websocket_connect("/api/projects/collab-evict/latex/collab?path=chap2.tex") as ws:
            assert _sync_client_with_server(ws, doc2) == "Chapter 1"
            assert latex_collab.manager().active_room_count() == 1
            r_del = client.delete("/api/projects/collab-evict/latex/files/chap2.tex")
            assert r_del.status_code == 200, r_del.text
            assert latex_collab.manager().active_room_count() == 0
            assert not (pdir / "chap2.tex").exists()

        # 3. 删除项目 → 驱逐项目下全部活动房间
        import shutil
        import stat

        orig_rmtree = shutil.rmtree

        def _rmtree_rw(path, *args, **kwargs):
            def _onexc(func, p, _exc):
                try:
                    os.chmod(p, stat.S_IWRITE)
                    func(p)
                except OSError:
                    pass

            kwargs.setdefault("onexc", _onexc)
            return orig_rmtree(path, *args, **kwargs)

        monkeypatch.setattr(shutil, "rmtree", _rmtree_rw)
        doc3 = Doc()
        with client.websocket_connect("/api/projects/collab-evict/latex/collab?path=main.tex") as ws:
            assert _sync_client_with_server(ws, doc3) == "Main"
            assert latex_collab.manager().active_room_count() == 1
            cases.set_state(cases.user_key(None), "collab-evict", "trashed")
            r_proj = client.delete("/api/projects/collab-evict")
            assert r_proj.status_code == 204, r_proj.text
            assert latex_collab.manager().active_room_count() == 0


def test_human_proposal_rejects_bad_path_and_respects_allow_comment(collab_env, monkeypatch):
    _make_latex_project(collab_env, "collab-hp", "Body text.")
    with TestClient(app) as client:
        # 非法路径穿越必须被拒绝
        r_bad = client.post(
            "/api/projects/collab-hp/paper-proposals/human",
            json={
                "mode": "latex",
                "file": "../secret.tex",
                "original_text": "Body",
                "suggested_text": "Hacked",
            },
        )
        assert r_bad.status_code == 400, r_bad.text

        # allow_comment=False 时拦截 reviewer（403）
        import uuid

        from fastapi import HTTPException

        from app import auth

        reviewer = SimpleNamespace(
            id=uuid.uuid4(), email="rev@example.com", display_name="Reviewer", avatar_color="#059669", is_superuser=False
        )

        async def fake_resolve(_req):
            return reviewer

        async def fake_check_access(_req, _user, _pid, _need):
            return None

        async def fake_my_role(_pid, _user, request=None):
            del _pid, _user, request
            return "reviewer"

        async def fake_check_comment_blocked(_pid, _user, request=None):
            del _pid, _user, request
            raise HTTPException(403, {"kind": "forbidden", "message": "当前项目协作设置已关闭批注权限"})

        monkeypatch.setattr(config, "AUTH_ON", True)
        monkeypatch.setattr(auth, "_resolve_user", fake_resolve)
        monkeypatch.setattr(auth, "check_access", fake_check_access)
        monkeypatch.setattr(auth, "my_role", fake_my_role)
        monkeypatch.setattr(auth, "check_comment_allowed", fake_check_comment_blocked)

        r_blocked = client.post(
            "/api/projects/collab-hp/paper-proposals/human",
            json={
                "mode": "latex",
                "file": "main.tex",
                "original_text": "Body",
                "suggested_text": "Suggested",
            },
        )
        assert r_blocked.status_code == 403, r_blocked.text
