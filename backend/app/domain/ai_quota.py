# -*- coding: utf-8 -*-
"""per-user 每日 AI token 配额（实验室多账号共用机构 key 的护栏；v0.6.7）。

背景：案级日预算（agent/budget.py）只护单案 heavy 场景；论文线的润色/提案/审稿/修复
走 user_ai.resolve_ai_client（用户自建 > 机构接入），多账号共用机构 key 时一个人能把
全组额度烧光。本模块在 resolve_ai_client 这个单一咽喉上加闸与记账：

- 计数文件 `<PROJECTS_DIR>/.studio/ai-quota/<user_key>.json`：{"day","used","updated_at"}，
  业务时区（config.TZ）日历日不匹配即自动归零（跨天首调重置）；add 由 AiClient._record 钩子逐次调用
  （含失败尝试 tokens=0 的行，不重复计），事件循环单线程内读改写，无 await ⇒ 无竞态。
- 上限 `org.ai_user_daily_tokens`（0=不限，缺省关——管理员显式开启才生效）；BYOK
  （source=user）天然不占机构额度，闸与记账都只作用于机构接入。
- check 超限 429 kind=budget（与案级预算同 kind，前端已有语义）；reset 由管理端调用。

auth=off 时 uid 落 "anon" 单桶（同 user_ai 口径）——只用于本地开发，不影响生产语义。
"""

import json
import os
import time
from datetime import datetime

from app import atomic, config
from app.domain.org import load_org
from app.domain.user_ai import user_key
from app.errors import kind_error

QUOTA_DIR = os.path.join(".studio", "ai-quota")


def _day_now(now: float | None = None) -> str:
    # 计数日按业务时区 config.TZ——与 /api/admin/ai-usage 的「今日用量」同一口径（UTC 容器里不能用服务器本地 tz）
    return datetime.fromtimestamp(now if now is not None else time.time(), config.TZ).strftime("%Y-%m-%d")


def quota_path(uid: str | None) -> str:
    return os.path.join(config.PROJECTS_DIR, QUOTA_DIR, f"{user_key(uid)}.json")


def limit() -> int:
    """per-user 每日上限（org.ai_user_daily_tokens）；0=不限。"""
    return max(0, int(getattr(load_org(), "ai_user_daily_tokens", 0) or 0))


def org_limit() -> int:
    """机构级每日总上限（org.ai_daily_tokens）；0=不限。"""
    return max(0, int(getattr(load_org(), "ai_daily_tokens", 0) or 0))


def project_limit(project_dir: str | None) -> int:
    """项目级每日上限（studio.json ai_daily_tokens）；未设置或 0=不限。"""
    if not project_dir:
        return 0
    settings_path = os.path.join(project_dir, "studio.json")
    if not os.path.isfile(settings_path):
        return 0
    try:
        with open(settings_path, encoding="utf-8") as f:
            raw = json.load(f)
        val = raw.get("ai_daily_tokens")
        if isinstance(val, int) and not isinstance(val, bool) and val > 0:
            return val
    except Exception:  # noqa: BLE001
        pass
    return 0


def _sum_today_dir_org_tokens(directory: str, day_str: str) -> int:
    """统计指定目录下今日机构通道（排除 source=user BYOK）的已消耗 token 总量。"""
    from app.ai.client import USAGE_FILE

    path = os.path.join(directory, USAGE_FILE)
    if not os.path.isfile(path):
        return 0
    total = 0
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if not r.get("ok", True) or r.get("source") == "user":
                    continue
                ts = r.get("ts")
                if not isinstance(ts, (int, float)):
                    continue
                if datetime.fromtimestamp(float(ts), config.TZ).strftime("%Y-%m-%d") == day_str:
                    total += max(0, int(r.get("total_tokens") or 0))
    except OSError:
        return 0
    return total


def org_used_today(now: float | None = None) -> int:
    """机构级今日总用量（机构级台账 + 全部项目台账，仅统计机构通道）。"""
    day_str = _day_now(now)
    root = config.PROJECTS_DIR
    total = _sum_today_dir_org_tokens(root, day_str)
    if os.path.isdir(root):
        try:
            for name in os.listdir(root):
                if name.startswith("."):
                    continue
                pdir = os.path.join(root, name)
                if os.path.isdir(pdir) and os.path.isfile(os.path.join(pdir, "studio.json")):
                    total += _sum_today_dir_org_tokens(pdir, day_str)
        except OSError:
            pass
    return total


def project_used_today(project_dir: str | None, now: float | None = None) -> int:
    """项目级今日机构通道用量。"""
    if not project_dir:
        return 0
    return _sum_today_dir_org_tokens(project_dir, _day_now(now))


def _load(uid: str | None, now: float | None = None) -> dict:
    day = _day_now(now)
    p = quota_path(uid)
    if os.path.isfile(p):
        try:
            with open(p, encoding="utf-8") as f:
                row = json.load(f)
            if row.get("day") == day:
                return row
        except Exception:  # noqa: BLE001 — 损坏按新一天从零计
            pass
    return {"day": day, "used": 0, "updated_at": 0}


def used_today(uid: str | None, now: float | None = None) -> int:
    return int(_load(uid, now).get("used") or 0)


def add(uid: str | None, tokens: int, now: float | None = None) -> None:
    """累计今日用量（负数/0 也允许——失败尝试不记；文件损坏自然归零重开）。"""
    t = max(0, int(tokens or 0))
    if t <= 0:
        return
    with atomic.studio_lock(config.PROJECTS_DIR, "ai-quota"):
        row = _load(uid, now)
        row["used"] = int(row.get("used") or 0) + t
        row["updated_at"] = time.time() if now is None else now
        atomic.write_json(quota_path(uid), row)


def check(uid: str | None, now: float | None = None) -> None:
    """机构接入的 AI 调用前闸：超限 429 budget（与案级预算同 kind）。"""
    cap = limit()
    if cap <= 0:
        return
    used = used_today(uid, now)
    if used >= cap:
        raise kind_error(
            "budget",
            f"你的今日 AI 用量已达上限（{used}/{cap} tokens）。自带 API Key（账户 → AI 接入）不受此限，"
            "或明日再试／联系管理员调整。",
            detail={"used": used, "quota": cap},
        )


_INFLIGHT_ESTIMATE = 2000  # 在途请求的预留估值：上游 usage 未知前，按典型调用预留一档


def _inflight_path() -> str:
    return os.path.join(config.PROJECTS_DIR, QUOTA_DIR, "_inflight.json")


def _proj_key(project_dir: str | None) -> str:
    if not project_dir:
        return ""
    return os.path.realpath(project_dir)


def _load_inflight(day: str) -> dict:
    p = _inflight_path()
    if os.path.isfile(p):
        try:
            with open(p, encoding="utf-8") as f:
                row = json.load(f)
            if isinstance(row, dict) and row.get("day") == day:
                return {
                    "day": day,
                    "org": max(0, int(row.get("org") or 0)),
                    "projects": {str(k): max(0, int(v or 0)) for k, v in (row.get("projects") or {}).items()},
                }
        except Exception:  # noqa: BLE001
            pass
    return {"day": day, "org": 0, "projects": {}}


def reserve(uid: str | None, est: int = _INFLIGHT_ESTIMATE, now: float | None = None,
            project_dir: str | None = None) -> int:
    """请求时预留（check+扣减在同一 flock 内，封住「上游调用在途时排队请求继续放行」的超额窗口）。
    同步校验并为 user / org / project 三个维度均记入在途预留，消除并发 TOCTOU。"""
    cap = limit()
    org_cap = org_limit()
    proj_cap = project_limit(project_dir)
    if cap <= 0 and org_cap <= 0 and proj_cap <= 0:
        return 0
    est = max(1, int(est))
    day = _day_now(now)
    pkey = _proj_key(project_dir)
    with atomic.studio_lock(config.PROJECTS_DIR, "ai-quota"):
        inflight = _load_inflight(day)
        rem_caps: list[int] = []
        if org_cap > 0:
            org_used = org_used_today(now) + inflight["org"]
            if org_used >= org_cap:
                raise kind_error(
                    "budget",
                    f"团队今日 AI 总用量已达预算上限（{org_used}/{org_cap} tokens）。"
                    "自带 API Key（账户 → AI 接入）不受此限，或明日再试／联系管理员调整。",
                    detail={"scope": "org", "used": org_used, "quota": org_cap},
                )
            rem_caps.append(max(0, org_cap - org_used))
        if proj_cap > 0 and project_dir:
            proj_used = project_used_today(project_dir, now) + inflight["projects"].get(pkey, 0)
            if proj_used >= proj_cap:
                raise kind_error(
                    "budget",
                    f"本项目今日 AI 用量已达预算上限（{proj_used}/{proj_cap} tokens）。"
                    "自带 API Key（账户 → AI 接入）不受此限，或明日再试／调整项目预算。",
                    detail={"scope": "project", "used": proj_used, "quota": proj_cap},
                )
            rem_caps.append(max(0, proj_cap - proj_used))
        row = None
        used = 0
        if cap > 0:
            row = _load(uid, now)
            used = int(row.get("used") or 0)
            if used >= cap:
                raise kind_error(
                    "budget",
                    f"你的今日 AI 用量已达上限（{used}/{cap} tokens）。自带 API Key（账户 → AI 接入）不受此限，"
                    "或明日再试／联系管理员调整。",
                    detail={"scope": "user", "used": used, "quota": cap},
                )
            rem_caps.append(max(0, cap - used))

        grant = min(est, *rem_caps) if rem_caps else 0
        if grant <= 0:
            return 0
        ts = time.time() if now is None else now
        if cap > 0 and row is not None:
            row["used"] = used + grant
            row["updated_at"] = ts
            atomic.write_json(quota_path(uid), row)
        inflight_dirty = False
        if org_cap > 0:
            inflight["org"] += grant
            inflight_dirty = True
        if proj_cap > 0 and pkey:
            inflight["projects"][pkey] = inflight["projects"].get(pkey, 0) + grant
            inflight_dirty = True
        if inflight_dirty:
            atomic.write_json(_inflight_path(), inflight)
        return grant


def today(now: float | None = None) -> str:
    """当前计数日（预留与结算绑定同日：跨日完成的请求不冲减新一天用量）。"""
    return _day_now(now)


def settle(uid: str | None, actual: int, grant: int, now: float | None = None,
           day: str | None = None, project_dir: str | None = None) -> None:
    """落账结算（净额）：used = used - grant + actual，并同步释放 org/project 在途预留。"""
    actual, grant = int(actual or 0), int(grant or 0)
    if actual <= 0 and grant <= 0:
        return
    cur_day = _day_now(now)
    pkey = _proj_key(project_dir)
    with atomic.studio_lock(config.PROJECTS_DIR, "ai-quota"):
        if day is not None and day != cur_day:
            return
        user_cap = limit()
        if user_cap > 0 or actual > 0:
            row = _load(uid, now)
            user_deduct = grant if user_cap > 0 else 0
            row["used"] = max(0, int(row.get("used") or 0) - user_deduct + actual)
            row["updated_at"] = time.time() if now is None else now
            atomic.write_json(quota_path(uid), row)
        if grant > 0 and os.path.isfile(_inflight_path()):
            inflight = _load_inflight(cur_day)
            inflight["org"] = max(0, inflight["org"] - grant)
            if pkey and pkey in inflight["projects"]:
                rem = max(0, inflight["projects"][pkey] - grant)
                if rem == 0:
                    inflight["projects"].pop(pkey, None)
                else:
                    inflight["projects"][pkey] = rem
            atomic.write_json(_inflight_path(), inflight)


def overview() -> list[dict]:
    """全部用户的今日用量行 [{uid, day, used, updated_at}]（管理端视图；含跨天残留，展示层按 day 过滤）。"""
    root = os.path.join(config.PROJECTS_DIR, QUOTA_DIR)
    rows: list[dict] = []
    if not os.path.isdir(root):
        return rows
    for fn in os.listdir(root):
        if not fn.endswith(".json"):
            continue
        p = os.path.join(root, fn)
        try:
            with open(p, encoding="utf-8") as f:
                row = json.load(f)
            rows.append({
                "uid": fn[:-5],
                "day": row.get("day", ""),
                "used": int(row.get("used") or 0),
                "updated_at": float(row.get("updated_at") or 0),
            })
        except Exception:  # noqa: BLE001 — 单文件损坏跳过，不影响整体视图
            continue
    return rows


def reset(uid: str | None) -> bool:
    p = quota_path(uid)
    if os.path.isfile(p):
        os.remove(p)
        return True
    return False
