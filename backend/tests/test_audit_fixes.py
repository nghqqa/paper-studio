# -*- coding: utf-8 -*-
"""回归测试：Word 插件调试日志按用户隔离 + 健康探测复用客户端与关闭清理。"""
from __future__ import annotations

import asyncio
import types
import uuid

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.domain import word_documents as word
from app.routes import office_refs, word_editor


def _user(uid: str):
    return types.SimpleNamespace(id=uuid.UUID(uid), email=f"{uid[:8]}@t.example", is_superuser=False, is_active=True)


def _make_client(monkeypatch, user_holder: dict) -> TestClient:
    app = FastAPI()
    app.include_router(office_refs.router)
    app.include_router(word_editor.router)

    async def _fake_resolve(_request):
        return user_holder["user"]

    # 其他测试会 reload(app.auth)，替换掉 current_user 函数对象；
    # 直接 patch 模块字典内的 _resolve_user，对新旧 current_user 闭包均生效，且兼容新版 FastAPI _IncludedRouter。
    monkeypatch.setattr(office_refs.auth, "_resolve_user", _fake_resolve)
    if word_editor.auth is not office_refs.auth:
        monkeypatch.setattr(word_editor.auth, "_resolve_user", _fake_resolve)
    return TestClient(app)


def test_bridge_debug_isolated_per_user(monkeypatch):
    monkeypatch.setattr(config, "AUTH_ON", True)
    office_refs._BRIDGE_DEBUG_BY_USER.clear()
    word_editor._BRIDGE_DEBUG_BY_USER.clear()

    user_a = _user("11111111-1111-1111-1111-111111111111")
    user_b = _user("22222222-2222-2222-2222-222222222222")
    holder = {"user": user_a}
    client = _make_client(monkeypatch, holder)

    assert client.post("/api/office-plugin-refs/debug", json={"step": "refs-secret-a"}).status_code == 200
    assert client.post("/api/office-plugin-ai/debug", json={"step": "ai-secret-a"}).status_code == 200

    # 切到用户 B，绝不能看到用户 A 的调试步骤
    holder["user"] = user_b
    assert client.get("/api/office-plugin-refs/debug").json() == {"steps": []}
    assert client.get("/api/office-plugin-ai/debug").json() == {"steps": []}

    assert client.post("/api/office-plugin-refs/debug", json={"step": "refs-b"}).status_code == 200
    assert client.post("/api/office-plugin-ai/debug", json={"step": "ai-b"}).status_code == 200
    assert client.get("/api/office-plugin-refs/debug").json() == {"steps": ["refs-b"]}
    assert client.get("/api/office-plugin-ai/debug").json() == {"steps": ["ai-b"]}

    # 切回用户 A，仍只看到 A 自己的步骤
    holder["user"] = user_a
    assert client.get("/api/office-plugin-refs/debug").json() == {"steps": ["refs-secret-a"]}
    assert client.get("/api/office-plugin-ai/debug").json() == {"steps": ["ai-secret-a"]}

    # 匿名访问在 AUTH_ON 下拒绝
    holder["user"] = None
    assert client.get("/api/office-plugin-refs/debug").status_code == 401
    assert client.get("/api/office-plugin-ai/debug").status_code == 401


def test_word_probe_client_reuse_and_close():
    async def run():
        c1 = word._get_probe_client()
        c2 = word._get_probe_client()
        assert c1 is not None and c1 is c2
        assert not c1.is_closed
        await word.aclose_clients()
        assert c1.is_closed
        c3 = word._get_probe_client()
        assert c3 is not None and c3 is not c1
        await word.aclose_clients()

    asyncio.run(run())
