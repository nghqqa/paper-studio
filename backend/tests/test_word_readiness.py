# -*- coding: utf-8 -*-
"""Word 服务就绪探测状态机（2026-12 偶发「未就绪」修复）。

用可控假时钟 + 可控探测覆盖：首次探测、成功后的单次短暂超时（不得下线）、持续中断（有界时间内如实报告）、
恢复、并发 single-flight 与等待上限。断言的是用户可见结论（service_ready / health_snapshot），
不依赖真实网络与真实时间。仓库不依赖 pytest-asyncio：协程用例统一由 run() 用标准库 asyncio.run 驱动。
"""

import asyncio
import logging
import logging.config
from collections.abc import Awaitable

import httpx
import pytest

from app import config
from app.domain import word_documents as w

READY_SECRET = "real-random-jwt-secret-for-readiness-tests-0123456789"


def run(coro: Awaitable):
    return asyncio.run(coro)


class Clock:
    """假单调时钟 + 可控探测结果脚本。"""

    def __init__(self) -> None:
        self.now = 1000.0
        self.calls: list[float] = []
        self.script: list[tuple[bool, int, str]] = []
        self.gate: asyncio.Event | None = None

    def advance(self, seconds: float) -> None:
        self.now += seconds

    def queue(self, *results: tuple[bool, int, str]) -> None:
        self.script.extend(results)

    def hold(self) -> asyncio.Event:
        self.gate = asyncio.Event()
        return self.gate

    async def probe(self) -> tuple[bool, int, str]:
        self.calls.append(self.now)
        if self.gate is not None:
            await self.gate.wait()
        if self.script:
            return self.script.pop(0)
        return True, 12, ""


@pytest.fixture()
def clock(monkeypatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(w, "_monotonic", lambda: c.now)  # 只替换状态机的时钟间接层，不碰全局 time 模块（asyncio 定时器依赖它）
    monkeypatch.setattr(config, "WORD_EDITOR_ON", True)
    monkeypatch.setattr(config, "ONLYOFFICE_JWT_SECRET", READY_SECRET)
    monkeypatch.setattr(config, "ONLYOFFICE_URL", "http://127.0.0.1:9980")
    monkeypatch.setattr(config, "ONLYOFFICE_INTERNAL_URL", "http://onlyoffice")
    monkeypatch.setattr(config, "ONLYOFFICE_PUBLIC_URL", "http://app:8000")
    monkeypatch.setattr(w, "_probe_once", c.probe)
    w.reset_health_cache()
    return c


async def ready() -> bool:
    return await w.service_ready()


# ---------------------------------------------------------------- 首次探测 ----


def test_first_probe_success_then_cached_within_ok_ttl(clock):
    assert run(ready()) is True
    assert len(clock.calls) == 1
    for _ in range(5):  # 成功缓存窗口内不再探测
        clock.advance(1.0)
        assert run(ready()) is True
    assert len(clock.calls) == 1
    snap = w.health_snapshot()
    assert snap["status"] == "ok" and snap["error"] is None and snap["checked_ms"] == 12 and snap["grace"] is False


def test_health_snapshot_unknown_before_first_probe(clock):
    assert w.health_snapshot() == {"status": "unknown"}
    assert run(ready()) is True


def test_first_start_not_ready_reports_false_promptly_and_keeps_retrying(clock):
    """首次启动尚未就绪：没有历史成功可沿用，必须立刻如实报告未就绪（不假装可用）。"""
    clock.queue((False, 1500, "timeout"), (False, 1500, "timeout"), (True, 8, ""))
    assert run(ready()) is False
    snap = w.health_snapshot()
    assert snap["status"] == "down" and snap["error"] == "timeout" and snap["consecutive_failures"] == 1
    clock.advance(1.0)  # 失败重探间隔内沿用失败结论，不重复探测
    assert run(ready()) is False
    assert len(clock.calls) == 1
    clock.advance(3.0)  # 间隔过后重探：仍未就绪则失败计数累加
    assert run(ready()) is False
    assert w.health_snapshot()["consecutive_failures"] == 2
    clock.advance(3.0)  # 服务恢复 -> 立刻恢复可用
    assert run(ready()) is True
    snap = w.health_snapshot()
    assert snap["status"] == "ok" and snap["consecutive_failures"] == 0


# ------------------------------------------------------ 成功后的短暂超时 ----


def test_transient_timeout_after_success_does_not_take_word_offline(clock):
    """刚成功探测过：单次 1.5s 超时不得让 /api/meta 立刻返回 word_editor_ready=false。"""
    assert run(ready()) is True
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)  # 越过成功缓存窗口，触发重探
    clock.queue((False, 1500, "timeout"))
    assert run(ready()) is True  # 宽限期内沿用历史成功
    snap = w.health_snapshot()
    assert snap["status"] == "ok" and snap["grace"] is True
    assert snap["error"] == "timeout" and snap["consecutive_failures"] == 1  # 诊断字段如实记录这次失败


def test_transient_failures_do_not_hammer_document_server(clock):
    """宽限期内按失败间隔重探（而非每个请求都探测）。"""
    assert run(ready()) is True
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)
    for _ in range(20):
        clock.queue((False, 1500, "timeout"))
        assert run(ready()) is True
        clock.advance(0.1)  # 远小于失败重探间隔
    assert len(clock.calls) == 2  # 20 次请求只触发 1 次重探，其余命中「失败重探间隔」


# ------------------------------------------------------------ 持续中断 ----


def test_sustained_outage_is_reported_within_grace_bound(clock):
    """服务持续故障：宽限上限内必须如实下线，不能无限期假装可用。"""
    assert run(ready()) is True
    ok_at = clock.now  # 上次成功时刻；宽限从此刻起算
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)
    reported_down_at = None
    down_calls = 0
    # 持续故障足够久（宽限上限 + 两个重探间隔），每次重探都失败
    while clock.now - ok_at < w._HEALTH_GRACE_S + 2 * w._HEALTH_FAIL_TTL_S:
        clock.queue((False, 1500, "connect"))
        if not run(ready()):
            if reported_down_at is None:
                reported_down_at = clock.now - ok_at
            down_calls += 1
        clock.advance(w._HEALTH_FAIL_TTL_S)
    assert reported_down_at is not None, "持续故障必须最终报告未就绪"
    # 宽限从上次成功起算：成功后未满 GRACE_S 不得下线；超过 GRACE_S 后至多一个重探间隔内必须下线
    assert reported_down_at >= w._HEALTH_GRACE_S - 1e-6, reported_down_at
    assert reported_down_at <= w._HEALTH_GRACE_S + w._HEALTH_FAIL_TTL_S + 1e-6, reported_down_at
    snap = w.health_snapshot()
    assert snap["status"] == "down" and snap["error"] == "connect" and snap["grace"] is False
    assert snap["consecutive_failures"] >= 2


def test_recovery_after_sustained_outage_is_immediate(clock):
    assert run(ready()) is True
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)
    for _ in range(12):  # 持续失败 ~36s，必然超过宽限
        clock.queue((False, 1500, "timeout"))
        run(ready())
        clock.advance(w._HEALTH_FAIL_TTL_S)
    assert w.health_snapshot()["status"] == "down"  # 已如实下线
    clock.queue((True, 9, ""))  # 服务恢复：下一次探测成功即恢复
    assert run(ready()) is True
    snap = w.health_snapshot()
    assert snap["status"] == "ok" and snap["consecutive_failures"] == 0 and snap["grace"] is False


# ------------------------------------------------------ 并发与等待上限 ----


async def state() -> tuple[bool, dict]:
    return await w.service_state()


async def _drain():
    """让被放行的探测任务跑完并完成记账。"""
    for _ in range(200):
        await asyncio.sleep(0)
        if w.health_snapshot().get("status") == "ok":
            return


def test_concurrent_requests_share_one_probe_and_every_request_wait_is_bounded(clock, monkeypatch):
    """并发打开多个页面：只发一次探测（single-flight）；首个请求与后续等待者都在 WAIT_S 内返回。
    探测迟迟不返回时，没有任何请求被它拖住；探测稍后完成时仍然记账，下一次请求直接拿到结论。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.02)

    async def scenario():
        import time as _t

        hold = clock.hold()
        t0 = _t.perf_counter()
        results = await asyncio.gather(*(ready() for _ in range(10)))  # 此刻探测仍被挂起
        elapsed = _t.perf_counter() - t0
        calls_while_held = len(clock.calls)
        hold.set()  # 放行探测
        await _drain()
        return results, elapsed, calls_while_held, await state()

    results, elapsed, calls_while_held, (after_ok, after_snap) = run(scenario())
    assert results == [False] * 10  # 尚无结论：一律按未就绪返回，而不是挂起等探测
    assert elapsed < 1.0
    assert calls_while_held == 1  # 10 个并发请求只发出 1 次探测
    assert after_ok is True and after_snap["status"] == "ok"  # 迟到的探测结果仍然记账
    assert len(clock.calls) == 1


def test_first_request_wait_is_bounded_by_wait_limit(clock, monkeypatch):
    """首个请求同样受 WAIT_S 约束（探测自带 1.5s 超时，正常先于 WAIT_S 返回；这里是卡住的极端情况）。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.02)

    async def scenario():
        import time as _t

        hold = clock.hold()
        t0 = _t.perf_counter()
        ok, snap = await state()
        elapsed = _t.perf_counter() - t0
        hold.set()
        await _drain()
        return ok, snap, elapsed

    ok, snap, elapsed = run(scenario())
    assert ok is False and snap == {"status": "unknown"}  # 无结论、无失败证据：如实报告未知
    assert elapsed < 1.0
    assert w.health_snapshot()["status"] == "ok"  # 探测完成后状态已记账


def test_concurrent_waiters_reuse_cached_conclusion_when_probe_is_slow(clock, monkeypatch):
    """已有较新的成功（仍在宽限内）时，等待在途探测超时的请求沿用该结论，不会因别的请求探测慢而被下线。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.02)
    assert run(ready()) is True
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)

    async def scenario():
        hold = clock.hold()
        task = asyncio.create_task(ready())  # 触发重探并挂起
        await asyncio.sleep(0.005)
        ok, snap = await state()
        hold.set()
        return await task, ok, snap

    first, second_ok, second_snap = run(scenario())
    assert first is True and second_ok is True
    assert second_snap["status"] == "ok"
    snap = w.health_snapshot()
    assert snap["status"] == "ok" and snap["error"] is None  # 探测实际成功，未留下失败记录


# ------------------------------------------------------ 宽限的起算与到期 ----


def test_grace_boundary_is_measured_from_last_real_success(clock):
    """宽限自最近一次真实成功起算：到期前仍可用，到期后立即不可用（以探测完成时刻判断）。"""
    assert run(ready()) is True  # t=0 真实成功
    clock.advance(28.9)
    clock.queue((False, 1500, "timeout"))
    ok, snap = run(state())  # t=28.9 失败：距成功 28.9s < 30s -> 宽限沿用
    assert ok is True and snap["status"] == "ok" and snap["grace"] is True
    clock.advance(3.2)
    clock.queue((False, 1500, "timeout"))
    ok, snap = run(state())  # t=32.1 失败：距成功 32.1s >= 30s -> 宽限到期，如实下线
    assert ok is False and snap["status"] == "down" and snap["grace"] is False
    assert snap["consecutive_failures"] == 2 and snap["error"] == "timeout"


def test_grace_is_not_extended_by_cache_hits(clock):
    """宽限沿用的结论还在复核间隔内、但宽限已到期时：不得再返回可用，必须重新探测。"""
    assert run(ready()) is True  # t=0
    clock.advance(11)
    clock.queue((False, 1500, "timeout"))
    assert run(ready()) is True  # t=11：进入宽限
    clock.advance(17.9)
    clock.queue((False, 1500, "timeout"))
    ok, _ = run(state())  # t=28.9：复核，仍在宽限内
    assert ok is True
    clock.advance(1.3)  # t=30.2：沿用结论才 1.3s（复核间隔 3s 未到），但距成功已 30.2s
    calls_before = len(clock.calls)
    clock.queue((False, 1500, "timeout"))
    ok, snap = run(state())
    assert ok is False and snap["status"] == "down"
    assert len(clock.calls) == calls_before + 1  # 没有命中缓存，而是真的重探了


def test_wait_timeout_does_not_extend_grace(clock, monkeypatch):
    """等待在途探测超时后的兜底同样受宽限约束：宽限到期后不得再把历史成功当作可用。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.02)
    assert run(ready()) is True
    clock.advance(29)
    clock.queue((False, 1500, "timeout"))
    assert run(ready()) is True  # t=29：宽限沿用
    clock.advance(3)  # t=32：复核间隔已到，且宽限已到期

    async def scenario():
        hold = clock.hold()
        task = asyncio.create_task(state())  # 触发重探并挂起
        await asyncio.sleep(0.005)
        ok, snap = await state()  # 等待超时 -> 兜底
        hold.set()
        await _drain()
        return await task, ok, snap

    probe_result, ok, snap = run(scenario())
    assert ok is False and snap["status"] == "down"  # 不是 ok：宽限已到期
    # 首个请求同样受 WAIT_S 约束：探测挂起时按时返回同一个「未就绪」结论，而不是无限等
    assert probe_result == (False, {"status": "down", "checked_ms": 1500, "error": "timeout",
                                    "consecutive_failures": 1, "age_s": 3.0, "grace": False})
    recovered_ok, recovered_snap = run(state())  # 挂起的探测最终成功 -> 恢复可用，宽限重新起算
    assert recovered_ok is True and recovered_snap["status"] == "ok"


def test_slow_probe_with_expired_success_does_not_reuse_it(clock, monkeypatch):
    """上次成功早已过期（> 宽限）、新探测又慢：等待超时后的兜底不得沿用那次旧成功。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.02)
    assert run(ready()) is True
    clock.advance(65)  # 距最近一次成功 65s

    async def scenario():
        hold = clock.hold()
        task = asyncio.create_task(state())
        await asyncio.sleep(0.005)
        second = await state()
        hold.set()
        first = await task
        return first, second

    (first_ok, first_snap), (second_ok, second_snap) = run(scenario())
    for ok, snap in ((first_ok, first_snap), (second_ok, second_snap)):
        assert ok is False  # 绝不沿用过期成功
        assert snap == {"status": "unknown"}  # 没有失败证据：如实报告未知，而不是 down
    ok, snap = run(state())  # 探测完成（成功）后恢复为可用
    assert ok is True and snap["status"] == "ok"


# ------------------------------------------------------ 取消与卡死恢复 ----


def test_first_request_cancel_does_not_strand_other_waiters(clock, monkeypatch):
    """发起探测的请求被取消（客户端断开）：探测任务独立完成，其他等待者仍拿到真实结论，之后的探测照常。"""
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 5.0)  # 等待者不会被超时兜底，必须靠探测完成

    async def scenario():
        hold = clock.hold()
        owner = asyncio.create_task(ready())
        waiters = [asyncio.create_task(ready()) for _ in range(3)]
        await asyncio.sleep(0.005)
        assert len(clock.calls) == 1
        owner.cancel()
        owner_result = await asyncio.gather(owner, return_exceptions=True)
        assert isinstance(owner_result[0], asyncio.CancelledError)
        await asyncio.sleep(0.005)
        assert all(not t.done() for t in waiters)  # 等待者没有因为 owner 被取消而结束或报错
        hold.set()
        return await asyncio.gather(*waiters)

    results = run(scenario())
    assert results == [True, True, True]
    assert len(clock.calls) == 1
    assert w._HEALTH_CACHE[w._health_key()].inflight is None  # 在途标记已解除，不会卡住下一次探测
    clock.advance(w._HEALTH_OK_TTL_S + 1)
    clock.queue((False, 1500, "timeout"))
    assert run(ready()) is True  # 下一次探测照常执行（此处为宽限沿用）


def test_stalled_probe_is_replaced_and_recovers(clock, monkeypatch):
    """探测卡死超过在途上限：解除并替换，之后的探测仍能恢复——不会让每个请求永远白等。"""
    import time as _time

    # 复用 clock 夹具的 ONLYOFFICE 配置，但把时钟换成真实时钟（在途时长需要真实流逝）
    monkeypatch.setattr(w, "_monotonic", _time.monotonic)
    monkeypatch.setattr(w, "_HEALTH_WAIT_S", 0.05)
    monkeypatch.setattr(w, "_HEALTH_INFLIGHT_MAX_S", 0.12)
    w.reset_health_cache()
    calls: list[int] = []
    cancelled: list[int] = []

    async def hung():
        calls.append(1)
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.append(1)
            raise
        return True, 1, ""

    async def fast():
        calls.append(1)
        return True, 3, ""

    monkeypatch.setattr(w, "_probe_once", hung)

    async def scenario():
        first = await state()  # 发起探测，WAIT_S 后超时返回
        await asyncio.sleep(0.16)  # 在途已超过 0.12s
        second = await state()  # 判定卡死 -> 取消并替换；替换的探测同样卡住 -> 再次超时返回
        stalled_calls = len(calls)
        monkeypatch.setattr(w, "_probe_once", fast)
        await asyncio.sleep(0.16)
        third = await state()  # 再次判定卡死 -> 替换；新探测立即成功
        await asyncio.sleep(0.01)  # 让被取消的任务收尾
        return first, second, third, stalled_calls

    first, second, third, stalled_calls = run(scenario())
    assert first[0] is False and second[0] is False  # 卡死期间按未就绪返回，但不阻塞
    assert stalled_calls == 2  # 第二次请求确实替换了卡死的探测
    assert third[0] is True and third[1]["status"] == "ok"
    assert len(calls) == 3 and len(cancelled) == 2
    assert w._HEALTH_CACHE[w._health_key()].inflight is None
    w.reset_health_cache()


# ------------------------------------------------------ 配置与分类 ----


def test_unconfigured_or_disabled_short_circuits_without_probe(clock):
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(config, "ONLYOFFICE_JWT_SECRET", "change-me-to-another-random-jwt-secret")
        assert w.ready() is False
        assert run(ready()) is False
        assert w.health_snapshot()["status"] == "unconfigured"
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(config, "WORD_EDITOR_ON", False)
        assert run(ready()) is False
        assert w.health_snapshot()["status"] == "disabled"
    assert clock.calls == []  # 配置不合格时不发探测


def test_failure_classification_is_stable_and_redacted():
    assert w.classify_probe_failure(None, 200, True) == ""
    assert w.classify_probe_failure(None, 503, False) == "http_503"
    assert w.classify_probe_failure(None, 200, False) == "bad_body"
    assert w.classify_probe_failure(TimeoutError(), None, False) == "timeout"
    assert w.classify_probe_failure(httpx.ConnectError("secret detail"), None, False) == "connect"
    assert w.classify_probe_failure(httpx.ReadError("x"), None, False) == "readerror"
    assert w.classify_probe_failure(RuntimeError("boom"), None, False) == "error"


class _FakeClient:
    def __init__(self, *_a, **_k) -> None:
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc) -> None:
        return None


def _patch_probe_env(monkeypatch) -> None:
    w.reset_health_cache()
    monkeypatch.setattr(config, "WORD_EDITOR_ON", True)
    monkeypatch.setattr(config, "ONLYOFFICE_JWT_SECRET", READY_SECRET)
    monkeypatch.setattr(config, "ONLYOFFICE_INTERNAL_URL", "http://onlyoffice")


def test_real_probe_classifies_http_error_without_network(monkeypatch):
    """真实 _probe_once 对非 200 响应的分类（替换 AsyncClient，不发网络）。"""

    class Client(_FakeClient):
        async def get(self, _url):
            return type("Resp", (), {"status_code": 503, "text": "true"})()

    _patch_probe_env(monkeypatch)
    monkeypatch.setattr(w.httpx, "AsyncClient", Client)
    ok, ms, err = run(w._probe_once())
    assert ok is False and err == "http_503" and ms >= 0


def test_real_probe_classifies_timeout_without_network(monkeypatch):
    class Client(_FakeClient):
        async def get(self, _url):
            raise httpx.ReadTimeout("timed out")

    _patch_probe_env(monkeypatch)
    monkeypatch.setattr(w.httpx, "AsyncClient", Client)
    ok, _ms, err = run(w._probe_once())
    assert ok is False and err == "timeout"


def test_real_probe_classifies_connect_error_without_network(monkeypatch):
    class Client(_FakeClient):
        async def get(self, _url):
            raise httpx.ConnectError("refused")

    _patch_probe_env(monkeypatch)
    monkeypatch.setattr(w.httpx, "AsyncClient", Client)
    ok, _ms, err = run(w._probe_once())
    assert ok is False and err == "connect"


def test_health_cache_key_never_contains_secret(monkeypatch):
    monkeypatch.setattr(config, "WORD_EDITOR_ON", True)
    monkeypatch.setattr(config, "ONLYOFFICE_JWT_SECRET", READY_SECRET)
    monkeypatch.setattr(config, "ONLYOFFICE_INTERNAL_URL", "http://onlyoffice")
    key = w._health_key()
    assert READY_SECRET not in repr(key)
    assert len(key[1]) == 12


def test_diagnostic_log_contains_only_allowed_fields(clock, caplog):
    caplog.set_level(logging.INFO, logger="paper_studio.word")
    assert run(ready()) is True
    clock.advance(w._HEALTH_OK_TTL_S + 1.0)
    clock.queue((False, 1500, "timeout"))
    assert run(ready()) is True
    joined = "\n".join(caplog.messages)
    assert READY_SECRET not in joined
    assert "http://" not in joined  # 不记录内部地址
    assert "timeout" in joined and "word_health" in joined


def test_diagnostic_log_is_emitted_under_uvicorn_default_logging(clock):
    """回归（真实容器验收发现）：uvicorn 的默认日志配置不设置根 logger 级别（仍为 WARNING），
    此前用 log.info 记录状态转移 -> 线上「日志一条都没有」。不借助 caplog，按 uvicorn 默认配置装配
    一个流处理器，断言状态转移日志确实被输出，且覆盖各转移类型且不含敏感字段。"""
    import copy
    import io

    import uvicorn.config

    saved_handlers = logging.getLogger("paper_studio.word").handlers[:]
    saved_propagate = logging.getLogger("paper_studio.word").propagate
    root = logging.getLogger()
    saved_root_handlers = root.handlers[:]
    saved_root_level = root.level
    stream = io.StringIO()
    try:
        cfg = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
        logging.config.dictConfig(cfg)
        # 与容器一致：不为应用 logger 做任何额外配置，只在 root 上挂一个收集用的流处理器
        for h in root.handlers[:]:
            root.removeHandler(h)
        root.addHandler(logging.StreamHandler(stream))
        assert logging.getLogger("paper_studio.word").getEffectiveLevel() >= logging.WARNING

        assert run(ready()) is True  # first_ok
        clock.advance(w._HEALTH_OK_TTL_S + 1.0)
        clock.queue((False, 1500, "timeout"))
        assert run(ready()) is True  # grace
        clock.advance(w._HEALTH_FAIL_TTL_S)
        for _ in range(10):  # 持续失败直到宽限到期 -> expired
            clock.queue((False, 1500, "timeout"))
            run(ready())
            clock.advance(w._HEALTH_FAIL_TTL_S)
        assert w.health_snapshot()["status"] == "down"
        clock.advance(w._HEALTH_FAIL_TTL_S)
        clock.queue((True, 7, ""))
        assert run(ready()) is True  # recovered
    finally:
        for h in root.handlers[:]:
            root.removeHandler(h)
        for h in saved_root_handlers:
            root.addHandler(h)
        root.setLevel(saved_root_level)
        lg = logging.getLogger("paper_studio.word")
        lg.handlers[:] = saved_handlers
        lg.propagate = saved_propagate

    out = stream.getvalue()
    for outcome in ("first_ok", "grace", "expired", "recovered"):
        assert f"outcome={outcome}" in out, (outcome, out)
    # 持续故障期间每 FAIL_TTL_S 重探一次，但「下线」这个结论只翻转一次 -> expired 只能出现 1 行（不刷屏）
    assert out.count("outcome=expired") == 1, out
    assert out.count("outcome=grace") == 1, out
    assert out.count("outcome=recovered") == 1, out
    assert "error=timeout" in out and "ms=1500" in out
    assert READY_SECRET not in out and "http://" not in out


def test_diagnostic_log_covers_confirmed_transition(clock):
    """宽限期内复核探测成功 -> confirmed（从宽限回到确信可用）。"""
    import io

    root = logging.getLogger()
    saved = root.handlers[:]
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    try:
        root.handlers[:] = [handler]
        assert run(ready()) is True
        clock.advance(w._HEALTH_OK_TTL_S + 1.0)
        clock.queue((False, 1500, "timeout"))
        assert run(ready()) is True
        clock.advance(w._HEALTH_FAIL_TTL_S)
        clock.queue((True, 6, ""))
        assert run(ready()) is True
    finally:
        root.handlers[:] = saved
    assert "outcome=confirmed" in stream.getvalue()


def test_first_start_sustained_failure_logs_once(clock):
    """首次启动 DS 未就绪、持续失败：首次失败打一行 first_fail，之后的重探不再重复打印。"""
    import io

    root = logging.getLogger()
    saved = root.handlers[:]
    stream = io.StringIO()
    try:
        root.handlers[:] = [logging.StreamHandler(stream)]
        for _ in range(8):
            clock.queue((False, 1500, "timeout"))
            assert run(ready()) is False
            clock.advance(w._HEALTH_FAIL_TTL_S)
    finally:
        root.handlers[:] = saved
    assert stream.getvalue().count("outcome=first_fail") == 1, stream.getvalue()
    assert "error=timeout" in stream.getvalue()


def test_production_wait_limit_bounds_first_request_with_real_constants(clock, monkeypatch):
    """用生产常量实测（不缩放 WAIT_S）：探测卡住时，首个请求在 2s 左右返回，不会无限等待。
    其余并发用例都把 WAIT_S 打桩成小值，没有任何用例约束生产常量——这里钉住契约。"""
    import time as _time

    assert w._HEALTH_WAIT_S == 2.0 and w._HEALTH_GRACE_S == 30.0
    assert w._HEALTH_OK_TTL_S == 10.0 and w._HEALTH_FAIL_TTL_S == 3.0
    assert w._PROBE_TIMEOUT_S < w._HEALTH_WAIT_S <= w._HEALTH_INFLIGHT_MAX_S  # 探测自带超时先于等待上限
    monkeypatch.setattr(w, "_monotonic", _time.monotonic)  # 真实时钟

    async def hung():
        await asyncio.sleep(3600)

    monkeypatch.setattr(w, "_probe_once", hung)
    t0 = _time.perf_counter()
    ok, snap = run(state())
    elapsed = _time.perf_counter() - t0
    assert ok is False and snap == {"status": "unknown"}
    assert 1.8 <= elapsed < 4.0, elapsed
