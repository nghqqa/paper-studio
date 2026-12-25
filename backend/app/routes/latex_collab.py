# -*- coding: utf-8 -*-
"""LaTeX Yjs CRDT 实时协同 WebSocket 路由与能力状态端点。

- `WS /api/projects/{pid}/latex/collab?path=<rel>`
  - 复用 `auth._resolve_user`（Cookie）与 `auth.check_access(websocket, user, pid, "viewer")`；
  - `viewer` / `reviewer` 仅只读订阅 + Awareness 广播，服务端强制丢弃其任何 Yjs 写更新；
  - `editor` / `agent` / `owner` 可双向同步；
  - 受 `PAPER_STUDIO_COLLAB_WS` 开关控制（关闭时以 4453 关闭，前端自动降级 HTTP 乐观锁）。
- `GET /api/projects/{pid}/latex/collab/status`
  - 返回当前协同开关与房间状态，供前端探测降级模式。
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import logging
import os
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket, WebSocketDisconnect

from app import auth, config
from app.domain import latex_build, latex_collab
from app.domain.projects import ProjectError

router = APIRouter(prefix="/api/projects/{pid}", tags=["latex-collab"])
logger = logging.getLogger(__name__)

# WebSocket 应用层关闭码（RFC 6455 4000-4999）
WS_CLOSE_BAD_REQUEST = 4400
WS_CLOSE_UNAUTHORIZED = 4401
WS_CLOSE_FORBIDDEN = 4403
WS_CLOSE_NOT_FOUND = 4404
WS_CLOSE_LIMIT = 4429
WS_CLOSE_TOO_LARGE = 4413
WS_CLOSE_DISABLED = 4453


def _normalize_netloc(netloc: str, scheme: str = "") -> str:
    """小写化 netloc 并移除 HTTP/HTTPS 默认端口（:80 / :443），防止等价 origin 误判。"""
    raw = (netloc or "").strip().lower()
    if not raw:
        return ""
    if scheme == "http" and raw.endswith(":80"):
        return raw[:-3]
    if scheme == "https" and raw.endswith(":443"):
        return raw[:-4]
    return raw


def _is_trusted_proxy_ip(peer_ip: str | None) -> bool:
    if not peer_ip or not config.TRUSTED_PROXIES:
        return False
    if peer_ip in config.TRUSTED_PROXIES:
        return True
    try:
        addr = ipaddress.ip_address(peer_ip)
    except ValueError:
        return False
    for entry in config.TRUSTED_PROXIES:
        if "/" in entry:
            try:
                if addr in ipaddress.ip_network(entry, strict=False):
                    return True
            except ValueError:
                continue
    return False


def _is_allowed_ws_origin(websocket: WebSocket) -> bool:
    """防 CSWSH：浏览器携带 Origin 头时必须与当前 Host / 可信反代 Host / PUBLIC_ORIGIN 同源。"""
    origin = websocket.headers.get("origin")
    if not origin:
        # 非浏览器 CLI / TestClient 默认无 Origin 头时放行
        return True
    try:
        parsed = urlsplit(origin)
        _ = parsed.port
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    origin_netloc = _normalize_netloc(parsed.netloc, parsed.scheme)
    if not origin_netloc:
        return False

    allowed: set[str] = set()
    host = websocket.headers.get("host")
    if host:
        allowed.add(_normalize_netloc(host, parsed.scheme))
    peer_ip = websocket.client.host if websocket.client is not None else None
    if _is_trusted_proxy_ip(peer_ip):
        fwd_host = (websocket.headers.get("x-forwarded-host") or "").split(",", 1)[0].strip()
        if fwd_host:
            allowed.add(_normalize_netloc(fwd_host, parsed.scheme))
    if config.PUBLIC_ORIGIN:
        pub = urlsplit(config.PUBLIC_ORIGIN)
        if pub.netloc:
            allowed.add(_normalize_netloc(pub.netloc, pub.scheme))
    return origin_netloc in allowed


@router.get("/latex/collab/status")
async def collab_status(pid: str, request: Request):
    request.app.state.store.get(pid)
    mgr = latex_collab.manager()
    rooms = mgr.list_project_rooms(pid)
    return {
        "enabled": config.COLLAB_WS_ON,
        "max_conn_per_room": config.COLLAB_MAX_CONN_PER_ROOM,
        "max_msg_bytes": config.COLLAB_MAX_MSG_BYTES,
        "debounce_s": config.COLLAB_DEBOUNCE_S,
        "idle_ttl_s": config.COLLAB_IDLE_TTL_S,
        "active_rooms": len(rooms),
        "rooms": [
            {"path": r.rel, "peers": r.peer_count()}
            for r in rooms
        ],
    }


@router.post("/latex/collab/flush")
async def collab_flush(
    pid: str,
    request: Request,
    path: str = Query(..., min_length=1, max_length=400),
):
    """强制将活动协作房间的脏改动落盘并返回最新磁盘 SHA（供协同态 Ctrl+S / 切文件 / 编译前调用）。"""
    store = request.app.state.store
    project = latex_build._require_latex_project(store, pid)
    try:
        canon_rel, abs_path = latex_collab.canonicalize_rel(project, path)
    except ProjectError as exc:
        raise HTTPException(exc.status, {"kind": "content", "message": str(exc)}) from None

    room = latex_collab.manager().get_room(pid, canon_rel)
    flushed = False
    if room is not None and room.dirty:
        flushed = await room.flush_to_disk(reason="collab", force_history=False)

    def _read_sha() -> str:
        if not os.path.isfile(abs_path):
            return ""
        with open(abs_path, encoding="utf-8") as f:
            return hashlib.sha256(f.read().encode("utf-8")).hexdigest()

    sha = await asyncio.to_thread(_read_sha)
    return {"flushed": flushed, "sha": sha}


@router.websocket("/latex/collab")
async def latex_collab_ws(
    websocket: WebSocket,
    pid: str,
    path: str = Query(..., min_length=1, max_length=400),
):
    if not config.COLLAB_WS_ON:
        await websocket.close(code=WS_CLOSE_DISABLED, reason="collab_disabled")
        return

    # 0. 防 CSWSH：强制 Origin 同源校验（绝不在 accept 之前放行跨站 Origin）
    if not _is_allowed_ws_origin(websocket):
        await websocket.close(code=WS_CLOSE_FORBIDDEN, reason="origin_not_allowed")
        return

    # 1. 严格多租户鉴权：复用 auth._resolve_user（Cookie）与 auth.check_access(pid, "viewer")
    user = None
    role: str | None = None
    if config.AUTH_ON:
        try:
            user = await auth._resolve_user(websocket)  # type: ignore[arg-type]
        except Exception:  # noqa: BLE001
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED, reason="auth_error")
            return
        if getattr(websocket.state, "auth_via", None) == "pat":
            await websocket.close(code=WS_CLOSE_FORBIDDEN, reason="pat_not_allowed")
            return
        try:
            await auth.check_access(websocket, user, pid, "viewer")  # type: ignore[arg-type]
        except HTTPException as exc:
            code = WS_CLOSE_UNAUTHORIZED if exc.status_code == 401 else (
                WS_CLOSE_NOT_FOUND if exc.status_code == 404 else WS_CLOSE_FORBIDDEN
            )
            await websocket.close(code=code, reason="access_denied")
            return
        role = await auth.my_role(pid, user, request=websocket)  # type: ignore[arg-type]

    # 2. 校验项目与目标文件合法性
    store = websocket.app.state.store
    try:
        project = latex_build._require_latex_project(store, pid)
        canon_rel, abs_path = latex_collab.canonicalize_rel(project, path)
    except ProjectError as exc:
        code = WS_CLOSE_NOT_FOUND if exc.status == 404 else WS_CLOSE_BAD_REQUEST
        await websocket.close(code=code, reason=str(exc)[:120])
        return

    if not os.path.isfile(abs_path):
        await websocket.close(code=WS_CLOSE_NOT_FOUND, reason="file_not_found")
        return

    # 3. 加入房间并执行连接数上限与 Demo 隔离策略
    mgr = latex_collab.manager()
    try:
        room = await mgr.get_or_create_room(project, canon_rel)
    except ProjectError as exc:
        code = WS_CLOSE_LIMIT if exc.status == 429 else WS_CLOSE_BAD_REQUEST
        await websocket.close(code=code, reason=str(exc)[:120])
        return

    peer = mgr.build_peer(websocket, user=user, role=role)
    if room.peer_count() >= config.COLLAB_MAX_CONN_PER_ROOM:
        await websocket.close(code=WS_CLOSE_LIMIT, reason="room_full")
        return
    if peer.is_demo and room.demo_peer_count() >= config.COLLAB_DEMO_MAX_CONN:
        await websocket.close(code=WS_CLOSE_LIMIT, reason="demo_room_limit")
        return

    await websocket.accept()
    room.cancel_gc()
    room.peers[peer.peer_id] = peer

    try:
        # 初始同步：向新加入者发送服务端 SYNC_STEP1 与现有协作者 awareness 帧
        await peer.send_bytes(room.sync_message_for_new_peer())
        await room.send_existing_awareness(peer)

        while True:
            message = await websocket.receive()
            msg_type = message.get("type")
            if msg_type == "websocket.disconnect":
                break
            data = message.get("bytes")
            if data is None:
                # 仅接受二进制 Yjs 帧；忽略文本 ping/心跳
                continue
            if len(data) > config.COLLAB_MAX_MSG_BYTES:
                await websocket.close(code=WS_CLOSE_TOO_LARGE, reason="message_too_large")
                break
            await room.handle_message(peer, data)
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001
        logger.debug("collab ws closed unexpectedly: %s:%s", pid, canon_rel, exc_info=True)
    finally:
        await room.remove_peer(peer, manager=mgr)
