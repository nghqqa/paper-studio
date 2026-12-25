# -*- coding: utf-8 -*-
"""Phase 0 安全与权限回归测试（P0-F3 / P0-F4 / P0-F5）。"""
import importlib
import json
import os
import sys

import pytest
from fastapi.testclient import TestClient

PW = "p0-sec-pw!"


def _fresh(name):
    mod = sys.modules.get(name)
    return importlib.reload(mod) if mod is not None else importlib.import_module(name)


@pytest.fixture(scope="module")
def env(tmp_path_factory):
    base = tmp_path_factory.mktemp("p0sec")
    vars_ = {
        "PATENT_STUDIO_AUTH": "on",
        "PATENT_STUDIO_SECRET": "p0-secret-tests-only-secret-padding-0123456789abcdef",
        "PATENT_PROJECTS_DIR": str(base / "projects"),
        "PATENT_STUDIO_LEGACY_DATABASE_URL": f"sqlite:///{base}/studio.db",
    }
    old = {k: os.environ.get(k) for k in vars_}
    os.environ.update(vars_)
    (base / "projects").mkdir()
    try:
        for name in ("app.config", "app.auth.db", "app.auth.users", "app.auth.acl", "app.auth.router", "app.main"):
            _fresh(name)
        from app.main import app

        def register(email):
            cc = TestClient(app)
            r = cc.post("/api/auth/register", json={"email": email, "password": PW})
            assert r.status_code in (200, 201), r.text
            r = cc.post(
                "/api/auth/cookie/login",
                data={"username": email, "password": PW},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            assert r.status_code == 204, r.status_code
            return cc

        admin = register("admin@p0sec.example.com")
        yield {"app": app, "admin": admin, "register": register, "projects_dir": base / "projects"}
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _make_latex_with_team(env, prefix):
    owner = env["register"](f"{prefix}-owner@p0sec.example.com")
    viewer = env["register"](f"{prefix}-viewer@p0sec.example.com")
    reviewer = env["register"](f"{prefix}-reviewer@p0sec.example.com")
    outsider = env["register"](f"{prefix}-out@p0sec.example.com")
    r = owner.post("/api/projects/latex-demo", json={"template": "blank"})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    for email, role in (
        (f"{prefix}-viewer@p0sec.example.com", "viewer"),
        (f"{prefix}-reviewer@p0sec.example.com", "reviewer"),
    ):
        inv = owner.post(f"/api/projects/{pid}/invites", json={"email": email, "role": role})
        assert inv.status_code in (200, 201), inv.text
    return owner, viewer, reviewer, outsider, pid


def test_viewer_and_reviewer_can_export_word(env, monkeypatch):
    from app.domain import latex_word

    monkeypatch.setattr(
        latex_word,
        "export_word",
        lambda store, pid, profile, eq_layout: {"export_id": "exp-1", "status": "ok", "profile": profile},
    )
    _owner, viewer, reviewer, outsider, pid = _make_latex_with_team(env, "expw")
    assert viewer.post(f"/api/projects/{pid}/latex/export-word", json={}).status_code == 200
    assert reviewer.post(f"/api/projects/{pid}/latex/export-word", json={}).status_code == 200
    assert outsider.post(f"/api/projects/{pid}/latex/export-word", json={}).status_code in (403, 404)


def test_office_refs_acl_and_no_unbounded_inbox(env):
    from app.routes import office_refs

    owner, viewer, _reviewer, outsider, pid = _make_latex_with_team(env, "oref")
    state_path = env["projects_dir"] / pid / ".studio" / "word" / "state.json"
    state_path.parent.mkdir(parents=True, exist_ok=True)
    doc_key = "validworddockey1234567890"
    state_path.write_text(
        json.dumps({"key": doc_key, "closed": False, "versions": [], "sha": "x", "saving": False}),
        encoding="utf-8",
    )

    r_post = owner.post(
        "/api/office-plugin-refs/task",
        json={"pid": pid, "doc_key": doc_key, "kind": "collect-refs", "payload": {}},
    )
    assert r_post.status_code == 200, r_post.text
    req_id = r_post.json()["request_id"]

    # viewer 和 outsider 访问真实 doc_key 的 GET /task 与 POST /result 均被 403 拒绝
    assert viewer.get(f"/api/office-plugin-refs/task?doc_key={doc_key}").status_code == 403
    assert outsider.get(f"/api/office-plugin-refs/task?doc_key={doc_key}").status_code == 403
    assert viewer.post(
        "/api/office-plugin-refs/result",
        json={"doc_key": doc_key, "request_id": req_id, "ok": True, "data": {}},
    ).status_code == 403
    assert outsider.post(
        "/api/office-plugin-refs/result",
        json={"doc_key": doc_key, "request_id": req_id, "ok": True, "data": {}},
    ).status_code == 403

    # 未知随机 doc_key 绝不写入 _inbox 或 _last_seen
    before_inbox = len(office_refs._inbox)
    before_seen = len(office_refs._last_seen)
    for i in range(10):
        rk = f"randomunknownkey_{i:06d}"
        resp = outsider.get(f"/api/office-plugin-refs/task?doc_key={rk}")
        assert resp.status_code == 200 and resp.json()["task"] is None
    assert len(office_refs._inbox) == before_inbox
    assert len(office_refs._last_seen) == before_seen


def test_allow_download_false_allows_owner_and_blocks_viewer(env):
    owner, viewer, _reviewer, _outsider, pid = _make_latex_with_team(env, "dl")
    r_set = owner.put(f"/api/projects/{pid}/collab-settings", json={"allow_download": False})
    assert r_set.status_code == 200, r_set.text
    assert owner.get(f"/api/projects/{pid}/latex/export-zip").status_code == 200
    assert viewer.get(f"/api/projects/{pid}/latex/export-zip").status_code == 403
    assert owner.get(f"/api/projects/{pid}/archive/export").status_code == 200
    assert viewer.get(f"/api/projects/{pid}/archive/export").status_code == 403


def test_viewer_cannot_generate_proposal_or_bypass_allow_comment(env):
    owner, viewer, reviewer, _outsider, pid = _make_latex_with_team(env, "cmt")
    main = owner.get(f"/api/projects/{pid}/latex/files/main.tex").json()
    # viewer 不能调用 paper-proposals/generate 消耗额度
    r_gen = viewer.post(
        f"/api/projects/{pid}/paper-proposals/generate",
        json={"mode": "latex", "file": "main.tex", "base_sha": main["sha"], "original_text": "test", "action": "polish"},
    )
    assert r_gen.status_code == 403

    # allow_comment=False 拦截 viewer/reviewer 创建与回复批注，放行 owner
    r_set = owner.put(f"/api/projects/{pid}/collab-settings", json={"allow_comment": False})
    assert r_set.status_code == 200, r_set.text
    payload = {"anchor": {"file": "main.tex", "line": 1}, "body": "hello"}
    assert viewer.post(f"/api/projects/{pid}/comments", json=payload).status_code == 403
    assert reviewer.post(f"/api/projects/{pid}/comments", json=payload).status_code == 403
    r_ok = owner.post(f"/api/projects/{pid}/comments", json=payload)
    assert r_ok.status_code == 201, r_ok.text
    cid = r_ok.json()["id"]
    assert viewer.post(f"/api/projects/{pid}/comments/{cid}/replies", json={"body": "reply"}).status_code == 403
    assert reviewer.post(f"/api/projects/{pid}/comments/{cid}/replies", json={"body": "reply"}).status_code == 403
    # MCP paper_add_comment 同样受 allow_comment 约束
    mcp_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": "paper_add_comment", "arguments": {"pid": pid, "file": "main.tex", "body": "via mcp"}},
    }
    assert viewer.post("/api/mcp", json=mcp_body).status_code == 403
