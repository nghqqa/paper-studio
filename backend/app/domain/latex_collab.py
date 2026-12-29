# -*- coding: utf-8 -*-
"""LaTeX 工程 Yjs CRDT 实时多人协同房间管理器（基于 pycrdt / Yrs，MIT 许可）。

核心设计：
- 复用成熟 `pycrdt` (`Doc` / `Text` / `Awareness` / Yjs sync & awareness 协议)，严禁手写 CRDT。
- 房间键：`(pid, canonical_rel)`（仅限 `LATEX_TEXT_EXTS` 且经 `latex_build.resolve_source_path` 校验）。
- 真源闭环：
  1. 首个协作者进房时，在 `atomic.studio_lock` 内读取磁盘最新 `.tex` 文本初始化 `Text("content")`；
  2. 文本变更经防抖（默认 1.5s）或最后一位协作者退出时，在同文件锁内经 `atomic.write_text` 落盘，
     并触发 `latex_history.commit(..., f"collab {rel}", author=...)`；
  3. 外部写回（REST PUT / AI 提案落地 / Git Pull / History Restore / ZIP Merge）调用
     `notify_external_write(pid, rel, new_text)`，按 UTF-8 字节偏移将 `difflib` 增量改动写入
     活动房间的 Yjs 文档并广播 delta，杜绝磁盘与内存脑裂。
- 严格资源边界：单房间最大连接数（默认 20）、Demo 账号连接上限（默认 2）、单帧体积上限（默认 1 MB）、
  全站最大活动房间数（默认 200）、闲置房间自动回收（最后一人断开 30s 后落盘并释放内存）。
- 注意：`pycrdt.Text` 使用 UTF-8 字节偏移，所有增量切片必须先把 Python 字符索引换算为 UTF-8 字节偏移！
"""

from __future__ import annotations

import asyncio
import difflib
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from pycrdt import (
    Awareness,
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

from app import atomic, config
from app.domain import latex_build, latex_history
from app.domain.projects import LATEX_TEXT_EXTS, ProjectError

logger = logging.getLogger(__name__)

TEXT_KEY = "content"
_SOFT_PALETTE = (
    "#2563eb",
    "#059669",
    "#d97706",
    "#7c3aed",
    "#db2777",
    "#0891b2",
    "#dc2626",
    "#4f46e5",
)


def _decode_var_uint(data: bytes, offset: int) -> tuple[int, int]:
    """解析 lib0 unsigned varint，用于提取 awareness 消息里的 client_id 集合（断连清理用）。"""
    num = 0
    mult = 1
    n = len(data)
    while offset < n:
        byte = data[offset]
        offset += 1
        num += (byte & 0x7F) * mult
        if byte < 0x80:
            return num, offset
        mult *= 128
    raise ValueError("Truncated varuint")


def _skip_var_bytes(data: bytes, offset: int) -> int:
    length, offset = _decode_var_uint(data, offset)
    end = offset + length
    if end > len(data):
        raise ValueError("Truncated varbytes")
    return end


def _extract_awareness_client_ids(update: bytes) -> list[int]:
    """从 y-protocols awareness update 字节流中提取 clientID 列表（只读解析，不修改载荷）。"""
    try:
        count, offset = _decode_var_uint(update, 0)
        ids: list[int] = []
        for _ in range(min(count, 512)):
            cid, offset = _decode_var_uint(update, offset)
            _clock, offset = _decode_var_uint(update, offset)
            offset = _skip_var_bytes(update, offset)
            ids.append(cid)
        return ids
    except Exception:  # noqa: BLE001 — 非法 awareness 包直接跳过提取，仍由上游/广播防护
        return []


def _encode_awareness_removal(client_ids: list[int], clock_hint: dict[int, int]) -> bytes | None:
    """按 y-protocols/awareness 协议编码指定 clientIDs 的离场消息（state='null'）。"""
    if not client_ids:
        return None
    buf = bytearray()
    buf += write_var_uint(len(client_ids))
    for cid in client_ids:
        clock = clock_hint.get(cid, 0) + 1
        buf += write_var_uint(cid)
        buf += write_var_uint(clock)
        null_bytes = b"null"
        buf += write_var_uint(len(null_bytes))
        buf += null_bytes
    return create_awareness_message(bytes(buf))


def _update_awareness_clocks(update: bytes, clocks: dict[int, int]) -> list[int]:
    """记录 awareness update 中各 clientID 的最新 clock（用于断连时发出更高 clock 的 null 移除帧）。"""
    try:
        count, offset = _decode_var_uint(update, 0)
        ids: list[int] = []
        for _ in range(min(count, 512)):
            cid, offset = _decode_var_uint(update, offset)
            clock, offset = _decode_var_uint(update, offset)
            offset = _skip_var_bytes(update, offset)
            prev = clocks.get(cid, -1)
            if clock > prev:
                clocks[cid] = clock
            ids.append(cid)
        return ids
    except Exception:  # noqa: BLE001
        return []


def canonicalize_rel(project, rel: str) -> tuple[str, str]:
    """校验并规范化可协同编辑的 LaTeX 文本相对路径；返回 `(canonical_rel, abs_path)`。"""
    cleaned = (rel or "").strip().replace("\\", "/")
    if cleaned.startswith("./"):
        cleaned = cleaned[2:]
    abs_path = latex_build.resolve_source_path(project, cleaned)
    ext = os.path.splitext(abs_path)[1].lower()
    if ext not in LATEX_TEXT_EXTS:
        raise ProjectError(f"协同编辑仅支持文本文件（{', '.join(LATEX_TEXT_EXTS)}）", 415)
    root = os.path.realpath(latex_build.source_root(project))
    canon_rel = os.path.relpath(abs_path, root).replace(os.sep, "/")
    return canon_rel, abs_path


def _pick_color(seed: str) -> str:
    idx = sum(ord(ch) for ch in (seed or "anon")) % len(_SOFT_PALETTE)
    return _SOFT_PALETTE[idx]


def _apply_text_diff_to_ytext(ydoc: Doc, ytext: Text, new_text: str) -> bytes | None:
    """将 new_text 以 difflib 最小增量写入 pycrdt.Text（按 UTF-8 字节偏移反向应用）。

    返回产生的 Yjs update 增量字节；若文本未变化则返回 None。
    """
    old_text = str(ytext)
    if old_text == new_text:
        return None
    before_state = ydoc.get_state()
    matcher = difflib.SequenceMatcher(None, old_text, new_text, autojunk=False)
    opcodes = [op for op in matcher.get_opcodes() if op[0] != "equal"]
    if not opcodes:
        return None

    # 预先计算 char 索引对应的 UTF-8 字节偏移（单次线性扫描，避免 O(N^2) encode）
    byte_offsets = [0] * (len(old_text) + 1)
    acc = 0
    for idx, ch in enumerate(old_text):
        acc += len(ch.encode("utf-8"))
        byte_offsets[idx + 1] = acc

    with ydoc.transaction():
        for tag, i1, i2, j1, j2 in reversed(opcodes):
            b1 = byte_offsets[i1]
            b2 = byte_offsets[i2]
            if tag == "insert":
                ytext.insert(b1, new_text[j1:j2])
            elif tag == "delete":
                del ytext[b1:b2]
            elif tag == "replace":
                ytext[b1:b2] = new_text[j1:j2]

    delta = ydoc.get_update(before_state)
    return None if delta == b"\x00\x00" else delta


@dataclass
class CollabPeer:
    peer_id: str
    websocket: Any
    can_write: bool
    is_demo: bool
    user_id: str
    name: str
    avatar_color: str
    role: str
    joined_at: float = field(default_factory=time.time)
    client_ids: set[int] = field(default_factory=set)
    awareness_clocks: dict[int, int] = field(default_factory=dict)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def send_bytes(self, payload: bytes) -> bool:
        try:
            async with self.send_lock:
                await self.websocket.send_bytes(payload)
            return True
        except Exception:  # noqa: BLE001 — 客户端断连交由上层清理
            return False


class CollabRoom:
    """单个 `(pid, canonical_rel)` LaTeX 文本文件的 Yjs 协作房间。"""

    def __init__(self, pid: str, rel: str, project_dir: str, abs_path: str, lock_name: str, loop: asyncio.AbstractEventLoop):
        self.pid = pid
        self.rel = rel
        self.project_dir = project_dir
        self.abs_path = abs_path
        self.lock_name = lock_name
        self.loop = loop

        self.ydoc = Doc()
        self.ytext = self.ydoc.get(TEXT_KEY, type=Text)
        self.awareness = Awareness(self.ydoc)
        self.peers: dict[str, CollabPeer] = {}
        self.awareness_payloads: dict[int, bytes] = {}
        self.awareness_clocks: dict[int, int] = {}

        self.loaded = False
        self.dirty = False
        self.last_written_text = ""
        self.last_editor: str | None = None
        self.created_at = time.time()
        self.last_activity_at = time.time()

        self._flush_task: asyncio.Task[None] | None = None
        self._gc_task: asyncio.Task[None] | None = None
        self._flush_lock = asyncio.Lock()
        self._closed = False

    def load_from_disk_sync(self) -> str:
        """在跨进程文件锁内读取磁盘最新文本并初始化 Yjs 文档。"""
        with atomic.studio_lock(self.project_dir, self.lock_name):
            if os.path.isfile(self.abs_path):
                with open(self.abs_path, encoding="utf-8") as f:
                    disk_text = f.read()
            else:
                disk_text = ""
        if not self.loaded:
            if disk_text:
                with self.ydoc.transaction():
                    self.ytext.insert(0, disk_text)
            self.last_written_text = disk_text
            self.loaded = True
            self.dirty = False
        return disk_text

    def get_text(self) -> str:
        return str(self.ytext)

    def peer_count(self) -> int:
        return len(self.peers)

    def demo_peer_count(self) -> int:
        return sum(1 for p in self.peers.values() if p.is_demo)

    def sync_message_for_new_peer(self) -> bytes:
        return create_sync_message(self.ydoc)

    def full_update_message(self) -> bytes:
        return create_update_message(self.ydoc.get_update())

    def cancel_gc(self) -> None:
        if self._gc_task is not None and not self._gc_task.done():
            self._gc_task.cancel()
        self._gc_task = None

    def cancel_flush(self) -> None:
        if self._flush_task is not None and not self._flush_task.done():
            self._flush_task.cancel()
        self._flush_task = None

    def schedule_flush(self) -> None:
        if self._closed:
            return
        self.cancel_flush()
        delay = max(0.05, float(config.COLLAB_DEBOUNCE_S))
        self._flush_task = self.loop.create_task(self._debounced_flush(delay))

    async def _debounced_flush(self, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
            await self.flush_to_disk(reason="collab", force_history=False)
        except asyncio.CancelledError:
            pass
        except Exception:  # noqa: BLE001
            logger.exception("collab debounced flush failed: %s:%s", self.pid, self.rel)

    def _flush_sync(self, *, text: str, author: str | None, force_history: bool) -> bool:
        """在同文件锁内原子写盘并触发版本历史提交。"""
        with atomic.studio_lock(self.project_dir, self.lock_name):
            # 若目标文件已被外部删除（例如删文件操作），不再复活已删文件
            if not os.path.isfile(self.abs_path):
                return False
            atomic.write_text(self.abs_path, text, newline="")
        try:
            latex_history.commit(self.project_dir, f"collab {self.rel}", author=author, force=force_history)
        except Exception:  # noqa: BLE001 — git 不可用/锁争用不阻断协作落盘
            logger.warning("collab history commit skipped for %s:%s", self.pid, self.rel)
        return True

    async def flush_to_disk(self, *, reason: str = "collab", force_history: bool = False) -> bool:
        del reason  # 保留参数签名语义，commit message 统一为 "collab <rel>"
        async with self._flush_lock:
            if not self.loaded or not self.dirty:
                return False
            snapshot = str(self.ytext)
            if snapshot == self.last_written_text:
                self.dirty = False
                return False
            author = self.last_editor
            written = await asyncio.to_thread(
                self._flush_sync, text=snapshot, author=author, force_history=force_history
            )
            if written:
                self.last_written_text = snapshot
                # 若写盘期间未再发生新的编辑才清 dirty
                if str(self.ytext) == snapshot:
                    self.dirty = False
            return written

    async def broadcast(self, payload: bytes, *, exclude_peer_id: str | None = None) -> None:
        targets = [p for pid, p in list(self.peers.items()) if pid != exclude_peer_id]
        if not targets:
            return
        results = await asyncio.gather(*(p.send_bytes(payload) for p in targets), return_exceptions=True)
        for peer, ok in zip(targets, results):
            if ok is not True:
                self.peers.pop(peer.peer_id, None)

    async def send_existing_awareness(self, peer: CollabPeer) -> None:
        """新成员入房时回放其他协作者最近一次 awareness 帧（让光标与姓名气泡立刻可见）。"""
        for payload in list(self.awareness_payloads.values()):
            await peer.send_bytes(payload)

    async def handle_message(self, peer: CollabPeer, raw: bytes) -> None:
        """处理单个客户端发来的 Yjs Sync / Awareness 二进制帧。"""
        if not raw:
            return
        self.last_activity_at = time.time()
        msg_type = raw[0]

        if msg_type == YMessageType.SYNC:
            if len(raw) < 2:
                return
            sync_type = raw[1]
            if sync_type == YSyncMessageType.SYNC_STEP1:
                reply = handle_sync_message(raw[1:], self.ydoc)
                if reply is not None:
                    # pycrdt.handle_sync_message 返回的 SYNC_STEP2 已含 YMessageType.SYNC 前导字节
                    await peer.send_bytes(reply)
                return

            if sync_type in (YSyncMessageType.SYNC_STEP2, YSyncMessageType.SYNC_UPDATE):
                # 严格服务端只读防护：viewer / reviewer 的文档写更新一律强制丢弃
                if not peer.can_write:
                    logger.debug(
                        "dropped unauthorized Yjs write from role=%s user=%s room=%s:%s",
                        peer.role,
                        peer.user_id,
                        self.pid,
                        self.rel,
                    )
                    return
                before_state = self.ydoc.get_state()
                before_text = str(self.ytext)
                try:
                    update = read_message(raw[2:])
                    if update == b"\x00\x00":
                        return
                    self.ydoc.apply_update(update)
                except Exception:  # noqa: BLE001 — 畸形帧丢弃，不影响其他协作者
                    logger.warning("invalid Yjs update ignored in %s:%s", self.pid, self.rel)
                    return
                delta = self.ydoc.get_update(before_state)
                if delta != b"\x00\x00":
                    after_text = str(self.ytext)
                    if after_text != before_text:
                        self.dirty = True
                        self.last_editor = peer.name or peer.user_id
                        self.schedule_flush()
                    await self.broadcast(create_update_message(delta), exclude_peer_id=peer.peer_id)
                return
            return

        if msg_type == YMessageType.AWARENESS:
            try:
                update = read_message(raw[1:])
            except Exception:  # noqa: BLE001
                return
            cids = _update_awareness_clocks(update, self.awareness_clocks)
            if not cids:
                cids = _extract_awareness_client_ids(update)
            if cids:
                peer.client_ids.update(cids)
                # 缓存每个 client 最新的 raw awareness 帧供新入房成员初始化（单人场景仅 1 条）
                if len(cids) == 1:
                    self.awareness_payloads[cids[0]] = raw
                elif len(self.awareness_payloads) > 64:
                    # 防止恶意多 clientID 塞爆内存
                    self.awareness_payloads.clear()
            await self.broadcast(raw, exclude_peer_id=peer.peer_id)

    async def apply_external_write(self, new_text: str) -> bool:
        """把外部磁盘写入以最小增量 diff 合并进内存 Yjs 文档并广播至全部在线成员。"""
        async with self._flush_lock:
            if not self.loaded:
                return False
            delta = _apply_text_diff_to_ytext(self.ydoc, self.ytext, new_text)
            self.last_written_text = new_text
            self.dirty = False
            self.cancel_flush()
        if delta is not None:
            await self.broadcast(create_update_message(delta))
            return True
        return False

    async def remove_peer(self, peer: CollabPeer, *, manager: CollabRoomManager) -> None:
        self.peers.pop(peer.peer_id, None)
        removed_ids = list(peer.client_ids)
        for cid in removed_ids:
            self.awareness_payloads.pop(cid, None)
        try:
            if removed_ids:
                removal_msg = _encode_awareness_removal(removed_ids, self.awareness_clocks)
                if removal_msg is not None:
                    await self.broadcast(removal_msg)

            if not self.peers:
                self.cancel_flush()
                await self.flush_to_disk(reason="collab", force_history=False)
        finally:
            if not self.peers and not self._closed:
                manager.schedule_idle_gc(self)

    async def close_and_disconnect(self, *, close_code: int = 4404, reason: str = "file_changed") -> None:
        """立即终止本房间定时器并关闭所有活跃 WebSocket 连接（用于删改文件或删除项目驱逐）。"""
        self.close()
        peers = list(self.peers.values())
        self.peers.clear()
        self.awareness_payloads.clear()
        for peer in peers:
            try:
                await peer.websocket.close(code=close_code, reason=reason)
            except Exception:  # noqa: BLE001 — 客户端可能已断连
                pass

    def close(self) -> None:
        self._closed = True
        self.cancel_flush()
        self.cancel_gc()


class CollabRoomManager:
    """进程级 Yjs 协作房间注册表（支持并发安全创建、资源上限与闲置自动回收）。"""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._rooms: dict[tuple[str, str], CollabRoom] = {}
        self._loop_guard = threading.Lock()
        self._async_locks: dict[tuple[str, str], asyncio.Lock] = {}

    def _room_lock(self, key: tuple[str, str]) -> asyncio.Lock:
        with self._loop_guard:
            lk = self._async_locks.get(key)
            if lk is None:
                lk = asyncio.Lock()
                self._async_locks[key] = lk
            return lk

    def active_room_count(self) -> int:
        with self._guard:
            return len(self._rooms)

    def get_room(self, pid: str, rel: str) -> CollabRoom | None:
        norm = (rel or "").strip().replace("\\", "/")
        if norm.startswith("./"):
            norm = norm[2:]
        with self._guard:
            return self._rooms.get((pid, norm))

    def list_project_rooms(self, pid: str) -> list[CollabRoom]:
        with self._guard:
            return [r for (rpid, _), r in self._rooms.items() if rpid == pid]

    async def get_or_create_room(self, project, rel: str) -> CollabRoom:
        canon_rel, abs_path = canonicalize_rel(project, rel)
        key = (project.id, canon_rel)
        lock = self._room_lock(key)
        async with lock:
            with self._guard:
                existing = self._rooms.get(key)
            if existing is not None:
                existing.cancel_gc()
                # 若房间处于空闲缓存态（0 人），重新进入时核对磁盘是否发生变更
                if not existing.peers:
                    disk_text = await asyncio.to_thread(self._read_disk_locked, project.dir, abs_path, existing.lock_name)
                    if disk_text != str(existing.ytext):
                        await existing.apply_external_write(disk_text)
                return existing

            with self._guard:
                if len(self._rooms) >= config.COLLAB_MAX_ROOMS:
                    # 优先尝试回收一个无连接的闲置房间
                    idle_key = next((k for k, r in self._rooms.items() if not r.peers), None)
                    if idle_key is not None:
                        old = self._rooms.pop(idle_key)
                        old.close()
                    else:
                        raise ProjectError("当前协作房间已达上限，请稍后再试", 429)

                lock_name = latex_build._source_file_lock_name(project, abs_path)
                loop = asyncio.get_running_loop()
                room = CollabRoom(project.id, canon_rel, project.dir, abs_path, lock_name, loop)
                self._rooms[key] = room

            await asyncio.to_thread(room.load_from_disk_sync)
            return room

    @staticmethod
    def _read_disk_locked(project_dir: str, abs_path: str, lock_name: str) -> str:
        with atomic.studio_lock(project_dir, lock_name):
            if os.path.isfile(abs_path):
                with open(abs_path, encoding="utf-8") as f:
                    return f.read()
            return ""

    def schedule_idle_gc(self, room: CollabRoom) -> None:
        room.cancel_gc()
        ttl = max(0.0, float(config.COLLAB_IDLE_TTL_S))
        if ttl <= 0:
            room.loop.create_task(self._gc_room(room, 0.0))
            return
        room._gc_task = room.loop.create_task(self._gc_room(room, ttl))

    async def _gc_room(self, room: CollabRoom, ttl: float) -> None:
        try:
            if ttl > 0:
                await asyncio.sleep(ttl)
            if room.peers:
                return
            await room.flush_to_disk(reason="collab", force_history=False)
            key = (room.pid, room.rel)
            with self._guard:
                cur = self._rooms.get(key)
                if cur is room and not cur.peers:
                    self._rooms.pop(key, None)
                    cur.close()
                    with self._loop_guard:
                        self._async_locks.pop(key, None)
        except asyncio.CancelledError:
            pass
        except Exception:  # noqa: BLE001
            logger.exception("collab idle gc failed: %s:%s", room.pid, room.rel)

    def notify_external_write(self, pid: str, rel: str, new_text: str) -> bool:
        """同步/异步通用外部写回钩子：将磁盘最新全文 diff 推送至活动协作房间。

        返回 True 表示命中并已调度同步至活动房间；无活动房间时 O(1) 返回 False。
        """
        room = self.get_room(pid, rel)
        if room is None:
            return False
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None

        if running is room.loop:
            room.loop.create_task(room.apply_external_write(new_text))
        else:
            try:
                room.loop.call_soon_threadsafe(lambda: room.loop.create_task(room.apply_external_write(new_text)))
            except RuntimeError:
                return False
        return True

    async def notify_external_write_async(self, pid: str, rel: str, new_text: str) -> bool:
        """异步版本：等待增量 diff 应用与广播完成（测试及异步路由可 await）。"""
        room = self.get_room(pid, rel)
        if room is None:
            return False
        return await room.apply_external_write(new_text)

    def notify_project_external_write(self, project) -> int:
        """整树操作（Git Pull / History Restore / ZIP Merge）后仅同步当前有活动房间的源文件。"""
        rooms = self.list_project_rooms(project.id)
        if not rooms:
            return 0
        synced = 0
        for room in rooms:
            if not os.path.isfile(room.abs_path):
                try:
                    running = asyncio.get_running_loop()
                except RuntimeError:
                    running = None
                if running is room.loop:
                    room.loop.create_task(
                        self.evict_room(project.id, room.rel, close_code=4404, reason="file_deleted")
                    )
                else:
                    try:
                        room.loop.call_soon_threadsafe(
                            lambda r_pid=project.id, r_rel=room.rel, r_loop=room.loop: r_loop.create_task(
                                self.evict_room(r_pid, r_rel, close_code=4404, reason="file_deleted")
                            )
                        )
                    except RuntimeError:
                        pass
                continue
            try:
                with open(room.abs_path, encoding="utf-8") as f:
                    new_text = f.read()
            except OSError:
                continue
            if self.notify_external_write(project.id, room.rel, new_text):
                synced += 1
        return synced

    async def flush_room(self, pid: str, rel: str) -> bool:
        """立即将单个活动协作房间的脏改动落盘。"""
        room = self.get_room(pid, rel)
        if room is None or not room.dirty:
            return False
        return await room.flush_to_disk(reason="collab", force_history=False)

    async def flush_project_rooms(self, pid: str) -> int:
        """立即将指定项目下所有脏协作房间落盘（编译前/手动刷盘调用），返回实际落盘房间数。"""
        rooms = self.list_project_rooms(pid)
        flushed = 0
        for r in rooms:
            if r.dirty:
                if await r.flush_to_disk(reason="collab", force_history=False):
                    flushed += 1
        return flushed

    async def evict_room(
        self, pid: str, rel: str, *, close_code: int = 4404, reason: str = "file_changed"
    ) -> bool:
        """驱逐并关闭单个活动房间（删文件/重命名时防止残留状态复活旧文件）。"""
        norm = (rel or "").strip().replace("\\", "/")
        if norm.startswith("./"):
            norm = norm[2:]
        key = (pid, norm)
        with self._guard:
            room = self._rooms.pop(key, None)
        with self._loop_guard:
            self._async_locks.pop(key, None)
        if room is None:
            return False
        await room.close_and_disconnect(close_code=close_code, reason=reason)
        return True

    async def evict_project_rooms(
        self, pid: str, *, close_code: int = 4404, reason: str = "project_deleted"
    ) -> int:
        """驱逐并关闭指定项目下全部活动房间（删除项目目录前调用）。"""
        with self._guard:
            keys = [k for k in self._rooms if k[0] == pid]
            rooms = [self._rooms.pop(k) for k in keys]
        with self._loop_guard:
            for k in keys:
                self._async_locks.pop(k, None)
        for room in rooms:
            await room.close_and_disconnect(close_code=close_code, reason=reason)
        return len(rooms)

    async def close_all(self) -> None:
        with self._guard:
            rooms = list(self._rooms.values())
            self._rooms.clear()
        for r in rooms:
            r.cancel_flush()
            r.cancel_gc()
            try:
                await r.flush_to_disk(reason="collab", force_history=False)
            except Exception:  # noqa: BLE001
                logger.warning("collab flush on shutdown failed: %s:%s", r.pid, r.rel)
            r.close()
        with self._loop_guard:
            self._async_locks.clear()

    def build_peer(self, websocket: Any, *, user: Any, role: str | None) -> CollabPeer:
        is_demo = False
        user_id = "local"
        name = "本机作者"
        avatar_color = _pick_color("local")
        can_write = True

        if config.AUTH_ON and user is not None:
            is_demo = getattr(user, "email", None) == config.DEMO_USER_EMAIL
            user_id = str(getattr(user, "id", "user"))
            name = (getattr(user, "display_name", None) or getattr(user, "email", None) or "协作者").strip()
            avatar_color = getattr(user, "avatar_color", None) or _pick_color(user_id)
            if getattr(user, "is_superuser", False):
                effective_role = "owner"
            else:
                effective_role = role or "viewer"
            can_write = effective_role in ("editor", "agent", "owner")
        else:
            effective_role = role or "owner"
            if role in ("viewer", "reviewer"):
                can_write = False

        return CollabPeer(
            peer_id=uuid.uuid4().hex[:12],
            websocket=websocket,
            can_write=can_write,
            is_demo=is_demo,
            user_id=user_id,
            name=name,
            avatar_color=avatar_color,
            role=effective_role,
        )


_MANAGER = CollabRoomManager()


def manager() -> CollabRoomManager:
    return _MANAGER


def notify_external_write(pid: str, rel: str, new_text: str) -> bool:
    return _MANAGER.notify_external_write(pid, rel, new_text)


async def notify_external_write_async(pid: str, rel: str, new_text: str) -> bool:
    return await _MANAGER.notify_external_write_async(pid, rel, new_text)


def notify_project_external_write(project) -> int:
    return _MANAGER.notify_project_external_write(project)


async def flush_room(pid: str, rel: str) -> bool:
    return await _MANAGER.flush_room(pid, rel)


async def flush_project_rooms(pid: str) -> int:
    return await _MANAGER.flush_project_rooms(pid)


async def evict_room(
    pid: str, rel: str, *, close_code: int = 4404, reason: str = "file_changed"
) -> bool:
    return await _MANAGER.evict_room(pid, rel, close_code=close_code, reason=reason)


async def evict_project_rooms(
    pid: str, *, close_code: int = 4404, reason: str = "project_deleted"
) -> int:
    return await _MANAGER.evict_project_rooms(pid, close_code=close_code, reason=reason)


async def close_all_rooms() -> None:
    await _MANAGER.close_all()
