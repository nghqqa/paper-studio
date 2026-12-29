# -*- coding: utf-8 -*-
"""审稿回复信（P1-1 rebuttal）：<project>/.studio/rebuttal/state.json。

学术论文大修 / 小修（Major/Minor Revision）的逐条 checklist：
parse_review_comments 确定性拆条（多审稿人分组 + 启发式 category，不需 AI）→
逐条跟踪 status / location / response / edits_summary →
generate_draft 以 AI 起草「建议回复」写入 ai_draft（绝不覆盖用户 response，绝不改稿件文件）→
export_letter 按 docx / md / tex 导出 Response Letter。

全部读写走 atomic.studio_lock(project_dir, "rebuttal")；AI 调用在锁外进行（等待上游不持
项目写锁），回写前复核条目仍存在（防并发 replace 删条后写坏状态）。
拆条只认文字层 PDF（pypdf，无 OCR——扫描件如实报 NoTextLayer，不做假识别）。
"""

import difflib
import io
import json
import os
import re
from datetime import UTC, datetime
from typing import TypedDict

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app import atomic
from app.ai import client as ai_client
from app.domain.rebuttal_export import (  # noqa: F401 - 对外重导出
    _CATEGORY_ZH,
    FORMATS,
    _anchor_desc,
    _group_by_reviewer,
    _has_exportable,
    _location_desc,
    _tex_escape,
    export_letter,
)

FILE = os.path.join(".studio", "rebuttal", "state.json")
ROUNDS_DIR = os.path.join(".studio", "rebuttal", "rounds")

CATEGORIES = ("major", "minor", "editorial", "general")
STATUSES = ("todo", "drafted", "addressed")
_MODES = ("replace", "append")
MAX_ITEMS = 500
MIN_TEXT_CHARS = 50
LOCATION_KEYS = ("file", "line", "section", "label")
# B3 锚点白名单：平台批注 id（reviews/comments.json，uuid12）/ Word 版本 vid / git 快照 sha
_COMMENT_ID_RE = re.compile(r"^[0-9a-f]{12}$")
_VID_RE = re.compile(r"^v\d{6}-[0-9a-f]{12}$")
_SNAP_SHA_RE = re.compile(r"^[0-9a-f]{12,64}$")
_SNAP_TYPES = ("word-version", "latex-history")
_CLIP = {
    "reviewer": 80,
    "text": 20000,
    "response": 20000,
    "edits_summary": 4000,
    "file": 500,
    "section": 200,
    "label": 200,
    "context": 6000,
}
_DRAFT_SCHEMA = {"required": ["response", "edits_summary"]}


class RebuttalError(Exception):
    """rebuttal 业务错误（HTTP 语义 status + errors.ErrorKind kind）。"""

    def __init__(self, message, status=422, kind="validation"):
        super().__init__(message)
        self.status = status
        self.kind = kind


class NoTextLayer(Exception):
    """PDF 无文字层（扫描件）或有效字数太少——如实报错，不做假 OCR。"""


class RebuttalItem(TypedDict):
    id: str
    reviewer: str
    category: str
    text: str
    status: str
    location: dict | None
    response: str
    edits_summary: str
    ai_draft: dict | None
    updated_at: str | None
    round: int
    # B3 工程锚点（可选）：平台批注线程 id + 已保存版本快照
    comment_ids: list[str]
    snapshot: dict | None


# ---------------- 确定性拆条（不需 AI）----------------

_MD_PREFIX = re.compile(r"^\s*#{1,6}\s*")
_CN_DIGITS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}

# 审稿人分组标题（对去装饰后的行匹配）：Reviewer #1 / Reviewer 1 / Reviewer A / R1: /
# 审稿人1 / 审稿人一 / AE / Editor（容忍「Reviewer 1 – Dr. Smith」式尾注，尾注进正文）
_REVIEWER_RES: tuple[tuple[re.Pattern, str], ...] = (
    (re.compile(r"^reviewer\s*[#＃]?\s*(\d{1,2}|[A-Za-z])(?![A-Za-z0-9])", re.IGNORECASE), "en"),
    (re.compile(r"^r(\d{1,2})\s*[:：]", re.IGNORECASE), "r"),
    (re.compile(r"^审稿人\s*(\d{1,2}|[一二三四五六七八九十]{1,3})"), "cn"),
    (re.compile(r"^(AE|Editor)(?:\s*[:：]\s*(.*))?$", re.IGNORECASE), "ed"),
)

# 条目标题四档，按优先级每节取一档（与 oa/parse 同思路，避免正文列举误切）：
# A 显式关键词：Major Comment 1 / Minor Comment 2 / Comment 3 / Point 1 / Q1: / Question 2
# B 行首编号「1. 」（只认从 1 起递增的一串）；C「(1)/（1）」；D「一、/（一）」
_TIER_KEYWORD: tuple[re.Pattern, ...] = (
    re.compile(
        r"^(major|minor)\s+(?:comments?|points?|questions?|concerns?|remarks?)\s*[#＃]?(\d{1,2})\b",
        re.IGNORECASE,
    ),
    re.compile(r"^(?:comments?|points?|questions?|concerns?|remarks?)\s*[#＃]?(\d{1,2})\b", re.IGNORECASE),
    re.compile(r"^q(?:uestion)?\s*[#＃]?(\d{1,2})\b", re.IGNORECASE),
)
_TIER_NUM = re.compile(r"^(\d{1,2})\s*[.、．]\s+\S")
_TIER_PAREN = re.compile(r"^[（(](\d{1,2})[)）]\s*\S")
_TIER_CN = re.compile(r"^[（(]?([一二三四五六七八九十]{1,3})[）)、.．]\s*\S")

_EDITORIAL_KEYS = (
    "typo",
    "typographical",
    "spelling",
    "grammar",
    "formatting",
    "editorial",
    "proofread",
    "错别字",
    "笔误",
    "标点",
    "排版",
    "文字错误",
    "语病",
    "错字",
)


def _clean(line: str) -> str:
    """去掉行首 markdown 标题井号与加粗星号，供标题匹配。"""
    return _MD_PREFIX.sub("", line.replace("**", "")).strip()


def _cn_to_int(s: str) -> int:
    if s.isdigit():
        return int(s)
    if s == "十":
        return 10
    if s.startswith("十") and len(s) == 2:
        return 10 + _CN_DIGITS.get(s[1], 0)
    if s.endswith("十") and len(s) == 2:
        return _CN_DIGITS.get(s[0], 0) * 10
    if len(s) == 3 and s[1] == "十":
        return _CN_DIGITS.get(s[0], 0) * 10 + _CN_DIGITS.get(s[2], 0)
    return _CN_DIGITS.get(s, 0)


def _reviewer_match(line: str) -> tuple[str, str] | None:
    """→ (规范审稿人名, 行内尾注正文)。非分组标题返回 None。"""
    ln = _clean(line)
    if not ln:
        return None
    for pat, style in _REVIEWER_RES:
        m = pat.match(ln)
        if not m:
            continue
        if style == "ed":
            rest = (m.group(2) or "").strip()
            name = "AE" if m.group(1).upper() == "AE" else "Editor"
        else:
            rest = ln[m.end() :].strip().lstrip("：:－—-–#").strip()
            if style == "en":
                token = m.group(1)
                name = f"Reviewer {token.upper()}" if token.isalpha() else f"Reviewer {int(token)}"
            elif style == "r":
                name = f"Reviewer {int(m.group(1))}"
            else:
                name = f"审稿人{_cn_to_int(m.group(1))}"
        return name, rest
    return None


def _category_of(heading: str, body: str, reviewer: str) -> str:
    """启发式：标题 major/minor 直取；typo/格式等信号 editorial；其余（含 Editor/AE）general。"""
    h = heading.lower()
    if "major" in h:
        return "major"
    if "minor" in h:
        return "minor"
    probe = h + " " + body[:200].lower()
    if any(k in probe for k in _EDITORIAL_KEYS):
        return "editorial"
    if reviewer in ("AE", "Editor"):
        return "general"
    return "general"


def _sequential_hits(lines: list[str], pattern: re.Pattern) -> list[int]:
    """序号标题只认从 1 起递增的那一串（断号即停），避免正文列举被当条目（oa/parse 同律）。"""
    out: list[int] = []
    for i, ln in enumerate(lines):
        m = pattern.match(ln)
        if m and _cn_to_int(m.group(1)) == len(out) + 1:
            out.append(i)
    return out


def _item_starts_in(cleaned: list[str]) -> list[int]:
    """在一节（或全文）内按 A→B→C→D 优先级选一档条目起点。"""
    for pat in _TIER_KEYWORD:
        hits = [i for i, ln in enumerate(cleaned) if pat.match(ln)]
        if hits:
            return hits
    for pat in (_TIER_NUM, _TIER_PAREN, _TIER_CN):
        hits = _sequential_hits(cleaned, pat)
        if hits:
            return hits
    return []


def parse_review_comments(text: str) -> tuple[list[dict], list[str]]:
    """确定性拆条：→ (条目 [{reviewer, category, text}], warnings)。

    无任何审稿人分组与条目编号 ⇒ 整篇 1 条（reviewer=Reviewer 1）+ warning；
    首位审稿人之前的导语保留为 Editor 一般条目 + warning；
    审稿人段内无条目编号 ⇒ 整段 1 条 + warning。不丢弃任何内容。"""
    lines = [ln.rstrip() for ln in (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    if not "\n".join(lines).strip():
        return [], ["文本为空"]

    warnings: list[str] = []
    cleaned = [_clean(ln) for ln in lines]
    rev_starts = [i for i, ln in enumerate(cleaned) if _reviewer_match(ln)]

    def _chunks(seg: list[str], seg_clean: list[str]) -> list[tuple[str, bool]]:
        starts = _item_starts_in(seg_clean)
        if starts:
            out: list[tuple[str, bool]] = []
            lead = "\n".join(seg[: starts[0]]).strip()
            if lead:
                out.append((lead, True))
            for a, b in zip(starts, starts[1:] + [len(seg)]):
                body = "\n".join(seg[a:b]).strip()
                if body:
                    out.append((body, False))
            return out
        whole = "\n".join(seg).strip()
        return [(whole, False)] if whole else []

    items: list[dict] = []
    if not rev_starts:
        chunks = _chunks(lines, cleaned)
        if len(chunks) <= 1 and not _item_starts_in(cleaned):
            warnings.append("未识别到审稿人分组或条目编号（Reviewer #/Comment N/1. 等），整篇作为一条导入")
        for chunk, is_lead in chunks:
            head = chunk.split("\n", 1)[0]
            cat = "general" if is_lead else _category_of(head, chunk, "Reviewer 1")
            items.append({"reviewer": "Reviewer 1", "category": cat, "text": chunk})
        return items, warnings

    # 首位审稿人之前的导语：保留为 Editor 一般条目（不丢内容）
    preamble = "\n".join(lines[: rev_starts[0]]).strip()
    if preamble:
        items.append({"reviewer": "Editor", "category": "general", "text": preamble})
        warnings.append("首位审稿人之前的导语已保留为「Editor」一般条目")

    bounds = rev_starts + [len(lines)]
    for a, b in zip(rev_starts, bounds[1:]):
        name, rest = _reviewer_match(lines[a])
        seg = ([rest] if rest else []) + lines[a + 1 : b]
        seg_clean = [_clean(ln) for ln in seg]
        chunks = _chunks(seg, seg_clean)
        if not chunks:
            continue
        if len(chunks) == 1 and not _item_starts_in(seg_clean):
            warnings.append(f"「{name}」段内未识别到条目编号（Comment N/1. 等），整段作为一条")
        for chunk, is_lead in chunks:
            head = chunk.split("\n", 1)[0]
            cat = "general" if is_lead else _category_of(head, chunk, name)
            items.append({"reviewer": name, "category": cat, "text": chunk})
    return items, warnings


def pdf_text(data: bytes) -> str:
    """抽取全部页面文字层（pypdf）；无文字层 / 有效字数太少 ⇒ NoTextLayer（不 OCR）。"""
    try:
        reader = PdfReader(io.BytesIO(data))
        pages = [(p.extract_text() or "").strip() for p in reader.pages]
    except PdfReadError as e:
        raise NoTextLayer(f"PDF 无法读取：{e}") from e
    text = "\n\n".join(p for p in pages if p)
    if len(re.sub(r"\s", "", text)) < MIN_TEXT_CHARS:
        raise NoTextLayer("未检测到 PDF 文字层（扫描件暂不支持）")
    return text


# ---------------- 状态持久化 ----------------


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clip(v, key) -> str:
    return str(v or "")[: _CLIP[key]]


def _norm_location(loc) -> dict | None:
    if loc is None or loc == {}:
        return None
    if not isinstance(loc, dict):
        raise RebuttalError("location 必须是对象（file/line/section/label）")
    unknown = set(loc) - set(LOCATION_KEYS)
    if unknown:
        raise RebuttalError(f"location 不支持字段：{'/'.join(sorted(map(str, unknown)))}")
    line = loc.get("line")
    if line is not None:
        try:
            line = int(line)
        except (TypeError, ValueError):
            raise RebuttalError("location.line 需为正整数") from None
        if not 0 < line <= 10**6:
            raise RebuttalError("location.line 需为正整数")
    out = {
        "file": _clip(loc.get("file"), "file").strip() or None,
        "line": line,
        "section": _clip(loc.get("section"), "section").strip() or None,
        "label": _clip(loc.get("label"), "label").strip() or None,
    }
    return out if any(v is not None for v in out.values()) else None


def _norm_comment_ids(raw) -> list[str]:
    """平台批注 id 白名单校验（uuid12）；非法即 422，不静默丢弃。"""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise RebuttalError("comment_ids 必须是数组")
    out: list[str] = []
    for cid in raw:
        cid = str(cid).strip()
        if not cid:
            continue
        if not _COMMENT_ID_RE.match(cid):
            raise RebuttalError(f"批注 id 不合法（应为 12 位十六进制）：{cid[:40]}")
        if cid not in out:
            out.append(cid)
    return out


def _norm_snapshot(raw) -> dict | None:
    """版本快照锚点：word-version 需 vid（v{6 位}-{12 位 sha}）；latex-history 需 12..64 位 sha。"""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise RebuttalError("snapshot 必须是对象")
    kind = str(raw.get("type") or "").strip()
    if kind not in _SNAP_TYPES:
        raise RebuttalError(f"snapshot.type 必须是 {'/'.join(_SNAP_TYPES)} 之一")
    sha = str(raw.get("sha") or "").strip()
    if not _SNAP_SHA_RE.match(sha):
        raise RebuttalError("snapshot.sha 不合法（12..64 位十六进制）")
    vid = str(raw.get("vid") or "").strip() or None
    if kind == "word-version":
        if not vid or not _VID_RE.match(vid):
            raise RebuttalError("Word 快照需要 vid（形如 v000012-abcdef123456）")
    else:
        vid = None
    file = str(raw.get("file") or "").strip() or None
    return {"type": kind, "sha": sha, "vid": vid, "file": file}


def _norm_item(it: dict) -> dict:
    cat = str(it.get("category") or "general")
    if cat not in CATEGORIES:
        raise RebuttalError(f"意见类别必须是 {'/'.join(CATEGORIES)} 之一")
    status = str(it.get("status") or "todo")
    if status not in STATUSES:
        raise RebuttalError(f"状态必须是 {'/'.join(STATUSES)} 之一")
    draft = it.get("ai_draft")
    if draft is not None:
        if not isinstance(draft, dict):
            raise RebuttalError("ai_draft 必须是对象")
        draft = {
            "response_draft": _clip(draft.get("response_draft"), "response"),
            "edits_summary_draft": _clip(draft.get("edits_summary_draft"), "edits_summary"),
            "created_at": str(draft.get("created_at") or ""),
        }
    return {
        "id": str(it.get("id") or "").strip(),
        "reviewer": _clip(it.get("reviewer"), "reviewer").strip() or "Reviewer 1",
        "category": cat,
        "text": _clip(it.get("text"), "text"),
        "status": status,
        "location": _norm_location(it.get("location")),
        "response": _clip(it.get("response"), "response"),
        "edits_summary": _clip(it.get("edits_summary"), "edits_summary"),
        "ai_draft": draft,
        "updated_at": it.get("updated_at"),
        "round": max(int(it.get("round") or 0), 0),
        "comment_ids": _norm_comment_ids(it.get("comment_ids")),
        "snapshot": _norm_snapshot(it.get("snapshot")),
    }


def _empty() -> dict:
    return {"updated_at": None, "round": 0, "items": [], "warnings": []}


def _parse_state(data) -> dict:
    st = _empty()
    if isinstance(data, dict):
        st["updated_at"] = data.get("updated_at")
        try:
            st["round"] = max(int(data.get("round") or 0), 0)
        except (TypeError, ValueError):
            raise RebuttalError("状态文件 round 字段损坏") from None
        raw = data.get("items")
        if raw is not None and not isinstance(raw, list):
            raise RebuttalError("状态文件 items 字段损坏")
        st["items"] = [_norm_item(it) for it in (raw or [])[:MAX_ITEMS]]
        st["warnings"] = [str(w) for w in (data.get("warnings") or [])]
    return st


def _path(project_dir: str) -> str:
    return os.path.join(project_dir, FILE)


def load_state(project_dir: str) -> dict:
    """→ {updated_at, round, items[], warnings[]}；无文件返回空记录；腐坏 ⇒ 422。"""
    p = _path(project_dir)
    if not os.path.isfile(p):
        return _empty()
    try:
        with open(p, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise RebuttalError(f"回复信状态文件损坏：{FILE}", status=422) from e
    return _parse_state(data)


def _write(project_dir: str, st: dict) -> None:
    os.makedirs(os.path.join(project_dir, ".studio", "rebuttal"), exist_ok=True)
    atomic.write_text(_path(project_dir), json.dumps(st, ensure_ascii=False, indent=2) + "\n")


def _find(st: dict, item_id: str) -> dict:
    it = next((x for x in st["items"] if x["id"] == item_id), None)
    if it is None:
        raise RebuttalError(f"条目 {item_id} 不存在（可能已被重新导入清除）", status=404, kind="not_found")
    return it


def _next_seq(items: list[dict]) -> int:
    ns = [int(m.group(1)) for it in items if (m := re.fullmatch(r"rb-(\d+)", it.get("id") or ""))]
    return (max(ns) if ns else 0) + 1


def _archive_round(project_dir: str, n: int, st: dict) -> None:
    """当前轮条目原样归档为 rounds/round-{n}.json（锁内纯同步；n 取 max(old,1)，绝不写 round-0）。"""
    n = max(int(n or 0), 1)
    path = os.path.join(project_dir, ROUNDS_DIR, f"round-{n}.json")
    atomic.write_json(path, {
        "round": n,
        "archived_at": _now(),
        "updated_at": st.get("updated_at"),
        "items": [dict(it) for it in st.get("items") or []],
    })


def list_rounds(project_dir: str) -> dict:
    """历史轮只读清单（轮号升序；round-N 命名之外的文件忽略）。"""
    directory = os.path.join(project_dir, ROUNDS_DIR)
    out: list[dict] = []
    if os.path.isdir(directory):
        for fn in os.listdir(directory):
            m = re.fullmatch(r"round-(\d+)\.json", fn)
            if not m:
                continue
            try:
                with open(os.path.join(directory, fn), encoding="utf-8") as f:
                    data = json.load(f)
                out.append({"round": int(m.group(1)), "items": len(data.get("items") or []),
                            "archived_at": data.get("archived_at")})
            except (OSError, ValueError):
                continue  # 损坏归档不挡列表
    out.sort(key=lambda r: r["round"])
    return {"rounds": out}


def load_round(project_dir: str, n: int) -> dict:
    """单轮归档只读详情；不存在 ⇒ 404。历史轮严格只读，不提供 restore。"""
    n = max(int(n or 0), 1)
    path = os.path.join(project_dir, ROUNDS_DIR, f"round-{n}.json")
    if not os.path.isfile(path):
        raise RebuttalError(f"第 {n} 轮归档不存在", status=404, kind="not_found")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise RebuttalError(f"第 {n} 轮归档损坏", status=422, kind="corrupt") from e
    return {"round": int(n), "archived_at": data.get("archived_at"),
            "items": [_norm_item(it) for it in (data.get("items") or [])[:MAX_ITEMS]]}


def import_comments(project_dir: str, parsed: list[dict], warnings: list[str], mode: str = "replace") -> dict:
    """拆条结果落盘。replace：先归档旧轮（rounds/round-{max(old,1)}.json）再 round+1 整表替换
    （id 从 rb-1 重新编号）；append：按当前 round 追加保留旧条目，id rb-N 全局递增。
    → 同 load_state。"""
    if mode not in _MODES:
        raise RebuttalError(f"导入模式必须是 {'/'.join(_MODES)} 之一")
    if not parsed:
        raise RebuttalError("未能从文本中识别出任何审稿意见条目")
    with atomic.studio_lock(project_dir, "rebuttal"):
        st = load_state(project_dir)
        if mode == "replace":
            old_round = int(st.get("round") or 0)
            if st["items"]:
                _archive_round(project_dir, old_round, st)  # 归档失败则整体不落盘
            st["round"] = old_round + 1
            st["items"] = []
        else:
            st["round"] = max(int(st.get("round") or 0), 1)
        nxt = _next_seq(st["items"])
        fresh = [
            _norm_item(
                {
                    "id": f"rb-{nxt + k}",
                    "reviewer": p["reviewer"],
                    "category": p["category"],
                    "text": p["text"],
                    "status": "todo",
                    "round": st["round"],
                }
            )
            for k, p in enumerate(parsed)
        ]
        st["items"] = (st["items"] + fresh)[:MAX_ITEMS]
        st["warnings"] = [str(w) for w in warnings]
        st["updated_at"] = _now()
        _write(project_dir, st)
    return st


def update_item(project_dir: str, item_id: str, patch: dict) -> dict:
    """局部更新条目（patch 只含调用方给出的键；location=None 表示清除）。
    → 更新后的条目；条目不存在 ⇒ 404。"""
    with atomic.studio_lock(project_dir, "rebuttal"):
        st = load_state(project_dir)
        it = _find(st, item_id)
        if "status" in patch:
            status = str(patch.get("status") or "")
            if status not in STATUSES:
                raise RebuttalError(f"状态必须是 {'/'.join(STATUSES)} 之一")
            it["status"] = status
        if "location" in patch:
            it["location"] = _norm_location(patch.get("location"))
        if "response" in patch:
            it["response"] = _clip(patch.get("response"), "response")
        if "edits_summary" in patch:
            it["edits_summary"] = _clip(patch.get("edits_summary"), "edits_summary")
        if "comment_ids" in patch:
            it["comment_ids"] = _norm_comment_ids(patch.get("comment_ids"))
        if "snapshot" in patch:
            it["snapshot"] = _norm_snapshot(patch.get("snapshot"))
        it["updated_at"] = _now()
        st["updated_at"] = _now()
        _write(project_dir, st)
    return it


def append_single_item(
    project_dir: str,
    *,
    reviewer: str,
    category: str,
    text: str,
    location: dict | None = None,
    comment_ids: list[str] | None = None,
) -> dict:
    """将单条审稿意见/平台批注追加为当前轮 rebuttal 条目并返回新条目。"""
    clean_text = (text or "").strip()
    if not clean_text:
        raise RebuttalError("意见内容不能为空")
    safe_cids = [str(cid).strip() for cid in (comment_ids or []) if _COMMENT_ID_RE.match(str(cid).strip())]
    with atomic.studio_lock(project_dir, "rebuttal"):
        st = load_state(project_dir)
        if len(st["items"]) >= MAX_ITEMS:
            raise RebuttalError(f"当前轮审稿意见已达上限（{MAX_ITEMS} 条），请先开启新一轮", status=409, kind="conflict")
        st["round"] = max(int(st.get("round") or 0), 1)
        nxt = _next_seq(st["items"])
        item = _norm_item(
            {
                "id": f"rb-{nxt}",
                "reviewer": reviewer or "外部审阅",
                "category": category if category in CATEGORIES else "major",
                "text": clean_text,
                "status": "todo",
                "location": location,
                "round": st["round"],
                "comment_ids": safe_cids,
            }
        )
        st["items"] = [*st["items"], item]
        st["updated_at"] = _now()
        _write(project_dir, st)
    return item


# ---------------- AI 起草（建议，不覆盖用户回复）----------------

_DRAFT_RULES = (
    "你是学术论文审稿回复信（Response Letter）写作助手，为作者起草一条礼貌、专业、具体可核查的学术回复："
    "先简短致谢并复述审稿人关注点，再逐点回应（采纳合理建议并说明已做的修改；必要时礼貌澄清分歧并给出依据）。"
    "语气尊重而不卑不亢；不要夸大、不要编造未发生的修改；使用与审稿意见相同的语言（中文意见中文回复，英文意见英文回复）。"
    "输出约束（违反即无效）：只输出一个 JSON 对象："
    '{"response": "回复正文（可含换行）", "edits_summary": "对应修改摘要，无修改则为空字符串"}；'
    "不要 Markdown 围栏，不要解释。"
)


_DIFF_CONTEXT_MAX = 3200


def _filter_unified_diff_by_file(raw_diff: str, target_file: str) -> str:
    """从 git unified diff 中优先提取指定文件的 hunk，若无匹配则返回原 diff。"""
    norm = (target_file or "").strip().replace("\\", "/").lstrip("./")
    if not norm or not raw_diff:
        return raw_diff
    sections = re.split(r"(?=^diff --git )", raw_diff, flags=re.MULTILINE)
    matched = [s for s in sections if s.startswith("diff --git ") and (f" a/{norm} " in s or f" b/{norm}\n" in s or s.splitlines()[0].endswith(f" b/{norm}"))]
    return "".join(matched) if matched else raw_diff


def extract_snapshot_diff_context(project, item: dict, *, max_chars: int = _DIFF_CONTEXT_MAX) -> tuple[str, bool]:
    """根据条目绑定的 snapshot 提取快照与当前稿件的精简 diff，返回 (diff_text, truncated)。"""
    snap = item.get("snapshot")
    if not isinstance(snap, dict):
        return "", False
    stype = str(snap.get("type") or "").strip()
    loc = item.get("location") if isinstance(item.get("location"), dict) else {}
    target_file = str(loc.get("file") or snap.get("file") or "").strip()
    cap = max(400, min(int(max_chars or _DIFF_CONTEXT_MAX), 8000))

    raw_diff = ""
    if stype == "latex-history":
        sha = str(snap.get("sha") or "").strip()
        if not sha:
            return "", False
        from app.domain import latex_history

        try:
            full_diff = latex_history.diff(project.dir, sha, latex_history.WORK)
        except Exception:  # noqa: BLE001
            return "", False
        raw_diff = _filter_unified_diff_by_file(full_diff, target_file).strip()
    elif stype == "word-version":
        vid = str(snap.get("vid") or "").strip()
        if not vid or not re.match(r"^[A-Za-z0-9._-]+$", vid):
            return "", False
        old_path = os.path.join(project.dir, ".studio", "word", "versions", f"{vid}.docx")
        cur_path = os.path.join(project.dir, "document.docx")
        if not os.path.isfile(old_path) or not os.path.isfile(cur_path):
            return "", False
        try:
            from docx import Document as _Doc

            old_lines = [p.text for p in _Doc(old_path).paragraphs if p.text.strip()]
            cur_lines = [p.text for p in _Doc(cur_path).paragraphs if p.text.strip()]
            raw_diff = "\n".join(
                difflib.unified_diff(old_lines, cur_lines, fromfile=f"snapshot:{vid}", tofile="current.docx", n=1, lineterm="")
            ).strip()
        except Exception:  # noqa: BLE001
            return "", False

    if not raw_diff:
        return "", False
    if len(raw_diff) > cap:
        return raw_diff[:cap] + "\n... [diff truncated]", True
    return raw_diff, False


def _draft_messages(title: str, snap: dict, context: str | None, diff_context: str | None = None) -> list[dict]:
    loc = snap.get("location") or {}
    loc_bits = "；".join(f"{k}={loc[k]}" for k in LOCATION_KEYS if loc.get(k) is not None)
    user = (
        f"稿件标题：{title or '（未命名）'}\n"
        f"审稿人：{snap['reviewer']}\n"
        f"意见类别：{_CATEGORY_ZH.get(snap['category'], snap['category'])}\n\n"
        f"审稿意见原文：\n{snap['text']}"
    )
    if loc_bits:
        user += f"\n\n作者标注的修改位置：{loc_bits}"
    if context and context.strip():
        user += f"\n\n作者补充的上下文 / 已做修改说明：\n{context.strip()[: _CLIP['context']]}"
    if diff_context and diff_context.strip():
        user += (
            "\n\n稿件真实修订 Diff（快照 → 当前版本，请严格基于以下真实改动总结 edits_summary，"
            "切勿编造未在 Diff 中出现的修改）：\n"
            f"```diff\n{diff_context.strip()[: _DIFF_CONTEXT_MAX]}\n```"
        )
    user += "\n\n请起草这条意见的作者回复。"
    # system 首行 [patent-studio:<kind>] 供 mock 供应商与用量记录识别场景（kind 不入 prompts.KINDS）
    return [
        {"role": "system", "content": "[patent-studio:rebuttal_draft]\n" + _DRAFT_RULES},
        {"role": "user", "content": user},
    ]


def _parse_draft_response(raw_text: str) -> tuple[str, str, list[str]]:
    warnings: list[str] = []
    try:
        data = ai_client.parse_json(raw_text, _DRAFT_SCHEMA)
        resp = str(data.get("response") or "").strip()
        summ = str(data.get("edits_summary") or "").strip()
        if not resp:
            raise ValueError("response 为空")
    except ValueError as e:
        resp = (raw_text or "").strip()
        summ = ""
        warnings.append(f"AI 输出未按约定 JSON 返回（{e}），已将原文保存为草稿建议")
    return resp, summ, warnings


def prepare_draft_context_with_round(
    store,
    pid: str,
    item_id: str,
    context: str | None = None,
    *,
    include_snapshot_diff: bool = False,
) -> tuple[str, list[dict], int]:
    project = store.get(pid)
    d = project.dir
    with atomic.studio_lock(d, "rebuttal"):
        st = load_state(d)
        it = _find(st, item_id)
        expected_round = int(st.get("round") or 0)
        snap = {
            "reviewer": it["reviewer"],
            "category": it["category"],
            "text": it["text"],
            "location": it.get("location"),
            "snapshot": it.get("snapshot"),
        }
    diff_ctx = ""
    if include_snapshot_diff and snap.get("snapshot"):
        diff_ctx, _trunc = extract_snapshot_diff_context(project, snap)
    return d, _draft_messages(project.title, snap, context, diff_context=diff_ctx), expected_round


def prepare_draft_context(
    store, pid: str, item_id: str, context: str | None = None, *, include_snapshot_diff: bool = False
) -> tuple[str, list[dict]]:
    d, messages, _round = prepare_draft_context_with_round(
        store, pid, item_id, context, include_snapshot_diff=include_snapshot_diff
    )
    return d, messages


def save_draft_result(
    d: str, item_id: str, resp: str, summ: str, *, expected_round: int | None = None
) -> dict:
    clean_resp = _clip(resp, "response").strip()
    if not clean_resp:
        raise RebuttalError("AI 未返回有效的回复正文", status=502, kind="ai")
    clean_summ = _clip(summ, "edits_summary").strip()
    with atomic.studio_lock(d, "rebuttal"):
        st = load_state(d)
        if expected_round is not None and int(st.get("round") or 0) != expected_round:
            raise RebuttalError("审稿意见轮次已切换，请重新生成草稿", status=409, kind="conflict")
        it = _find(st, item_id)
        it["ai_draft"] = {"response_draft": clean_resp, "edits_summary_draft": clean_summ, "created_at": _now()}
        it["updated_at"] = _now()
        st["updated_at"] = _now()
        _write(d, st)
    return it


async def generate_draft(
    store,
    pid: str,
    ai,
    item_id: str,
    context: str | None = None,
    *,
    user: str | None = None,
    include_snapshot_diff: bool = False,
) -> tuple[dict, list[str]]:
    """AI 起草单条回复建议 → (条目, warnings)。

    锁内读条目快照 → 锁外 await ai.chat（等待上游不持项目写锁）→ 重新加锁复核条目与轮次一致
    （并发 replace 可能已删条或切轮 ⇒ 409）→ 写 ai_draft。
    只写 ai_draft——用户手写的 response / edits_summary 一律不动，稿件文件零接触。
    user=调用者标识，随用量行落盘（.studio/ai-usage.jsonl）。
    AiError → RebuttalError(kind="ai_<kind>", status=e.status)，路由层统一翻译。"""
    d, messages, expected_round = prepare_draft_context_with_round(
        store, pid, item_id, context, include_snapshot_diff=include_snapshot_diff
    )
    try:
        r = await ai.chat(messages, "interactive", project_dir=d, user=user)
        resp, summ, warnings = _parse_draft_response(r.text)
    except ai_client.AiError as e:
        raise RebuttalError(str(e), status=e.status, kind=f"ai_{e.kind}") from e
    it = save_draft_result(d, item_id, resp, summ, expected_round=expected_round)
    return it, warnings


# ---------------- 投稿前 AI 模拟同行评审（预演，非真实审稿意见）----------------

SIM_MAX_CHARS_HARD = 16000
SIM_READINESS_VALUES = ("ready", "minor_revision", "major_revision")
_INPUT_CMD_RE = re.compile(r"\\(?:input|include)\s*\{([^}]+)\}")


def _expand_latex_excerpt(project, max_chars: int) -> tuple[str, int]:
    from app.domain import latex_build, latex_preflight

    root = os.path.realpath(latex_build.source_root(project))
    settings = project.settings if isinstance(project.settings, dict) else {}
    latex_cfg = settings.get("latex") if isinstance(settings.get("latex"), dict) else {}
    main_rel = str(latex_cfg.get("main") or "main.tex").strip() or "main.tex"
    if not os.path.isfile(os.path.join(root, main_rel)):
        tex_files = sorted(
            item["path"] for item in latex_build.list_source_files(project)
            if item["path"].lower().endswith(".tex")
        )
        main_rel = tex_files[0] if tex_files else main_rel

    visited: set[str] = set()

    def _read_recursive(rel: str, depth: int = 0) -> str:
        if depth > 4:
            return ""
        candidate = rel.strip()
        if not candidate:
            return ""
        if not os.path.splitext(candidate)[1]:
            candidate += ".tex"
        full = os.path.realpath(os.path.join(root, candidate))
        try:
            if os.path.commonpath([root, full]) != root:
                return ""
        except ValueError:
            return ""
        if full in visited or not os.path.isfile(full):
            return ""
        visited.add(full)
        try:
            with open(full, encoding="utf-8", errors="replace") as f:
                raw = f.read()
        except OSError:
            return ""
        cleaned = "\n".join(latex_preflight.strip_comment(ln) for ln in raw.splitlines())

        def _repl(m: re.Match) -> str:
            return "\n" + _read_recursive(m.group(1), depth + 1) + "\n"

        return _INPUT_CMD_RE.sub(_repl, cleaned)

    expanded = _read_recursive(main_rel)
    if not expanded.strip():
        return "", 0
    # 剥离 \begin{document} 前的导言区（避免宏包定义吃满摘录预算），并去除 \end{document} 之后内容
    m_begin = re.search(r"\\begin\{document\}", expanded)
    body = expanded[m_begin.end() :] if m_begin else expanded
    m_end = re.search(r"\\end\{document\}", body)
    if m_end:
        body = body[: m_end.start()]
    body = body.strip()
    total = len(body)
    if total <= max_chars:
        return body, total
    # 超长稿件按章节边界预算抽样，确保摘要、方法、实验与结论均有代表片段
    sec_splits = [
        m.start()
        for m in re.finditer(r"(?m)^[ \t]*(?:\\(?:section|chapter)\*?\{|\\begin\{abstract\})", body)
    ]
    if len(sec_splits) < 2:
        return body[:max_chars], total
    chunks: list[str] = []
    if sec_splits[0] > 0 and body[: sec_splits[0]].strip():
        chunks.append(body[: sec_splits[0]].strip())
    for i, st in enumerate(sec_splits):
        en = sec_splits[i + 1] if i + 1 < len(sec_splits) else len(body)
        seg = body[st:en].strip()
        if seg:
            chunks.append(seg)
    sep = "\n\n[...]\n\n"
    avail = max(400, max_chars - len(sep) * max(0, len(chunks) - 1))
    per_budget = max(200, avail // len(chunks))
    sampled: list[str] = []
    used = 0
    for idx_c, seg in enumerate(chunks):
        rem_chunks = len(chunks) - idx_c
        budget = min(len(seg), max(per_budget, (avail - used) // rem_chunks))
        piece = seg[:budget]
        sampled.append(piece)
        used += len(piece)
    return sep.join(sampled)[:max_chars], total


def _extract_word_excerpt(project, max_chars: int) -> tuple[str, int]:
    docx_path = os.path.join(project.dir, "document.docx")
    if not os.path.isfile(docx_path):
        return "", 0
    try:
        from docx import Document as _Doc

        doc = _Doc(docx_path)
        text = "\n".join(p.text.strip() for p in doc.paragraphs if p.text and p.text.strip())
    except Exception:  # noqa: BLE001
        return "", 0
    return text[:max_chars], len(text)


def extract_manuscript_excerpt(project, max_chars: int = SIM_MAX_CHARS_HARD) -> tuple[str, dict]:
    cap = max(500, min(int(max_chars or SIM_MAX_CHARS_HARD), SIM_MAX_CHARS_HARD))
    settings = project.settings if isinstance(project.settings, dict) else {}
    src_fmt = str(settings.get("source_format") or "").lower()
    if src_fmt == "docx":
        excerpt, source_chars = _extract_word_excerpt(project, cap)
    elif src_fmt == "latex":
        excerpt, source_chars = _expand_latex_excerpt(project, cap)
    else:
        excerpt, source_chars = "", 0
        md_path = os.path.join(project.dir, "content.md")
        if os.path.isfile(md_path):
            try:
                with open(md_path, encoding="utf-8", errors="replace") as f:
                    raw = f.read()
                excerpt = raw[:cap]
                source_chars = len(raw)
            except OSError:
                pass
    return excerpt, {
        "source_chars": source_chars,
        "excerpt_chars": len(excerpt),
        "truncated": source_chars > len(excerpt),
        "max_chars": cap,
    }


def load_latest_preflight_summary(project) -> str:
    candidates = [
        os.path.join(project.dir, ".studio", "latex", "preflight-submission-readiness.json"),
        os.path.join(project.dir, ".studio", "latex", "preflight-latex-general.json"),
        os.path.join(project.dir, ".studio", "word", "preflight-submission-readiness.json"),
        os.path.join(project.dir, ".studio", "word", "preflight-report.json"),
    ]
    for path in candidates:
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                report = json.load(f)
        except (OSError, ValueError):
            continue
        items = report.get("items") or []
        flagged = [it for it in items if it.get("status") in ("warn", "unknown")]
        if not flagged:
            return f"最近投稿检查（{report.get('ruleset_id', 'preflight')}）：全部通过。"
        lines = [f"- [{it.get('status')}] {it.get('rule_id')}: {str(it.get('evidence') or '')[:160]}" for it in flagged[:10]]
        return (f"最近投稿检查（{report.get('ruleset_id', 'preflight')}）告警摘要：\n" + "\n".join(lines))[:1500]
    return ""


def _parse_simulated_review(raw_text: str) -> dict:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw_text or "").strip(), flags=re.MULTILINE).strip()
    obj = None
    try:
        obj = json.loads(cleaned)
    except Exception:  # noqa: BLE001
        m = re.search(r"\{[\s\S]*\}", cleaned)
        if m:
            try:
                obj = json.loads(m.group(0))
            except Exception:  # noqa: BLE001
                obj = None
    if not isinstance(obj, dict):
        return {
            "summary": (raw_text or "").strip()[:2000] or "模型未返回结构化审稿意见，请重试。",
            "strengths": [],
            "weaknesses": [],
            "questions": [],
            "overall_readiness": "minor_revision",
        }
    strengths = [str(x).strip()[:500] for x in (obj.get("strengths") or []) if str(x).strip()][:12]
    questions = [str(x).strip()[:500] for x in (obj.get("questions") or []) if str(x).strip()][:12]
    weaknesses: list[dict] = []
    for w in (obj.get("weaknesses") or [])[:20]:
        if isinstance(w, dict):
            sev = str(w.get("severity") or "minor").lower()
            sev = "major" if sev == "major" else "minor"
            comment = str(w.get("comment") or "").strip()[:1000]
            if not comment:
                continue
            weaknesses.append({
                "severity": sev,
                "section": str(w.get("section") or "General").strip()[:120],
                "comment": comment,
                "actionable_fix": str(w.get("actionable_fix") or "").strip()[:800],
            })
        elif str(w).strip():
            weaknesses.append({
                "severity": "minor",
                "section": "General",
                "comment": str(w).strip()[:1000],
                "actionable_fix": "",
            })
    readiness = str(obj.get("overall_readiness") or "minor_revision").strip().lower()
    if readiness not in SIM_READINESS_VALUES:
        readiness = "minor_revision"
    return {
        "summary": str(obj.get("summary") or "").strip()[:2000],
        "strengths": strengths,
        "weaknesses": weaknesses,
        "questions": questions,
        "overall_readiness": readiness,
    }


async def simulate_review(
    store,
    pid: str,
    ai_cli,
    *,
    venue: str = "",
    focus: list[str] | None = None,
    max_chars: int = SIM_MAX_CHARS_HARD,
    user: str | None = None,
) -> dict:
    """投稿前 AI 模拟同行评审（明确打标 simulated=true，绝不修改稿件或真实审稿台账）。"""
    project = store.get(pid)
    excerpt, meta = extract_manuscript_excerpt(project, max_chars=max_chars)
    preflight_summary = load_latest_preflight_summary(project)
    meta["preflight_included"] = bool(preflight_summary)
    focus_list = [str(f).strip()[:60] for f in (focus or []) if str(f).strip()][:10]
    venue_clean = (venue or "").strip()[:160] or "Top International Conference / Journal"

    system_prompt = (
        "[patent-studio:rebuttal_simulate_review]\n"
        f"你是 {venue_clean} 的资深同行评审专家。请基于给定的论文节选与投稿体检摘要，"
        "开展严格但建设性的投稿前模拟审稿（预演，非正式审稿意见）。"
        "严禁编造论文中不存在的实验数字或文献。只输出一个 JSON 对象，禁止 Markdown 代码围栏：\n"
        '{"summary": "总体评价", "strengths": ["优点1"], '
        '"weaknesses": [{"severity": "major"|"minor", "section": "章节", "comment": "具体问题", "actionable_fix": "可执行修改建议"}], '
        '"questions": ["待澄清问题1"], "overall_readiness": "ready"|"minor_revision"|"major_revision"}'
    )
    user_parts = [f"【论文标题】{project.title or '（未命名）'}"]
    if focus_list:
        user_parts.append("【重点关注维度】" + "、".join(focus_list))
    if preflight_summary:
        user_parts.append(f"【最新投稿体检摘要】\n{preflight_summary}")
    if excerpt:
        trunc_note = "（已按章节预算抽样）" if meta["truncated"] else ""
        user_parts.append(f"【论文正文节选{trunc_note}】\n{excerpt}")
    else:
        user_parts.append("【论文正文节选】（当前未检测到可读取的正文内容，请仅围绕标题与结构完整性给出保守预演建议。）")
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "\n\n".join(user_parts)},
    ]
    try:
        res = await ai_cli.chat(
            messages,
            "heavy",
            project_dir=project.dir,
            max_tokens=4096,
            temperature=0.4,
            user=user,
        )
    except ai_client.AiError as e:
        raise RebuttalError(str(e), status=e.status, kind=f"ai_{e.kind}") from e
    parsed = _parse_simulated_review(res.text)
    return {
        "simulated": True,
        "venue": venue_clean,
        "focus": focus_list,
        "generated_at": _now(),
        **parsed,
        "meta": meta,
    }


# ---------------- 导出 Response Letter ----------------


# 导出实现已拆分至 app.domain.rebuttal_export（上方重导出 export_letter）
