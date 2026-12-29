# -*- coding: utf-8 -*-
"""投稿截稿日历汇总、RFC 5545 .ics 导出与临近截稿站内提醒。"""
from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import auth, config
from app.domain import cases
from app.domain import db_sink as sink
from app.errors import ProjectError

router = APIRouter(tags=["deadlines"])

_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_AOE_TZ = timezone(timedelta(hours=-12))
_MILESTONE_FIELDS: tuple[tuple[str, str, str], ...] = (
    ("abstract_deadline", "abstract", "摘要截稿"),
    ("deadline", "submission", "全文截稿"),
    ("rebuttal_deadline", "rebuttal", "Rebuttal 截稿"),
    ("camera_ready_deadline", "camera_ready", "终稿截稿"),
)


def _ics_escape(value: str) -> str:
    clean = _CTRL_RE.sub("", value)
    return (
        clean.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\r", "\\n")
        .replace("\n", "\\n")
    )


def _ics_fold(line: str, limit: int = 75) -> str:
    raw = line.encode("utf-8")
    if len(raw) <= limit:
        return line
    out: list[str] = []
    cur = bytearray()
    first = True
    for ch in line:
        b = ch.encode("utf-8")
        cap = limit if first else limit - 1
        if cur and len(cur) + len(b) > cap:
            out.append(cur.decode("utf-8"))
            cur = bytearray(b)
            first = False
        else:
            cur.extend(b)
    if cur:
        out.append(cur.decode("utf-8"))
    return "\r\n ".join(out)


def _parse_milestone_date(raw: object, ref_today: date, is_finished: bool) -> tuple[str, int | None, str]:
    text = str(raw or "").strip()
    if not text:
        return "", None, "unscheduled"
    try:
        dl_date = date.fromisoformat(text[:10])
    except ValueError:
        return "", None, "unscheduled"
    days_left = (dl_date - ref_today).days
    if is_finished:
        status = "completed"
    elif days_left < 0:
        status = "overdue"
    elif days_left <= 7:
        status = "soon"
    else:
        status = "upcoming"
    return dl_date.isoformat(), days_left, status


async def _collect_deadlines(request: Request, user) -> tuple[list[dict], date]:
    store = request.app.state.store
    pids = await auth.visible_pids(user, store.list_ids())
    states = cases.list_states(str(user.id)) if user is not None else {}
    today = datetime.now(config.TZ).date()
    today_aoe = datetime.now(_AOE_TZ).date()
    items: list[dict] = []
    for pid in pids:
        if user is not None and states.get(pid, "active") != "active":
            continue
        try:
            p = store.get(pid)
        except ProjectError:
            continue
        sub = p.settings.get("submission")
        sub_dict = sub if isinstance(sub, dict) else {}
        venue = str(sub_dict.get("venue") or "").strip()
        stage = str(sub_dict.get("stage") or "drafting")
        notes = str(sub_dict.get("notes") or "").strip()
        url = str(sub_dict.get("url") or "").strip()
        aoe = bool(sub_dict.get("aoe") in (True, "true", "True", "1", 1))
        ref_today = today_aoe if aoe else today
        is_finished = stage in ("accepted", "published")

        valid_deadline, days_left, status = _parse_milestone_date(sub_dict.get("deadline"), ref_today, is_finished)
        milestones: list[dict] = []
        for field, kind, label in _MILESTONE_FIELDS:
            m_date, m_days, m_status = _parse_milestone_date(sub_dict.get(field), ref_today, is_finished)
            if m_date:
                milestones.append({
                    "kind": kind,
                    "label": label,
                    "date": m_date,
                    "days_left": m_days,
                    "status": m_status,
                })
        if not valid_deadline and not milestones and not venue:
            continue
        nearest_days = days_left
        if nearest_days is None and milestones:
            active_ms = [m["days_left"] for m in milestones if m["days_left"] is not None]
            if active_ms:
                nearest_days = min(active_ms)
        items.append({
            "pid": p.id,
            "title": p.title,
            "source_format": p.settings.get("source_format", "markdown"),
            "venue": venue,
            "stage": stage,
            "deadline": valid_deadline,
            "abstract_deadline": str(sub_dict.get("abstract_deadline") or "").strip()[:10],
            "rebuttal_deadline": str(sub_dict.get("rebuttal_deadline") or "").strip()[:10],
            "camera_ready_deadline": str(sub_dict.get("camera_ready_deadline") or "").strip()[:10],
            "aoe": aoe,
            "days_left": days_left,
            "status": status,
            "milestones": milestones,
            "url": url,
            "notes": notes,
            "_sort_days": nearest_days,
        })
    items.sort(key=lambda it: (it["_sort_days"] is None, it["_sort_days"] if it["_sort_days"] is not None else 10**9, it["pid"]))
    for it in items:
        it.pop("_sort_days", None)
    return items, today


@router.get("/api/deadlines", dependencies=[Depends(auth.require_login)])
async def list_deadlines(request: Request, user: auth.CurrentUser):
    items, today = await _collect_deadlines(request, user)
    return {"items": items, "today": today.isoformat()}


@router.get("/api/deadlines/calendar.ics", dependencies=[Depends(auth.require_login)])
async def export_deadlines_ics(request: Request, user: auth.CurrentUser):
    items, _today = await _collect_deadlines(request, user)
    dtstamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Paper Studio//Submission Deadlines//ZH",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
    ]
    for it in items:
        events_list = list(it.get("milestones") or [])
        if not events_list and it.get("deadline"):
            events_list = [{"kind": "submission", "label": "全文截稿", "date": it["deadline"]}]
        for ev in events_list:
            dl_str = ev["date"]
            if not dl_str:
                continue
            dl_date = date.fromisoformat(dl_str)
            dtstart = dl_date.strftime("%Y%m%d")
            dtend = (dl_date + timedelta(days=1)).strftime("%Y%m%d")
            prefix = f"[{it['venue']}] " if it["venue"] else ""
            stage_tag = "" if ev["kind"] == "submission" else f" · {ev['label']}"
            aoe_tag = " (AoE)" if it.get("aoe") else ""
            summary = f"{prefix}{it['title']}{stage_tag}{aoe_tag}"
            desc_parts = [f"项目: {it['title']} ({it['pid']})", f"阶段: {it['stage']}", f"里程碑: {ev['label']}"]
            if it.get("aoe"):
                desc_parts.append("时区: AoE (UTC-12)")
            if it["url"]:
                desc_parts.append(f"投稿链接: {it['url']}")
            if it["notes"]:
                desc_parts.append(it["notes"])
            desc = "\n".join(desc_parts)
            uid_suffix = "" if ev["kind"] == "submission" else f"-{ev['kind']}"
            lines.extend([
                "BEGIN:VEVENT",
                f"UID:deadline-{_ics_escape(it['pid'])}{uid_suffix}@paper-studio.local",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART;VALUE=DATE:{dtstart}",
                f"DTEND;VALUE=DATE:{dtend}",
                f"SUMMARY:{_ics_escape(summary)}",
                f"DESCRIPTION:{_ics_escape(desc)}",
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                f"DESCRIPTION:距{ev['label']}还有 7 天",
                "TRIGGER:-P7D",
                "END:VALARM",
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                f"DESCRIPTION:{ev['label']}将于明日截止",
                "TRIGGER:-P1D",
                "END:VALARM",
                "END:VEVENT",
            ])
    lines.append("END:VCALENDAR")
    payload = "\r\n".join(_ics_fold(ln) for ln in lines) + "\r\n"
    return Response(
        payload,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="paper-deadlines.ics"'},
    )


@router.post("/api/deadlines/remind-check", dependencies=[Depends(auth.require_login)])
async def remind_deadlines(request: Request, user: auth.CurrentUser):
    items, _today = await _collect_deadlines(request, user)
    due_soon: list[dict] = []
    for it in items:
        if it["stage"] in ("accepted", "published"):
            continue
        ms_list = it.get("milestones") or []
        if ms_list:
            matched_ms = [m for m in ms_list if m["days_left"] is not None and -7 <= m["days_left"] <= 7]
            if matched_ms:
                nearest = min(matched_ms, key=lambda m: m["days_left"])
                due_soon.append({
                    **it,
                    "milestone_kind": nearest["kind"],
                    "milestone_label": nearest["label"],
                    "deadline": nearest["date"],
                    "days_left": nearest["days_left"],
                })
        elif it["days_left"] is not None and -7 <= it["days_left"] <= 7:
            due_soon.append(it)
    notified = 0
    if config.AUTH_ON and user is not None and due_soon:
        from app.auth.models import Notification

        local_today = datetime.now(config.TZ).date()
        today_start = datetime.combine(local_today, datetime.min.time(), tzinfo=config.TZ).astimezone(UTC)
        with Session(sink.engine()) as sess:
            existing = set(
                sess.scalars(
                    select(Notification.project_id).where(
                        Notification.user_id == user.id,
                        Notification.kind == "deadline",
                        Notification.created_at >= today_start,
                    )
                ).all()
            )
        rows = []
        now_dt = datetime.now(UTC)
        for it in due_soon:
            if it["pid"] in existing:
                continue
            dl = it["deadline"]
            days = it["days_left"]
            label = f"已逾期 {abs(days)} 天" if days < 0 else ("今日截稿" if days == 0 else f"还有 {days} 天截稿")
            venue_tag = f"（{it['venue']}）" if it["venue"] else ""
            rows.append({
                "id": sink.new_id(),
                "user_id": user.id,
                "kind": "deadline",
                "title": f"截稿提醒：《{it['title']}》{label}"[:200],
                "body": f"目标刊会{venue_tag}，截稿日期 {dl}",
                "href": f"#/p/{it['pid']}"[:300],
                "project_id": it["pid"],
                "actor_user_id": None,
                "read_at": None,
                "created_at": now_dt,
            })
        if rows:
            notified = sink.write(Notification, rows)
    return {"checked": len(items), "due_soon": due_soon, "notified": notified}
