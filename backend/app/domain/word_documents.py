"""Native DOCX storage and the narrowly scoped ONLYOFFICE server boundary.

The uploaded/saved DOCX is the source of truth. No Markdown/HTML round trip is
performed. A session key is shared by all collaborators, survives force-save,
and is replaced after the last editor's final-save callback.
"""

import asyncio
import base64
import contextlib
import difflib
import hashlib
import hmac
import io
import json
import logging
import os
import re
import secrets
import threading
import time
import weakref
import zipfile
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit, urlunsplit
from xml.etree import ElementTree

import httpx
from docx import Document
from docx.shared import Cm

from app import atomic, config
from app.domain.projects import SETTINGS_FILE, ProjectError

DOCX_MEDIA = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PLUGIN_GUID = "asc.{A9E36E21-B3F6-4D8D-B19A-61CF0E853725}"
NUMBERING_GUID = "asc.{684716C2-40E8-4F30-9B97-28321F0D7E84}"
AI_POLISH_GUID = "asc.{C4D8E2F1-A3B5-4C6D-8E9F-0A1B2C3D4E5F}"
REFS_GUID = "asc.{B7E1F4C2-8D3A-4E5F-9A6B-1C2D3E4F5A6B}"  # v0.4 文献引用桥


_PLACEHOLDER_SECRET_PREFIXES = ("change-me", "replace-with", "your-", "example")
# 就绪探测状态机（2026-12 Word 偶发「未就绪」修复）。全部时间参数见下方常量：
# - 任何「可用」结论只在距最近一次【真实探测成功】不足 GRACE_S 时有效；缓存命中、并发等待超时都不能延长它；
# - 成功结论在 OK_TTL_S 内直接复用；失败 / 宽限沿用后按 FAIL_RETRY_S 重探；
# - 单个请求等待探测的总上限是 WAIT_S（首个请求与后续等待者相同），绝不阻塞 /api/meta；
# - 同一配置同一时刻只有一个在途探测（single-flight）；探测是独立任务，发起它的请求被取消不影响其他等待者；
# - 在途探测超过 INFLIGHT_MAX_S 视为卡死，解除并替换，保证之后的探测能恢复。
_HEALTH_CACHE: dict[str, "_HealthState"] = {}
_HEALTH_OK_TTL_S = 10.0
_HEALTH_FAIL_TTL_S = 3.0
_HEALTH_GRACE_S = 30.0
_HEALTH_WAIT_S = 2.0
_PROBE_TIMEOUT_S = 1.9
_HEALTH_INFLIGHT_MAX_S = 2 * _HEALTH_WAIT_S
_ORIG_HTTPX_CLIENT = httpx.Client
_ORIG_HTTPX_ASYNC_CLIENT = httpx.AsyncClient
_PROBE_CLIENTS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = weakref.WeakKeyDictionary()
_SYNC_CLIENT_LOCK = threading.Lock()
_SHARED_SYNC_CLIENT: httpx.Client | None = None
_CLOSING_LOCK = threading.Lock()
_CLOSING_EVENTS: dict[str, threading.Event] = {}


@contextlib.contextmanager
def _sync_http_client():
    """复用底层 ONLYOFFICE 同步连接池；若测试对 httpx.Client 打桩则按次构建以保留测试行为。"""
    global _SHARED_SYNC_CLIENT
    if httpx.Client is not _ORIG_HTTPX_CLIENT:
        with httpx.Client(timeout=config.WORD_NETWORK_TIMEOUT_S, follow_redirects=False, trust_env=False) as client:
            yield client
        return
    with _SYNC_CLIENT_LOCK:
        client = _SHARED_SYNC_CLIENT
        if client is None or client.is_closed:
            client = httpx.Client(
                timeout=config.WORD_NETWORK_TIMEOUT_S,
                follow_redirects=False,
                trust_env=False,
                limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
            )
            _SHARED_SYNC_CLIENT = client
    yield client


def close_clients() -> None:
    """应用关闭时释放复用的 ONLYOFFICE 同步 HTTP 连接池。"""
    global _SHARED_SYNC_CLIENT
    with _SYNC_CLIENT_LOCK:
        client = _SHARED_SYNC_CLIENT
        _SHARED_SYNC_CLIENT = None
    if client is not None and not client.is_closed:
        client.close()


async def aclose_clients() -> None:
    """应用关闭时释放当前事件循环下复用的 ONLYOFFICE 异步健康探测客户端。"""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    client = _PROBE_CLIENTS.pop(loop, None)
    if client is not None and not client.is_closed:
        await client.aclose()


def _get_probe_client() -> httpx.AsyncClient | None:
    """复用健康探测异步连接池，避免冷态探测重复建连；测试打桩 httpx.AsyncClient 时返回 None。"""
    if httpx.AsyncClient is not _ORIG_HTTPX_ASYNC_CLIENT:
        return None
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    client = _PROBE_CLIENTS.get(loop)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=_PROBE_TIMEOUT_S,
            follow_redirects=False,
            trust_env=False,
            limits=httpx.Limits(max_connections=4, max_keepalive_connections=2),
        )
        _PROBE_CLIENTS[loop] = client
    return client


def _monotonic() -> float:
    """单调时钟间接层：生产用 time.monotonic()；测试替换此函数驱动假时钟，不触碰全局 time 模块。"""
    return time.monotonic()


log = logging.getLogger("paper_studio.word")


class _HealthState:
    """单个 ONLYOFFICE 配置的就绪探测状态。"""

    __slots__ = (
        "ready", "in_grace", "checked_at", "last_ok_at", "inflight", "inflight_started", "inflight_task",
        "consecutive_failures", "last_error", "last_ms", "served_stale",
    )

    def __init__(self) -> None:
        self.ready: bool | None = None  # 最近一次探测得出的结论；None = 尚未完成过探测
        self.in_grace = False  # True = 当前结论是「宽限沿用」（探测失败但仍在最近成功后的宽限期内）
        self.checked_at: float | None = None  # 最近一次得出结论（含宽限沿用）的单调时刻
        self.last_ok_at: float | None = None  # 最近一次真实探测成功的单调时刻（宽限的唯一起点）
        self.inflight: asyncio.Future | None = None  # 在途探测的结论；由探测任务负责 set_result，绝不被取消
        self.inflight_started: float | None = None
        self.inflight_task: asyncio.Task | None = None
        self.consecutive_failures = 0
        self.last_error: str | None = None  # timeout / connect / http_5xx / bad_body
        self.last_ms: int | None = None
        self.served_stale = 0  # 当前宽限期内沿用历史成功的次数（诊断用）


def is_placeholder_secret(secret: str) -> bool:
    low = (secret or "").strip().lower()
    return not low or any(low.startswith(prefix) for prefix in _PLACEHOLDER_SECRET_PREFIXES)


def reset_health_cache() -> None:
    _HEALTH_CACHE.clear()


def _health_key() -> tuple[str, str, bool]:
    # 密钥只取摘要：缓存键会进入诊断日志上下文，不得出现密钥原文
    digest = hashlib.sha256(config.ONLYOFFICE_JWT_SECRET.encode()).hexdigest()[:12] if config.ONLYOFFICE_JWT_SECRET else ""
    return (config.ONLYOFFICE_INTERNAL_URL, digest, config.WORD_EDITOR_ON)


def ready() -> bool:
    return bool(
        config.WORD_EDITOR_ON
        and not is_placeholder_secret(config.ONLYOFFICE_JWT_SECRET)
        and all(_valid_base(u) for u in (
            config.ONLYOFFICE_URL, config.ONLYOFFICE_INTERNAL_URL, config.ONLYOFFICE_PUBLIC_URL
        ))
    )


def _config_status() -> dict | None:
    """未开启 / 未配置时直接返回对应的 health 状态；已配置返回 None。"""
    if not config.WORD_EDITOR_ON:
        return {"status": "disabled"}
    if not ready():
        return {"status": "unconfigured"}
    return None


def classify_probe_failure(exc: BaseException | None, status: int | None, body_ok: bool) -> str:
    """把探测失败归一成稳定的类别名（不包含 URL 查询串、响应体等可能敏感的内容）。

    注意顺序：httpx 的超时（ConnectTimeout / ReadTimeout / WriteTimeout / PoolTimeout）都继承自
    httpx.TimeoutException，且同时是 HTTPError 子类——必须先判超时，否则 1.5s 探测超时会被归成 readtimeout。
    """
    if exc is None:
        if status != 200:
            return f"http_{status}"
        return "bad_body" if not body_ok else ""
    if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
        return "timeout"
    if isinstance(exc, httpx.ConnectError):
        return "connect"
    if isinstance(exc, httpx.HTTPError):
        return exc.__class__.__name__.lower()
    return "error"


async def _probe_once() -> tuple[bool, int, str]:
    """执行一次探测，返回 (是否就绪, 耗时毫秒, 失败类别)。"""
    url = f"{config.ONLYOFFICE_INTERNAL_URL}/healthcheck"
    started = time.perf_counter()
    status: int | None = None
    body_ok = False
    try:
        pooled = _get_probe_client()
        if pooled is not None:
            resp = await pooled.get(url, timeout=_PROBE_TIMEOUT_S)
        else:
            async with httpx.AsyncClient(timeout=_PROBE_TIMEOUT_S, follow_redirects=False, trust_env=False) as client:
                resp = await client.get(url)
        status = resp.status_code
        body_ok = resp.text.strip().lower() == "true"
        ok = status == 200 and body_ok
        return ok, int((time.perf_counter() - started) * 1000), classify_probe_failure(None, status, body_ok)
    except Exception as e:  # noqa: BLE001 — 探测失败一律归类，不向上抛
        return False, int((time.perf_counter() - started) * 1000), classify_probe_failure(e, status, body_ok)


def _log_transition(state: _HealthState, outcome: str) -> None:
    """记录一次就绪状态转移，仅含诊断所需字段：结论、失败类别、探测耗时、缓存状态。

    级别用 WARNING 而非 INFO：uvicorn 的默认日志配置只给自己的 logger 设级别，根 logger 仍是 WARNING，
    应用 logger 的 INFO 会被静默丢弃（真实容器验收时发现「日志一条都没有」）。这里只在状态转移时打印
    （首次成功 / 进入宽限 / 宽限到期下线 / 恢复），常规缓存命中不打日志，量很小。
    绝不记录密钥、内部地址、URL 查询串与响应体。
    """
    log.warning(
        "word_health probe outcome=%s ready=%s error=%s ms=%s fails=%s grace_used=%s since_ok=%.1fs",
        outcome,
        state.ready,
        state.last_error,
        state.last_ms,
        state.consecutive_failures,
        state.served_stale,
        (_monotonic() - state.last_ok_at) if state.last_ok_at else -1.0,
    )


def _conclusion(state: _HealthState, now: float) -> bool | None:
    """此刻有效的就绪结论（不含配置检查）。None = 尚未完成过探测。

    「可用」只在距最近一次真实成功不足 GRACE_S 时成立——无论是成功缓存、宽限沿用还是等待超时后的兜底，
    都不能把一个过期已久的成功继续当作可用。
    """
    if state.ready is None:
        return None
    if state.ready and (state.last_ok_at is None or now - state.last_ok_at >= _HEALTH_GRACE_S):
        return False
    return state.ready


def _snapshot(state: _HealthState, now: float) -> dict:
    """/api/meta 的诊断字段，与 _conclusion 出自同一时刻：status == "ok" 当且仅当对外结论为可用。"""
    conclusion = _conclusion(state, now)
    if conclusion is None or (conclusion is False and state.ready is True and not state.in_grace):
        # 尚无结论，或「只有一次过期已久的成功、当前探测尚未完成、没有失败证据」：如实报告未知
        return {"status": "unknown"}
    return {
        "status": "ok" if conclusion else "down",
        "checked_ms": state.last_ms,
        "error": state.last_error or None,
        "consecutive_failures": state.consecutive_failures,
        "age_s": round(now - state.checked_at, 1) if state.checked_at is not None else None,
        "grace": bool(conclusion and state.in_grace),
    }


def _record(state: _HealthState, ok: bool, ms: int, err: str, checked: float) -> bool:
    """把一次真实探测的结果写入状态并返回对外结论。只有探测任务调用它。"""
    state.last_ms = ms
    state.last_error = err
    if ok:
        was_down = state.ready is False
        was_first = state.ready is None
        was_stale = state.in_grace or state.served_stale > 0
        state.ready = True
        state.checked_at = checked
        state.last_ok_at = checked
        state.consecutive_failures = 0
        state.in_grace = False
        state.served_stale = 0
        if was_first:
            _log_transition(state, "first_ok")
        elif was_down:
            _log_transition(state, "recovered")
        elif was_stale:
            _log_transition(state, "confirmed")  # 宽限期内的复核探测成功
        return True
    state.consecutive_failures += 1
    if state.last_ok_at is not None and (checked - state.last_ok_at) < _HEALTH_GRACE_S:
        # 宽限自最近一次真实成功起算，以探测完成时刻判断：期内失败沿用成功结论，按失败间隔复核
        state.checked_at = checked
        state.ready = True
        state.in_grace = True
        state.served_stale += 1
        if state.consecutive_failures == 1:
            _log_transition(state, "grace")
        return True
    was_ready = state.ready is not False  # 此前对外是可用（或尚无结论）-> 这次是翻转点
    state.ready = False
    state.checked_at = checked
    state.in_grace = False
    state.served_stale = 0
    if was_ready:
        # 只在结论翻转时打印（持续故障期间每 FAIL_TTL_S 重探一次，不得每次都刷同质日志）
        _log_transition(state, "first_fail" if state.last_ok_at is None else "expired")
    return False


def _resolve(fut: asyncio.Future, value: bool) -> None:
    if not fut.done():
        fut.set_result(value)


def _task_done(task: asyncio.Task) -> None:
    """取回探测任务的异常，避免「exception was never retrieved」；只记录异常类型名。"""
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:  # pragma: no cover — _probe_and_record 已兜住异常，这里只是保险
        log.warning("word_health probe task crashed error=%s", type(exc).__name__)


async def _probe_and_record(state: _HealthState, fut: asyncio.Future) -> bool:
    """在途探测任务：唯一写入状态的地方。正常结束、被取消或内部出错都保证给等待者一个结论。"""
    try:
        ok, ms, err = await _probe_once()
        conclusion = _record(state, ok, ms, err, _monotonic())
    except asyncio.CancelledError:
        # 探测被取消（在途卡死被替换，或事件循环关闭）：没有拿到结果，不当作失败记账，等待者沿用当前结论
        conclusion = bool(_conclusion(state, _monotonic()))
        raise
    except Exception as e:  # noqa: BLE001 — 记账内部异常不能让等待者悬着
        log.warning("word_health probe record failed error=%s", type(e).__name__)
        conclusion = bool(_conclusion(state, _monotonic()))
    finally:
        # 先解除在途标记再唤醒等待者：等待者醒来时看到的是完整状态。
        # 只有仍是「当前在途」时才解除——被判卡死并替换的旧探测不得清掉新探测的标记。
        if state.inflight is fut:
            state.inflight = None
            state.inflight_started = None
            state.inflight_task = None
        _resolve(fut, conclusion)
    return conclusion


async def _wait(fut: asyncio.Future, state: _HealthState) -> tuple[bool, dict]:
    """等待在途探测，总时长不超过 WAIT_S；超时沿用此刻仍然有效的结论（过期成功不算）。"""
    try:
        await asyncio.wait_for(asyncio.shield(fut), _HEALTH_WAIT_S)
    except TimeoutError:
        pass  # 在途探测继续运行，完成后仍会更新状态
    # 不捕获 CancelledError：本请求被取消时探测任务独立继续，其他等待者不受影响
    snap = _snapshot(state, _monotonic())
    return snap["status"] == "ok", snap


async def service_state(*, force_refresh: bool = False) -> tuple[bool, dict]:
    """返回（是否就绪，health 诊断字段），两者出自同一次评估，表达同一结论。

    供 /api/meta 使用。规则见文件上方状态机说明。
    """
    config_status = _config_status()
    if config_status is not None:
        return False, config_status
    now = _monotonic()
    state = _HEALTH_CACHE.get(_health_key())
    if state is None:
        state = _HealthState()
        _HEALTH_CACHE[_health_key()] = state

    if not force_refresh and state.checked_at is not None:
        age = now - state.checked_at
        if state.in_grace:
            # 宽限沿用只能在复核间隔内、且宽限尚未到期时复用
            fresh = age < _HEALTH_FAIL_TTL_S and _conclusion(state, now) is True
        elif state.ready is True:
            fresh = age < _HEALTH_OK_TTL_S
        else:
            fresh = age < _HEALTH_FAIL_TTL_S
        if fresh:
            snap = _snapshot(state, now)
            return snap["status"] == "ok", snap

    fut = state.inflight
    if fut is not None:
        stalled = (
            state.inflight_started is not None
            and now - state.inflight_started > _HEALTH_INFLIGHT_MAX_S
            and not fut.done()
        )
        if stalled:
            # 卡死的在途探测：解除标记、让它的等待者立刻拿到当前结论并取消它，随后正常发起新探测
            stale_task = state.inflight_task
            state.inflight = None
            state.inflight_started = None
            state.inflight_task = None
            _resolve(fut, bool(_conclusion(state, now)))
            if stale_task is not None and not stale_task.done():
                stale_task.cancel()
            log.warning("word_health probe stalled after %.1fs and was replaced", _HEALTH_INFLIGHT_MAX_S)
        else:
            return await _wait(fut, state)

    # 发起一次新的探测。探测是独立任务：即使本请求随后被取消（客户端断开），探测与其他等待者都不受影响。
    fut = asyncio.get_running_loop().create_future()
    state.inflight = fut
    state.inflight_started = _monotonic()
    task = asyncio.create_task(_probe_and_record(state, fut))
    state.inflight_task = task
    task.add_done_callback(_task_done)
    return await _wait(fut, state)


async def service_ready(*, force_refresh: bool = False) -> bool:
    """Word 模式已配置且 ONLYOFFICE Document Server 可达（结论规则见 service_state）。"""
    return (await service_state(force_refresh=force_refresh))[0]


def health_snapshot() -> dict:
    """当前 health 诊断字段的只读快照（探测耗时、失败类型、缓存状态；不含地址与密钥）。

    /api/meta 请用 service_state —— 那里的 ready 与 health 出自同一次评估。
    """
    config_status = _config_status()
    if config_status is not None:
        return config_status
    state = _HEALTH_CACHE.get(_health_key())
    if state is None:
        return {"status": "unknown"}
    return _snapshot(state, _monotonic())


def _valid_base(url: str) -> bool:
    try:
        p = urlsplit(url)
        _ = p.port
        return p.scheme in ("http", "https") and bool(p.hostname) and not (
            p.username or p.password or p.query or p.fragment)
    except ValueError:
        return False


def require_ready() -> None:
    if not config.WORD_EDITOR_ON:
        raise ProjectError("Word 编辑器未开启", 404)
    if not ready():
        raise ProjectError(
            "Word 服务尚未配置：请启动 ONLYOFFICE 并配置 ONLYOFFICE_JWT_SECRET（或 PATENT_STUDIO_ONLYOFFICE_JWT_SECRET）",
            503,
        )


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sign(payload: dict) -> str:
    if not config.ONLYOFFICE_JWT_SECRET:
        raise ProjectError("Word 服务未配置签名密钥", 503)
    header = _b64(b'{"alg":"HS256","typ":"JWT"}')
    body = _b64(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode())
    msg = f"{header}.{body}"
    signature = hmac.new(config.ONLYOFFICE_JWT_SECRET.encode(), msg.encode(), hashlib.sha256).digest()
    return f"{msg}.{_b64(signature)}"


def verify(token: str, max_bytes=65536) -> dict:
    try:
        if not config.ONLYOFFICE_JWT_SECRET or not isinstance(token, str) or len(token) > max_bytes:
            raise ValueError()
        head, body, sig = token.split(".")
        def decode(x):
            return base64.urlsafe_b64decode(x + "=" * (-len(x) % 4))
        if json.loads(decode(head)).get("alg") != "HS256":
            raise ValueError()
        expected = hmac.new(config.ONLYOFFICE_JWT_SECRET.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(decode(sig), expected):
            raise ValueError()
        payload = json.loads(decode(body))
        if not isinstance(payload, dict) or ("exp" in payload and float(payload["exp"]) <= time.time()):
            raise ValueError()
        return payload
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, UnicodeError, json.JSONDecodeError):
        raise ProjectError("Word 服务签名无效或已过期", 403) from None


def capability(pid: str, key: str, purpose: str) -> str:
    return sign({"aud": "studio-word-cap", "pid": pid, "key": key, "purpose": purpose,
                 "exp": int(time.time()) + 7 * 86400})


def check_capability(token: str, pid: str, key: str, purpose: str) -> None:
    p = verify(token)
    if any(p.get(k) != v for k, v in {"aud": "studio-word-cap", "pid": pid,
                                     "key": key, "purpose": purpose}.items()):
        raise ProjectError("Word 服务访问凭据不匹配", 403)


def verify_callback(body: dict, authorization: str = "") -> dict:
    token = body.get("token") or authorization.removeprefix("Bearer ")
    signed = verify(token, max_bytes=8 * 1024 * 1024)
    if signed.get("operation") not in (None, "callback"):
        raise ProjectError("Word 回调令牌用途不匹配", 403)
    signed = signed.get("payload", signed)
    # DS may truncate HTTP history/changesurl to keep its Authorization header
    # below 7 KB AFTER minting the full body JWT. We use no history metadata:
    # authenticate only the fields this integration actually consumes.
    fields = ("key", "status", "url", "userdata", "forcesavetype", "lastsave", "notmodified")
    if not isinstance(signed, dict) or any(k in body and body[k] != signed.get(k) for k in fields):
        raise ProjectError("Word 回调内容与签名不符", 403)
    return {k: signed[k] for k in fields if k in signed}


def verify_download(authorization: str, url: str) -> None:
    """校验 DS 下载请求的 JWT（同 secret 签名，payload.url 必须等于本次请求的 URL）。

    注意：DS 10.0 的下载 JWT **不带 operation 字段**（operation 只出现在 callback JWT），
    不能据此拒绝——签名不可伪造 + payload.url 逐一比对已足够防「复制 document.url 绕过下载策略」。"""
    signed = verify(authorization.removeprefix("Bearer "))
    if signed.get("payload", {}).get("url") != url:
        raise ProjectError("Word 文件请求需要 ONLYOFFICE 下载签名", 403)


def validate_docx(data: bytes) -> None:
    if not data or len(data) > config.WORD_MAX_BYTES:
        raise ProjectError("Word 文件为空或超过 50 MB", 413)
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
            if len(infos) > 10000 or sum(i.file_size for i in infos) > 250 * 1024 * 1024:
                raise ValueError("解压后的文件过大")
            names = [i.filename for i in infos]
            if len(names) != len(set(names)) or any(i.flag_bits & 1 for i in infos):
                raise ValueError("不支持加密或重名 ZIP 条目")
            if any(n.startswith(("/", "\\")) or ".." in n.replace("\\", "/").split("/") for n in names):
                raise ValueError("文件路径不合法")
            if "word/document.xml" not in names or "[Content_Types].xml" not in names:
                raise ValueError("缺少 DOCX 文档内容")
            if any(n.lower().endswith("vbaproject.bin") for n in names):
                raise ValueError("不接受含宏的文档，请另存为 DOCX")
            types = ElementTree.fromstring(z.read("[Content_Types].xml"))
            valid = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
            if not any(e.attrib.get("PartName") == "/word/document.xml"
                       and e.attrib.get("ContentType") == valid for e in types):
                raise ValueError("请上传普通 DOCX 文件")
            root = ElementTree.fromstring(z.read("word/document.xml"))
            if root.tag != "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}document":
                raise ValueError("文档 XML 类型不合法")
            bad = z.testzip()
            if bad:
                raise ValueError("压缩包内容损坏")
    except (zipfile.BadZipFile, KeyError, ValueError, RuntimeError, ElementTree.ParseError) as e:
        raise ProjectError(f"无法读取 DOCX：{e}", 422) from e


def make_document(title: str, template: str) -> bytes:
    from app.domain import paper_templates

    tpl = paper_templates.get("docx", template)
    if template != "blank":
        # A journal template is a document, not a bag of paragraph styles.
        # Keep every section, header, drawing, field and run intact. The project
        # title is metadata; it must not replace the template's formatted title.
        path = tpl["document"]
        with open(path, "rb") as f:
            return f.read()
    d = Document()
    d.core_properties.title = title
    d.add_paragraph(title, style="Title")
    d.sections[0].page_width, d.sections[0].page_height = Cm(21), Cm(29.7)
    d.add_paragraph("")
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


def _base(project_dir: str) -> str:
    return os.path.join(project_dir, ".studio", "word")


def document_path(project_dir: str) -> str:
    return os.path.join(project_dir, "document.docx")


def _state_path(project_dir: str) -> str:
    return os.path.join(_base(project_dir), "state.json")


def _load(project_dir: str) -> dict:
    try:
        with open(_state_path(project_dir), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise ProjectError("Word 保存记录无法读取，请保留原稿并联系管理员", 500) from e


def _now() -> str:
    return datetime.now(UTC).isoformat()


def create(store, title: str, data: bytes, submission=None, source="import"):
    validate_docx(data)
    pid = store.unique_pid("word-paper-" + secrets.token_hex(4))
    d = os.path.join(store.root, pid)
    os.makedirs(d, exist_ok=False)
    settings = {"document_type": "paper", "source_format": "docx", "title": title, "style": {}}
    if submission:
        settings["submission"] = {k: str(v)[:200] for k, v in submission.items() if v}
    atomic.write_json(os.path.join(d, SETTINGS_FILE), settings)
    state = {"version": 0, "versions": [], "key": secrets.token_hex(20), "closed": False,
             "saving": False, "receipts": []}
    with atomic.studio_lock(d, "word"):
        _persist(d, state, data, source)
    return store.get(pid)


def _prune_versions(d: str, state: dict) -> None:
    """按保留上限清理早年未加标签且非当前版本的历史 DOCX 副本，防 versions/ 无限膨胀。"""
    keep = config.WORD_VERSION_KEEP
    versions = state.get("versions") or []
    if keep <= 0 or len(versions) <= keep:
        return
    cur_sha = state.get("sha")
    keep_indices = set(range(max(0, len(versions) - keep), len(versions)))
    kept: list[dict] = []
    removed_ids: list[str] = []
    for idx, entry in enumerate(versions):
        if idx in keep_indices or entry.get("label") or entry.get("sha") == cur_sha:
            kept.append(entry)
        else:
            removed_ids.append(entry["id"])
    if not removed_ids:
        return
    state["versions"] = kept
    for vid in removed_ids:
        vpath = os.path.join(_base(d), "versions", vid + ".docx")
        try:
            os.remove(vpath)
        except OSError:
            pass


def _persist(d: str, state: dict, data: bytes, source: str, complete_save=True) -> dict:
    sha = hashlib.sha256(data).hexdigest()
    if sha != state.get("sha"):
        version = state["version"] + 1
        vid = f"v{version:06d}-{sha[:12]}"
        created = _now()
        atomic.write_bytes(os.path.join(_base(d), "versions", vid + ".docx"), data)
        atomic.write_bytes(document_path(d), data)
        state.update(sha=sha, version=version, updated_at=created)
        state["versions"].append({"id": vid, "sha": sha, "created_at": created, "source": source})
        _prune_versions(d, state)
    if complete_save:
        state["saving"] = False
    state["updated_at"] = _now()
    state.pop("last_error", None)
    atomic.write_json(_state_path(d), state)
    return state


def _public_state(s: dict) -> dict:
    """state.json → 前端快照的统一投影（upload_version 与 GET /word/state 必须同形）。"""
    return {k: s[k] for k in ("sha", "version", "updated_at", "saving", "versions")} | {
        "last_error": s.get("last_error"), "last_saved_request_id": s.get("last_saved_request_id"),
        "doc_key": s.get("key")}


def state(d: str) -> dict:
    with atomic.studio_lock(d, "word"):
        return _public_state(_load(d))


def upload_version(d: str, data: bytes, expected_sha: str = "") -> dict:
    """桌面 Word 往返闭环：上传本地修改稿为新版本。全部判定与落盘在锁内完成。

    内容有变化时轮换 DS 会话键并清空保存凭据：旧浏览器页签的延迟回调带着旧 key，
    在 callback 处因 key 不匹配被 409 拒绝，不会覆写刚上传的 DOCX；浏览器端随后
    用新 doc_key 重开编辑器，从服务端拉取最新文件。"""
    validate_docx(data)
    expected = (expected_sha or "").strip().lower()
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if s.get("saving"):
            raise ProjectError("文档服务正在回传保存，请等待保存完成后再上传本地修改稿", 409)
        if expected and expected != s.get("sha"):
            raise ProjectError("服务器在此期间已有他人保存新版本，请刷新核对最新版本后再上传", 409)
        unchanged = hashlib.sha256(data).hexdigest() == s.get("sha")
        if not unchanged:
            s.update(key=secrets.token_hex(20), closed=False)
            for field in ("save_nonce", "last_saved_request_id", "ds_lastsave", "ds_last_save_was_manual"):
                s.pop(field, None)
            s = _persist(d, s, data, "upload-version")
        out = {"version": s["version"], "sha": s["sha"], "doc_key": s.get("key"),
               "unchanged": unchanged, "state": _public_state(s)}
        return out


def renumber_citations(d: str, *, expected_sha: str = "", transform_fn) -> dict:
    """服务端确定性重排正文引用编号（P1-0-B）。全部判定与落盘在锁内完成。

    transform_fn(data) -> (new_data, payload)：new_data 为重排后 DOCX 字节（无变化时为原字节）；
    payload 为业务返回段（mapping / order / warnings / rebuilt_block）。fail-closed 校验失败以
    ProjectError(409/422) 抛出，绝不半途改写正文。内容有变化时轮换 DS 会话键并清空保存凭据
    （与 upload-version 同语义）：旧浏览器页签的延迟回调带着旧 key 在 callback 处被 409 拒绝，
    不会覆写刚重排的 DOCX；浏览器端随后用新 doc_key 重开编辑器，从服务端拉取最新文件。"""
    expected = (expected_sha or "").strip().lower()
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if s.get("saving"):
            raise ProjectError("文档服务正在回传保存，请等待保存完成后再重排引用", 409)
        if expected and expected != s.get("sha"):
            raise ProjectError("服务器在此期间已有他人保存新版本，请刷新核对最新版本后再重排", 409)
        with open(document_path(d), "rb") as f:
            data = f.read()
        new_data, payload = transform_fn(data)
        unchanged = new_data == data
        if not unchanged:
            validate_docx(new_data)
            s.update(key=secrets.token_hex(20), closed=False)
            for field in ("save_nonce", "last_saved_request_id", "ds_lastsave", "ds_last_save_was_manual"):
                s.pop(field, None)
            s = _persist(d, s, new_data, "renumber-citations")
        out = {"changed": not unchanged, "doc_key": s.get("key"), "state": _public_state(s)}
        out.update(payload)
        return out


def session(d: str, rotate_if_closed: bool = True) -> dict:
    """当前 DS 会话状态。rotate_if_closed=False 为只读读取（任务箱校验/页面自愈用，
    不产生轮换副作用——v0.4.1 实测：查询路径 rotate 会让插件 iframe 的固定 key 永不匹配）。"""
    if rotate_if_closed:
        norm_d = os.path.realpath(d)
        with _CLOSING_LOCK:
            closing_ev = _CLOSING_EVENTS.get(norm_d)
        if closing_ev is not None:
            closing_ev.wait(timeout=5.0)
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if s.get("closed") and rotate_if_closed:
            s.update(key=secrets.token_hex(20), closed=False, saving=False)
            s.pop("save_nonce", None)
            s.pop("last_saved_request_id", None)
            s.pop("ds_lastsave", None)
            s.pop("ds_last_save_was_manual", None)
            atomic.write_json(_state_path(d), s)
        return s


def session_file(d: str, key: str) -> str:
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if key != s["key"] or s.get("closed"):
            raise ProjectError("Word 编辑会话已结束，请重新打开文档", 409)
        return document_path(d)


_VID_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")


def _safe_vid_path(d: str, vid: str) -> str:
    if not vid or ".." in vid or "/" in vid or "\\" in vid or not _VID_RE.match(vid):
        raise ProjectError("Word 版本不存在", 404)
    versions_dir = os.path.realpath(os.path.join(_base(d), "versions"))
    vpath = os.path.realpath(os.path.join(versions_dir, vid + ".docx"))
    if not vpath.startswith(versions_dir + os.sep):
        raise ProjectError("Word 版本不存在", 404)
    return vpath


def version_path(d: str, vid: str) -> str:
    s = _load(d)
    if not any(v["id"] == vid for v in s["versions"]):
        raise ProjectError("Word 版本不存在", 404)
    return _safe_vid_path(d, vid)


def _origin(p):
    return p.scheme, p.hostname, p.port or (443 if p.scheme == "https" else 80)


def server_download_url(url: str) -> str:
    """Accept only configured DS cache URLs; redirect following is always disabled."""
    try:
        p = urlsplit(url)
        targets = [urlsplit(config.ONLYOFFICE_INTERNAL_URL), urlsplit(config.ONLYOFFICE_URL)]
        match = next((t for t in targets if _origin(p) == _origin(t)), None)
        if match is None or p.username or p.password or p.fragment or "\\" in p.path:
            raise ValueError()
        prefix = match.path.rstrip("/") + "/cache/"
        if not p.path.startswith(prefix) or any(x in p.path.lower() for x in ("%2f", "%5c", "%2e", "/../")):
            raise ValueError()
        internal = urlsplit(config.ONLYOFFICE_INTERNAL_URL)
        path = internal.path.rstrip("/") + p.path[len(match.path.rstrip("/")):]
        return urlunsplit((internal.scheme, internal.netloc, path, p.query, ""))
    except (ValueError, TypeError):
        raise ProjectError("拒绝下载非配置 ONLYOFFICE 服务的文件地址", 400) from None


def fetch_document(url: str, pdf=False) -> bytes:
    target = server_download_url(url)
    try:
        with _sync_http_client() as c:
            with c.stream("GET", target) as r:
                if r.status_code != 200:
                    raise ProjectError(f"ONLYOFFICE 文件下载失败（HTTP {r.status_code}）", 502)
                data = bytearray()
                for chunk in r.iter_bytes():
                    data.extend(chunk)
                    if len(data) > config.WORD_MAX_BYTES:
                        raise ProjectError("ONLYOFFICE 返回文件超过 50 MB", 413)
    except httpx.HTTPError as e:
        raise ProjectError("ONLYOFFICE 文件下载失败或超时，原稿保持已保存版本", 502) from e
    result = bytes(data)
    if pdf:
        if not result.startswith(b"%PDF-"):
            raise ProjectError("ONLYOFFICE 返回的文件不是有效 PDF", 502)
    else:
        validate_docx(result)
    return result


def server_request(path: str, body: dict) -> dict:
    payload = dict(body)
    operation = "converter" if path.split("?", 1)[0] == "/converter" else "command"
    payload["token"] = sign({**body, "operation": operation})
    try:
        with _sync_http_client() as client:
            r = client.post(config.ONLYOFFICE_INTERNAL_URL + path, json=payload,
                            headers={"Accept": "application/json",
                                     "Authorization": "Bearer " + sign({"payload": body, "operation": operation})})
            r.raise_for_status()
            response = r.json()
            if not isinstance(response, dict):
                raise ValueError()
            return response
    except (httpx.HTTPError, ValueError) as e:
        raise ProjectError("无法连接 ONLYOFFICE，请检查文档服务与 JWT 配置", 502) from e


def request_save(d: str) -> dict:
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if s.get("closed"):
            return {"pending": False, "unchanged": True}
        if s.get("saving"):
            requested = datetime.fromisoformat(s.get("save_requested_at", _now()))
            if (datetime.now(UTC) - requested).total_seconds() < 90:
                raise ProjectError("已有 Word 保存正在进行，请等待完成后重试", 409)
        key, nonce = s["key"], secrets.token_hex(12)
        previous_nonce = s.get("save_nonce")
        s.update(saving=True, save_nonce=nonce, save_requested_at=_now())
        s.pop("last_error", None)
        atomic.write_json(_state_path(d), s)
    try:
        result = server_request("/command", {"c": "forcesave", "key": key, "userdata": nonce})
        error = result.get("error", -1)
        if error not in (0, 4):
            raise ProjectError(f"ONLYOFFICE 无法保存（错误 {error}），请稍后重试", 502)
    except Exception:
        with atomic.studio_lock(d, "word"):
            s = _load(d)
            if s["key"] == key and s.get("save_nonce") == nonce:
                s["saving"] = False
                # Keep the nonce: an accepted DS command may finish after an
                # HTTP timeout. That callback can still safely save its data.
                atomic.write_json(_state_path(d), s)
        raise
    if error == 4:
        with atomic.studio_lock(d, "word"):
            s = _load(d)
            if s["key"] == key and s.get("save_nonce") == nonce:
                s["saving"] = False
                if previous_nonce:
                    s["save_nonce"] = previous_nonce
                else:
                    s.pop("save_nonce", None)
                # NotModified also covers an existing DS save in progress. It
                # does not mean the stored DOCX is damaged: report this attempt
                # as unconfirmed without poisoning future clean downloads.
                atomic.write_json(_state_path(d), s)
        raise ProjectError(
            "文档服务没有启动新的保存任务，尚未确认本次保存。请保留编辑页面并稍后重试；"
            "如需取回文件，可从「版本」下载服务器已保存版本（不包含尚未回传的修改）。", 409)
    return {"pending": True, "request_id": nonce}


def callback(d: str, key: str, payload: dict) -> dict:
    if payload.get("key") != key:
        raise ProjectError("Word 回调文档标识不匹配", 403)
    status = payload.get("status")
    receipt = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    norm_d = os.path.realpath(d)
    closing_ev: threading.Event | None = None
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if receipt in s.get("receipts", []):
            return {"error": 0}
        if key != s["key"] or s.get("closed"):
            raise ProjectError("已拒绝过期 Word 会话保存", 409)
        if status in (3, 7):
            userdata = payload.get("userdata")
            if (status == 3 or (userdata and userdata == s.get("save_nonce"))
                    or (not userdata and not s.get("saving"))):
                s.update(saving=False, last_error="ONLYOFFICE 保存失败，请保留编辑器并重试")
            atomic.write_json(_state_path(d), s)
            return {"error": 0}
        if status not in (2, 6):
            if status == 4:
                s.update(closed=True, saving=False)
                s["receipts"] = (s.get("receipts", []) + [receipt])[-100:]
                atomic.write_json(_state_path(d), s)
            return {"error": 0}
        # Manual force-save callbacks carry our nonce. A late command response
        # must never finish a newer explicit save request.
        if status == 6 and payload.get("userdata") and payload["userdata"] != s.get("save_nonce"):
            raise ProjectError("已拒绝过期 Word 保存请求", 409)
        if status == 2:
            closing_ev = threading.Event()
            with _CLOSING_LOCK:
                _CLOSING_EVENTS[norm_d] = closing_ev
    try:
        try:
            data = fetch_document(payload.get("url", ""))
        except ProjectError:
            with atomic.studio_lock(d, "word"):
                s = _load(d)
                if key == s["key"] and (status == 2 or not s.get("saving")
                                        or payload.get("userdata") == s.get("save_nonce")):
                    s.update(saving=False, last_error="Word 保存文件接收失败，原稿保持上次保存版本，请重试保存")
                    atomic.write_json(_state_path(d), s)
            raise
        with atomic.studio_lock(d, "word"):
            s = _load(d)
            if receipt in s.get("receipts", []):
                return {"error": 0}
            if key != s["key"] or s.get("closed"):
                raise ProjectError("已拒绝过期 Word 会话保存", 409)
            if status == 6 and payload.get("userdata") and payload["userdata"] != s.get("save_nonce"):
                raise ProjectError("已拒绝过期 Word 保存请求", 409)
            s["receipts"] = (s.get("receipts", []) + [receipt])[-100:]
            if status == 2:
                s["closed"] = True
            manual_ack = status == 6 and bool(payload.get("userdata")) and payload["userdata"] == s.get("save_nonce")
            if manual_ack:
                s["last_saved_request_id"] = payload["userdata"]
            def saved_time(value):
                try:
                    return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
                except (ValueError, TypeError):
                    return None
            previous_time = saved_time(s.get("ds_lastsave"))
            incoming_time = saved_time(payload.get("lastsave"))
            older = (previous_time is not None and incoming_time is not None and incoming_time < previous_time)
            # DS lastsave may have second precision. At an equal timestamp retain
            # an already acknowledged manual snapshot over a delayed auto-save.
            older_auto = (status == 6 and not payload.get("userdata") and s.get("ds_last_save_was_manual")
                          and (incoming_time is None or (previous_time is not None and incoming_time <= previous_time)))
            if older or older_auto:
                if status == 2 or manual_ack:
                    s["saving"] = False
                atomic.write_json(_state_path(d), s)
                return {"error": 0}
            if incoming_time is not None:
                s["ds_lastsave"] = payload["lastsave"]
            s["ds_last_save_was_manual"] = manual_ack
            # An earlier auto-save snapshot can update versions while a newer
            # manual save is pending, but must never acknowledge that request.
            _persist(d, s, data, "onlyoffice-final" if status == 2 else "onlyoffice-forcesave",
                     complete_save=status == 2 or manual_ack or not s.get("saving"))
    finally:
        if closing_ev is not None:
            with _CLOSING_LOCK:
                if _CLOSING_EVENTS.get(norm_d) is closing_ev:
                    _CLOSING_EVENTS.pop(norm_d, None)
            closing_ev.set()
    return {"error": 0}


def editor_config(project, role: str | None, user: dict, browser_base: str,
                  permissions: dict) -> dict:
    require_ready()
    s = session(project.dir)
    pid, key = project.id, s["key"]
    public = config.ONLYOFFICE_PUBLIC_URL
    path = f"{quote(pid)}/{key}"
    can_edit = role in (None, "owner", "agent", "editor")
    review = role == "reviewer"
    doc_permissions = {"edit": can_edit, "review": can_edit or review,
                       "comment": bool(permissions.get("allow_comment", True)),
                       "download": bool(permissions.get("allow_download", True)),
                       "copy": bool(permissions.get("allow_copy", True)),
                       "print": bool(permissions.get("allow_download", True)),
                       "modifyContentControl": can_edit, "modifyFilter": can_edit}
    cfg = {"documentType": "word", "type": "desktop", "width": "100%", "height": "100%",
           "document": {"title": project.title + ".docx", "fileType": "docx", "key": key,
               "url": f"{public}/api/office/document/{path}?cap={capability(pid, key, 'document')}",
               "permissions": doc_permissions},
           "editorConfig": {"lang": "zh-CN", "mode": "edit" if can_edit or review else "view", "user": user,
               "callbackUrl": f"{public}/api/office/callback/{path}?cap={capability(pid, key, 'callback')}",
               "coEditing": {"mode": "fast", "change": False},
               "customization": {"forcesave": True, "autosave": True,
                   "review": {"trackChanges": review}},
               "plugins": {"autostart": ([NUMBERING_GUID, AI_POLISH_GUID, REFS_GUID] if can_edit else []),
                   "pluginsData": [browser_base.rstrip("/") + "/api/office-plugin/config.json",
                                   browser_base.rstrip("/") + "/api/office-plugin/native/config.json",
                                   browser_base.rstrip("/") + "/api/office-plugin-ai/config.json",
                                   browser_base.rstrip("/") + "/api/office-plugin-refs/config.json",
                                   browser_base.rstrip("/") + "/api/office-charts/config.json"]}}}
    cfg["token"] = sign(cfg)
    return {"document_server_url": config.ONLYOFFICE_URL, "config": cfg}


def export_pdf(project) -> dict:
    require_ready()
    with atomic.studio_lock(project.dir, "word"):
        s = _load(project.dir)
        if s.get("saving"):
            raise ProjectError("Word 正在保存，请等待保存完成后导出 PDF", 409)
        version, sha = s["versions"][-1], s["sha"]
    path = os.path.join(_base(project.dir), "exports", sha + ".pdf")
    if not os.path.isfile(path):
        vid = version["id"]
        cap = capability(project.id, vid, "version")
        url = (config.ONLYOFFICE_PUBLIC_URL + f"/api/office/version/{quote(project.id)}/{vid}?cap={cap}")
        result = server_request("/converter", {"async": False, "filetype": "docx", "outputtype": "pdf",
            "key": "pdf-" + sha[:48], "url": url, "title": project.title + ".docx"})
        if result.get("error") or not result.get("endConvert") or not result.get("fileUrl"):
            raise ProjectError(f"ONLYOFFICE PDF 转换失败（错误 {result.get('error', 'unknown')}）", 502)
        atomic.write_bytes(path, fetch_document(result["fileUrl"], pdf=True))
    return {"url": f"/api/projects/{quote(project.id)}/word/pdf/{sha}.pdf", "sha": sha}


def label_version(d: str, vid: str, label: str) -> dict:
    """为指定已保存 Word 版本设置或清空里程碑标签（<=80 字符）。"""
    if not vid or ".." in vid or not _VID_RE.match(vid):
        raise ProjectError("Word 版本不存在", 404)
    clean = str(label or "").strip()[:80]
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        target = next((v for v in s["versions"] if v["id"] == vid), None)
        if target is None:
            raise ProjectError("Word 版本不存在", 404)
        if clean:
            target["label"] = clean
        else:
            target.pop("label", None)
        atomic.write_json(_state_path(d), s)
        return _public_state(s)


def restore_version(d: str, vid: str, *, expected_sha: str | None = None) -> dict:
    """非破坏式恢复历史版本为最新当前稿（生成新版本 + 轮换 doc_key + 乐观锁校验）。"""
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        if s.get("saving"):
            raise ProjectError("Word 正在保存，请等待保存完成后再恢复版本", 409)
        if expected_sha and s.get("sha") != expected_sha:
            raise ProjectError("文档已更新，当前快照已过期（409），请刷新后重试", 409)
        target = next((v for v in s["versions"] if v["id"] == vid), None)
        if target is None:
            raise ProjectError("Word 版本不存在", 404)
        vpath = _safe_vid_path(d, vid)
        if not os.path.isfile(vpath):
            raise ProjectError("Word 版本文件缺失", 404)
        with open(vpath, "rb") as f:
            data = f.read()
        validate_docx(data)
        if hashlib.sha256(data).hexdigest() == s.get("sha"):
            return _public_state(s)
        s.update(key=secrets.token_hex(20), closed=False)
        for field in ("save_nonce", "last_saved_request_id", "ds_lastsave", "ds_last_save_was_manual"):
            s.pop(field, None)
        s = _persist(d, s, data, f"restore:{vid}")
        src_label = target.get("label") or vid[:12]
        s["versions"][-1]["label"] = f"恢复自 {src_label}"[:80]
        atomic.write_json(_state_path(d), s)
        return _public_state(s)


def _extract_docx_lines(path: str) -> list[str]:
    doc = Document(path)
    out: list[str] = []
    for p in doc.paragraphs:
        parts = p.text.splitlines()
        out.extend(parts if parts else [""])
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.replace("\n", " ").strip() for c in row.cells]
            out.append("[表格] " + " | ".join(cells))
    return out


def diff_versions(d: str, base_vid: str, target_vid: str) -> dict:
    """比较两个已保存 Word 版本的正文与表格文本差异，输出 unified diff。"""
    with atomic.studio_lock(d, "word"):
        s = _load(d)
        base_v = next((v for v in s["versions"] if v["id"] == base_vid), None)
        target_v = next((v for v in s["versions"] if v["id"] == target_vid), None)
        if base_v is None or target_v is None:
            raise ProjectError("指定的对比 Word 版本不存在", 404)
    base_path = _safe_vid_path(d, base_vid)
    target_path = _safe_vid_path(d, target_vid)
    if not os.path.isfile(base_path) or not os.path.isfile(target_path):
        raise ProjectError("Word 版本文件缺失", 404)

    base_lines = _extract_docx_lines(base_path)
    target_lines = _extract_docx_lines(target_path)
    from_lbl = str(base_v.get("label") or base_vid)
    to_lbl = str(target_v.get("label") or target_vid)
    raw_diff = list(difflib.unified_diff(base_lines, target_lines, fromfile=from_lbl, tofile=to_lbl, lineterm="", n=3))
    added = sum(1 for ln in raw_diff if ln.startswith("+") and not ln.startswith("+++"))
    removed = sum(1 for ln in raw_diff if ln.startswith("-") and not ln.startswith("---"))
    max_lines = 3000
    truncated = len(raw_diff) > max_lines
    shown = raw_diff[:max_lines]
    return {
        "base_vid": base_vid,
        "target_vid": target_vid,
        "base_sha": base_v.get("sha"),
        "target_sha": target_v.get("sha"),
        "added": added,
        "removed": removed,
        "truncated": truncated,
        "unified_diff": "\n".join(shown),
    }


def build_word_revision_kit_zip(project, *, base_vid: str | None = None, target_vid: str | None = None) -> tuple[bytes, str]:
    """打包 Word 返修包 ZIP（当前终稿 .docx / 版本文本对比 diff / 审稿回复信 / README）。"""
    import re

    from app.domain import rebuttal

    with atomic.studio_lock(project.dir, "word"):
        s = _load(project.dir)
        if s.get("saving"):
            raise ProjectError("Word 正在保存，请等待保存完成后再导出返修包", 409)
        versions = list(s.get("versions") or [])
    if not versions:
        raise ProjectError("当前工程尚无已保存 Word 版本，无法生成返修包", 409)

    entries: list[tuple[str, bytes]] = []
    included: list[str] = []
    notes: list[str] = []

    latest = versions[-1]
    latest_path = version_path(project.dir, latest["id"])
    if not os.path.isfile(latest_path):
        raise ProjectError("Word 版本文件缺失", 404)
    with open(latest_path, "rb") as f:
        entries.append(("01-manuscript-current.docx", f.read()))
    included.append(f"01-manuscript-current.docx (version {len(versions)}, id {latest['id']})")

    b_vid, t_vid = base_vid, target_vid
    if len(versions) >= 2:
        if b_vid and not t_vid:
            t_vid = versions[-1]["id"]
        elif t_vid and not b_vid:
            b_vid = versions[-2]["id"]
        elif not b_vid and not t_vid:
            b_vid, t_vid = versions[-2]["id"], versions[-1]["id"]
    if b_vid and t_vid:
        dres = diff_versions(project.dir, b_vid, t_vid)
        diff_body = dres["unified_diff"] or "两个版本段落与表格文本完全一致，无差异。"
        entries.append(("02-version-diff.txt", (diff_body + "\n").encode("utf-8")))
        included.append(f"02-version-diff.txt ({b_vid} -> {t_vid}, +{dres['added']}/-{dres['removed']})")
    else:
        notes.append("02-version-diff.txt：当前仅有单个版本且未指定对比范围")

    project_dict = {"id": project.id, "title": project.title, "dir": project.dir}
    try:
        reb_state = rebuttal.load_state(project.dir)
        items = reb_state.get("items") or []
        if items and rebuttal._has_exportable(items):
            round_no = max(int(reb_state.get("round") or 0), 1)
            for fmt in ("md", "docx"):
                content = rebuttal.export_letter(project_dict, reb_state, fmt)
                arcname = f"03-response-letter.{fmt}"
                entries.append((arcname, content))
                included.append(f"{arcname} (round {round_no})")
        else:
            notes.append("03-response-letter.*：审稿回复信暂无已撰写内容")
    except rebuttal.RebuttalError as exc:
        notes.append(f"03-response-letter.*：{exc}")

    readme_lines = [
        f"Paper Studio Word Revision Kit - {project.title or project.id}",
        f"Generated: {time.strftime('%Y-%m-%d %H:%M:%S')}",
        "",
        "Included files:",
        *[f"  - {line}" for line in included],
    ]
    if notes:
        readme_lines.extend(["", "Skipped / Notes:", *[f"  - {line}" for line in notes]])
    entries.append(("README-revision-kit.txt", ("\n".join(readme_lines) + "\n").encode("utf-8")))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries:
            zf.writestr(name, content)

    base = re.sub(r"[^A-Za-z0-9._-]+", "-", project.title or project.id).strip("-") or project.id
    return buf.getvalue(), quote(f"{base}-word-revision-kit.zip")
