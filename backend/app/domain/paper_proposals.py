# -*- coding: utf-8 -*-
"""论文 AI 修改提案领域层（v0.4）——从复制粘贴升级为安全审阅闭环。

与专利线 agent/proposals.py 的关系：**完全独立**。专利线是块级 CriticMarkup 协议（content.md 三书），
论文线是「选区原文 → 建议文本」的纯文本替换提案，落地在**编辑器内**（LaTeX=CodeMirror 事务、
Word=ONLYOFFICE 插件桥），服务端只做生成与状态台账，**从不直接改写源文件**——
正文写入一律走既有保存/并发链（LaTeX base-sha 409；Word DS 回调）。

存储：`.studio/paper-proposals/<pid>.jsonl` 追加日志（同 agent/proposals 模式）：
每次新建/状态变化追加一整行，读取时同 id 取最后一行；重启可续；跨项目天然隔离（按项目目录分文件）。

状态机：generating → pending → applied|rejected；applied → undone → applied；
pending → stale（原文变化）。transitions 之外的迁移 409；同状态重放幂等（不重复写行）。
generating → empty 是中性终态：模型没给正文但给了说明（如提示补充写作指令）——属于引导而非失败，
台账照记（审计完整），但不算 failed、不进失败历史；同 failed 一样不可再迁移。

数值/引用保护：生成后服务端 diff 分析产出 protection_flags（numbers/units/citations/math/refs），
前端在差异中显著标识并要求显式确认；这不阻止采纳，但绝不允许静默当作普通润色。
"""

from __future__ import annotations

import json
import os
import re
import time
import uuid
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app import atomic
from app.errors import kind_error

DIR = os.path.join(".studio", "paper-proposals")
PID_RE = re.compile(r"^pp_[0-9a-f]{12}$")

ProposalStatus = Literal["generating", "pending", "applied", "rejected", "stale", "failed", "undone", "empty"]
ProposalOrigin = Literal["ai", "human", "mcp"]
Action = Literal[
    "polish",
    "academic",
    "condense",
    "expand",
    "custom",
    "deai",
    "writing",
    "translate_en",
    "translate_zh",
]

# 合法迁移表（from → 允许的 to 集合）
TRANSITIONS: dict[str, set[str]] = {
    "generating": {"pending", "failed", "empty"},
    "pending": {"applied", "rejected", "stale"},
    "applied": {"undone"},
    "undone": {"applied", "rejected"},
    "rejected": set(),
    "stale": set(),
    "failed": set(),
    "empty": set(),
}

ACTION_LABELS = {
    "polish": "润色",
    "academic": "学术化",
    "condense": "凝练",
    "expand": "扩写",
    "custom": "自定义修改",
    "deai": "去AI味",
    "writing": "写作",
    "translate_en": "中译英",
    "translate_zh": "英译中",
}

ACTION_LABELS_EN = {
    "polish": "language polishing",
    "academic": "academic style refinement",
    "condense": "conciseness editing",
    "expand": "explanatory expansion",
    "custom": "custom revision",
    "deai": "natural phrasing refinement",
    "writing": "draft assistance",
    "translate_en": "Chinese-to-English academic translation",
    "translate_zh": "English-to-Chinese academic translation",
}

PROTECTION_LABELS = {
    "numbers": "数值改动",
    "units": "单位改动",
    "citations": "引用键改动",
    "math": "公式改动",
    "refs": "ref/label 改动",
}

PROTECTION_LABELS_EN = {
    "numbers": "numerical values",
    "units": "measurement units",
    "citations": "citation keys",
    "math": "mathematical formulas",
    "refs": "cross-references/labels",
}


class Anchor(BaseModel):
    file: str
    base_sha: str
    offset: int | None = None
    context_before: str = ""
    context_after: str = ""
    original_text: str
    # 写作（插入型）提案：original_text 为空、insert=True——落地=按记录的插入锚点（offset/段内偏移与前后文）写入
    insert: bool = False
    paragraph_index: int | None = None
    paragraph_text: str = ""
    inline_offset: int | None = None
    inline_before: str = ""
    inline_after: str = ""


class ErrorContext(BaseModel):
    """提案关联的编译错误快照（从 Issues/诊断条「AI 修复提案」入口带入）。

    verify-fix 闭环用它做对照：接受修改后重编译，按 file+line±3+消息前缀匹配
    判断目标错误是否消失。快照在生成时固化——后续重编译行号漂移也能对照。"""
    file: str
    line: int | None = None
    message: str = Field(default="", max_length=2000)


class FixVerification(BaseModel):
    """一次修复验证记录（append 追加，可回看历史；不改状态机）。"""
    at: float = Field(default_factory=time.time)
    build_id: str = ""
    build_status: str = ""
    before: list[dict] = Field(default_factory=list)  # 对照口径的错误快照
    after: list[dict] = Field(default_factory=list)  # 本次重编译诊断
    resolved: bool = False
    issue_resolved: bool = False  # 联动把关联 Issue 置为已解决


class Proposal(BaseModel):
    proposal_id: str
    project_id: str | None = None
    mode: Literal["latex", "word"]
    origin: ProposalOrigin = "ai"
    action: Action
    instruction: str | None = None
    anchor: Anchor
    suggested_text: str
    rationale: str = ""
    model: str = ""
    created_by: str | None = None
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)
    status: ProposalStatus = "pending"
    protection_flags: list[str] = Field(default_factory=list)
    unknown_citations: list[str] = Field(default_factory=list)
    error: str | None = None
    applied_at: float | None = None
    applied_text: str | None = None  # 实际写入口径（用户编辑建议后采纳时 ≠ suggested_text）
    applied_by: str | None = None
    # 修复闭环（可选；旧记录无这些字段，默认值前向兼容）
    error_context: ErrorContext | None = None
    linked_issue_id: str | None = None
    verifications: list[FixVerification] = Field(default_factory=list)
    parent_proposal_id: str | None = None


# ---------------------------------------------------------------- 存储 ----


def path(project_dir: str, pid: str) -> str:
    return os.path.join(project_dir, DIR, f"{pid}.jsonl")


def new_id() -> str:
    return "pp_" + uuid.uuid4().hex[:12]


def append(project_dir: str, pid: str, proposal: Proposal, by: str | None = None) -> None:
    p = path(project_dir, pid)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    row = proposal.model_dump(mode="json")
    row["by"] = by
    row["ts"] = time.time()
    with atomic.studio_lock(project_dir, "paper-proposals"):
        with open(p, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def load(project_dir: str, pid: str, status: str | None = None, file: str | None = None) -> list[Proposal]:
    p = path(project_dir, pid)
    if not os.path.isfile(p):
        return []
    last: dict[str, Proposal] = {}
    with open(p, encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue  # 半行（进程中断）跳过，不炸整库
            row.pop("by", None)
            row.pop("ts", None)
            try:
                prop = Proposal.model_validate(row)
            except Exception:
                continue
            last[prop.proposal_id] = prop
    out = sorted(last.values(), key=lambda x: x.created_at)
    return [
        x for x in out
        if (status is None or x.status == status) and (file is None or x.anchor.file == file)
    ]


def get(project_dir: str, pid: str, proposal_id: str) -> Proposal:
    if not PID_RE.match(proposal_id or ""):
        raise kind_error("validation", "proposal_id 不合法", detail=proposal_id)
    for prop in load(project_dir, pid):
        if prop.proposal_id == proposal_id:
            return prop
    raise kind_error("not_found", f"提案不存在：{proposal_id}", detail=proposal_id)


def transition(project_dir: str, pid: str, proposal_id: str, to: ProposalStatus, *,
               applied_text: str | None = None, who: str | None = None) -> Proposal:
    """状态迁移（幂等：同状态重放返回现值不追加）。非法迁移 409。"""
    cur = get(project_dir, pid, proposal_id)
    if cur.status == to:
        return cur
    if to not in TRANSITIONS.get(cur.status, set()):
        raise kind_error("conflict", f"提案状态 {cur.status} 不能变更为 {to}", detail=proposal_id)
    upd: dict = {"status": to, "updated_at": time.time()}
    if to == "applied":
        upd["applied_at"] = time.time()
        upd["applied_text"] = applied_text if applied_text is not None else cur.suggested_text
        upd["applied_by"] = who
    if to in ("rejected", "stale"):
        upd["applied_text"] = None
    prop = cur.model_copy(update=upd)
    append(project_dir, pid, prop, by=who)
    return prop


def record_verification(project_dir: str, pid: str, proposal_id: str,
                        verification: FixVerification, who: str | None = None) -> Proposal:
    """追加一条修复验证记录（不改状态——状态仍是 applied；历史验证全部保留可回看）。"""
    cur = get(project_dir, pid, proposal_id)
    prop = cur.model_copy(update={
        "verifications": [*cur.verifications, verification],
        "updated_at": time.time(),
    })
    append(project_dir, pid, prop, by=who)
    return prop


# ---------------------------------------------------------------- 保护分析 ----

_NUM_RE = re.compile(r"(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?%?")
_UNIT_RE = re.compile(
    r"[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s?(?:km|m|cm|mm|μm|um|kg|g|mg|s|ms|μs|us|min|h|Hz|kHz|MHz|GHz|GB|MB|KB|bps|%|°C|K\b)")
_MATH_SEG_RE = re.compile(
    r"\\begin\{(equation|align|gather|multline|eqnarray)\*?\}.*?\\end\{\1\*?\}"
    r"|\$\$.*?\$\$|\\\[.*?\\\]|\\\(.*?\\\)|\$[^$\n]+\$",
    re.DOTALL,
)


def _multiset_diff(a: list[str], b: list[str]) -> bool:
    from collections import Counter

    return Counter(a) != Counter(b)


def _math_segments(text: str) -> list[str]:
    segs: list[str] = []
    for m in _MATH_SEG_RE.finditer(text):
        segs.append(re.sub(r"\s+", "", m.group(0)))
    return segs


def _cite_keys(text: str) -> list[str]:
    keys: list[str] = []
    for m in re.finditer(
        r"\\(?:[a-zA-Z]*[cC]ite[a-zA-Z]{0,6}|autocite|parencite|textcite|footcite)"
        r"\*?(?:\[[^\]]*\]){0,2}\{([^{}]*)\}", text):
        for k in m.group(1).split(","):
            if k.strip():
                keys.append(k.strip())
    return keys


def _ref_label_keys(text: str) -> list[str]:
    keys: list[str] = []
    for m in re.finditer(r"\\(?:ref|eqref|label|autoref|cref|Cref|vref|Vref)\*?\{([^{}]*)\}", text):
        for k in m.group(1).split(","):
            if k.strip():
                keys.append(k.strip())
    return keys


def analyze_changes(original: str, suggested: str) -> list[str]:
    """润色默认不得改动的内容发生变化时打标（显著标识，不静默）。"""
    flags: list[str] = []
    if _multiset_diff(_NUM_RE.findall(original), _NUM_RE.findall(suggested)):
        flags.append("numbers")
    if _multiset_diff(_UNIT_RE.findall(original), _UNIT_RE.findall(suggested)):
        flags.append("units")
    if _multiset_diff(_cite_keys(original), _cite_keys(suggested)):
        flags.append("citations")
    if _multiset_diff(_math_segments(original), _math_segments(suggested)):
        flags.append("math")
    if _multiset_diff(_ref_label_keys(original), _ref_label_keys(suggested)):
        flags.append("refs")
    return flags


_BIB_KEY_SCAN_RE = re.compile(
    r"^\s*@\s*(?!comment\b|string\b|preamble\b)[A-Za-z]+\s*[({]\s*([^,\s]+)\s*,",
    re.MULTILINE,
)


def project_citation_keys(project) -> set[str]:
    """收集项目已知文献键（index.json + 工程全部 .bib 文件），用于防幻觉引文门禁。"""
    from app.domain import latex_build, library

    keys: set[str] = set()
    try:
        idx = library.load_index(project.dir)
        for ent in idx.entries:
            if ent.citation_key:
                keys.add(ent.citation_key.strip())
    except Exception:  # noqa: BLE001
        pass
    if (getattr(project, "settings", None) or {}).get("source_format") == "latex":
        try:
            root = latex_build.source_root(project)
            for item in latex_build.list_source_files(project):
                rel = item["path"]
                if not rel.lower().endswith(".bib"):
                    continue
                p = os.path.join(root, rel)
                try:
                    with open(p, encoding="utf-8", errors="replace") as f:
                        txt = f.read()
                except OSError:
                    continue
                for m in _BIB_KEY_SCAN_RE.finditer(txt):
                    k = m.group(1).strip()
                    if k:
                        keys.add(k)
        except Exception:  # noqa: BLE001
            pass
    return keys


def find_unknown_citations(project, suggested: str) -> list[str]:
    """检测建议文本中的 \\cite* 键是否均存在于项目文献库/.bib，返回缺失键列表（保序去重）。"""
    cited = list(dict.fromkeys(_cite_keys(suggested or "")))
    if not cited:
        return []
    known = project_citation_keys(project)
    return [k for k in cited if k not in known]


# ---------------------------------------------------------------- 定位辅助（服务端校验用） ----


def locate(text: str, anchor: Anchor) -> dict:
    """锚点定位（与前端同语义，供服务端校验/测试）：唯一命中，或上下文消歧后仍唯一。
    返回 {ok, start, end, reason}；歧义/失配 ok=False。"""
    orig = anchor.original_text
    if not orig:
        return {"ok": False, "reason": "empty"}
    positions = [m.start() for m in re.finditer(re.escape(orig), text)]
    if len(positions) == 1:
        s = positions[0]
        return {"ok": True, "start": s, "end": s + len(orig), "reason": "unique"}
    if len(positions) > 1:
        matched = []
        for s in positions:
            before = text[max(0, s - len(anchor.context_before)):s]
            after = text[s + len(orig): s + len(orig) + len(anchor.context_after)]
            if before.endswith(anchor.context_before) and after.startswith(anchor.context_after):
                matched.append(s)
        if len(matched) == 1:
            s = matched[0]
            return {"ok": True, "start": s, "end": s + len(orig), "reason": "context"}
        return {"ok": False, "reason": "ambiguous"}
    return {"ok": False, "reason": "not_found"}


# ---------------------------------------------------------------- AI 使用披露声明（只读确定性汇总） ----


_LATEX_SPECIAL = str.maketrans({
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
})


def _escape_latex(text: str) -> str:
    return (text or "").translate(_LATEX_SPECIAL)


def _iso_date(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=UTC).strftime("%Y-%m-%d")


DISCLOSURE_TEMPLATES = (
    "generic",
    "ieee",
    "acm",
    "elsevier",
    "springer",
    "neurips",
    "cn_thesis",
)
_LIGHT_EDIT_ACTIONS = frozenset({"polish", "academic", "condense", "deai", "translate_en", "translate_zh"})
_SUBSTANTIVE_ACTIONS = frozenset({"writing", "expand", "custom"})


def _categorize_actions(by_action: dict[str, int]) -> tuple[list[str], list[str]]:
    light = [a for a in by_action if a in _LIGHT_EDIT_ACTIONS and by_action[a] > 0]
    subst = [a for a in by_action if a in _SUBSTANTIVE_ACTIONS and by_action[a] > 0]
    return light, subst


def _render_publisher_template(
    *,
    template: str,
    lang: str,
    fmt: str,
    title: str,
    venue: str,
    applied: list[Proposal],
    props: list[Proposal],
    summary: dict,
    by_action: dict[str, int],
    models_seen: list[str],
    protected_applied_count: int,
    protected_by_flag: dict[str, int],
    human_edited_count: int,
    generated_at: str,
) -> tuple[str, str]:
    """根据出版商模板渲染声明正文与标题；绝不编造未采纳的模型或用途。"""
    light_keys, subst_keys = _categorize_actions(by_action)
    light_zh = "、".join(f"{ACTION_LABELS[a]}（{by_action[a]} 条）" for a in light_keys) or "无"
    subst_zh = "、".join(f"{ACTION_LABELS[a]}（{by_action[a]} 条）" for a in subst_keys) or "无"
    light_en = ", ".join(f"{ACTION_LABELS_EN[a]} ({by_action[a]})" for a in light_keys) or "none"
    subst_en = ", ".join(f"{ACTION_LABELS_EN[a]} ({by_action[a]})" for a in subst_keys) or "none"
    model_str_zh = "、".join(models_seen) if models_seen else "无（未采纳 AI 提案）"
    model_str_en = ", ".join(models_seen) if models_seen else "none (no AI proposals accepted)"
    used = bool(applied)

    placement_map = {
        "ieee": ("建议落位：Acknowledgments（语言润色与编辑）及 Methodology（如含内容/图表生成）", "Placement: Acknowledgments (language editing) and Methodology (if substantive generation occurred)."),
        "acm": ("建议落位：Acknowledgments / 独立 AI Usage Disclosure 小节（遵循 ACM Policy on Authorship）", "Placement: Acknowledgments or a dedicated AI Usage Disclosure section (ACM Policy on Authorship)."),
        "elsevier": ("建议落位：References 之前的独立小节「Declaration of Generative AI and AI-assisted technologies in the writing process」", "Placement: Dedicated section immediately before References."),
        "springer": ("建议落位：Methods 或 Acknowledgments（遵循 Springer Nature AI 政策）", "Placement: Methods or Acknowledgments (Springer Nature policy)."),
        "neurips": ("建议落位：NeurIPS Paper Checklist（LLM Disclosure 条目）", "Placement: NeurIPS Paper Checklist (LLM disclosure question)."),
        "cn_thesis": ("建议落位：学位论文致谢后或独创性声明附页《人工智能辅助说明》", "Placement: Appendix / after Acknowledgments as AI Assistance Statement for thesis."),
    }
    place_zh, place_en = placement_map[template]

    if template == "ieee":
        heading = "IEEE 人工智能使用披露声明（Acknowledgments / Methodology）" if lang == "zh" else "IEEE Disclosure on the Use of AI-Generated Content"
        if not used:
            body = (
                "经 Paper Studio 提案台账核验，本稿件未采纳任何 AI 生成的文本润色、写作或图表内容。"
                "全部内容均由作者独立撰写并核验。"
                if lang == "zh"
                else "Verified against the Paper Studio proposal audit log, no AI-generated text, figures, or language-editing proposals were accepted in this manuscript. All content was written and verified independently by the authors."
            )
        else:
            body = (
                f"依据 IEEE 出版规范，作者披露本稿件在 Paper Studio 审阅流程中使用了 AI 工具（实际采纳模型：{model_str_zh}）。"
                f"按用途区分：① 语言润色与轻量编辑：{light_zh}（建议置于 Acknowledgments）；"
                f"② 文本/内容生成与扩展：{subst_zh}（建议置于 Methodology 并在对应段落明确标注）。"
                f"累计生成 {len(props)} 条提案，经作者逐条审阅后采纳 {len(applied)} 条（其中二次人工改写 {human_edited_count} 条，"
                f"受保护要素复核 {protected_applied_count} 条）。作者对全部学术内容承担完全责任。"
                if lang == "zh"
                else f"In accordance with IEEE policy, the authors disclose the use of AI tools ({model_str_en}) via Paper Studio's human-in-the-loop proposal workflow. "
                f"Usage breakdown: (1) Language polishing / lightweight editing: {light_en} (disclose in Acknowledgments); "
                f"(2) Text/content drafting or expansion: {subst_en} (disclose in Methodology with section-level attribution). "
                f"Out of {len(props)} logged proposals, {len(applied)} were accepted after human review ({human_edited_count} human-edited prior to acceptance; "
                f"{protected_applied_count} protected-element reviews completed). The authors assume full responsibility for the final content."
            )
    elif template == "acm":
        heading = "ACM 作者署名与 AI 使用披露声明" if lang == "zh" else "ACM Policy on Authorship — AI Usage Disclosure"
        if not used:
            body = (
                "遵循 ACM Policy on Authorship，经 Paper Studio 台账核验，本稿件未采纳任何 AI 生成的轻量编辑或实质性内容。"
                "AI 工具未列为作者，全部学术责任由署名作者承担。"
                if lang == "zh"
                else "Per the ACM Policy on Authorship, the Paper Studio audit log confirms that no AI-generated lightweight edits or substantive content were accepted into this work. No AI tool is listed as an author, and the human authors take full responsibility for all content."
            )
        else:
            body = (
                f"遵循 ACM Policy on Authorship，AI 工具不具备作者署名资格，仅作为作者监管下的辅助工具（实际采纳模型：{model_str_zh}）。"
                f"轻量语言编辑：{light_zh}；实质性内容生成/扩写：{subst_zh}。"
                f"全部 {len(applied)} 条已采纳提案（共 {len(props)} 条，人工二次编辑 {human_edited_count} 条）均经作者逐条审阅并显式确认；"
                "署名作者对稿件的准确性、原创性与学术诚信承担全部责任。"
                if lang == "zh"
                else f"Per the ACM Policy on Authorship, AI systems do not meet authorship criteria. During preparation, the authors used AI assistance ({model_str_en}) under human oversight via Paper Studio: "
                f"lightweight editing ({light_en}); substantive drafting/expansion ({subst_en}). "
                f"All {len(applied)} accepted proposals (out of {len(props)}; {human_edited_count} human-edited) were explicitly reviewed and approved by the authors, who retain full responsibility for accuracy, originality, and integrity."
            )
    elif template == "elsevier":
        heading = "Declaration of Generative AI and AI-assisted technologies in the writing process"
        if not used:
            body = (
                "在撰写本稿件期间，作者未采纳任何生成式 AI 或 AI 辅助工具生成的修改提案（经 Paper Studio 提案审计台账核验：已采纳 0 条）。作者对本出版物内容承担全部责任。"
                if lang == "zh"
                else "During the preparation of this work the author(s) did not accept any output from generative AI or AI-assisted technologies into the manuscript (verified against the Paper Studio proposal audit log: 0 accepted proposals). The author(s) take(s) full responsibility for the content of the publication."
            )
        else:
            purpose_en = "; ".join(p for p in (f"language editing: {light_en}" if light_keys else "", f"drafting/expansion: {subst_en}" if subst_keys else "") if p)
            purpose_zh = "；".join(p for p in (f"语言编辑：{light_zh}" if light_keys else "", f"撰写/扩写：{subst_zh}" if subst_keys else "") if p)
            body = (
                f"在撰写本稿件期间，作者使用了 {model_str_zh}（通过 Paper Studio 提案审阅流程）以辅助{purpose_zh}。"
                f"在使用上述工具后（累计生成 {len(props)} 条提案，有效采纳 {len(applied)} 条，人工二次编辑 {human_edited_count} 条），"
                "作者已根据需要对内容进行了完整审阅与修改，并对本出版物内容承担全部责任。"
                if lang == "zh"
                else f"During the preparation of this work the author(s) used {model_str_en} via Paper Studio in order to assist with {purpose_en}. "
                f"After using this tool/service ({len(applied)} accepted out of {len(props)} proposals; {human_edited_count} further edited by humans), "
                "the author(s) reviewed and edited the content as needed and take(s) full responsibility for the content of the publication."
            )
    elif template == "springer":
        heading = "Springer Nature 人工智能使用披露（Methods / Acknowledgments）" if lang == "zh" else "Springer Nature AI Usage Disclosure"
        if not used:
            body = (
                "依据 Springer Nature 编辑政策，AI 工具不符合署名作者标准。经 Paper Studio 台账核验，本稿件未采纳任何 AI 辅助修改提案，全部内容由作者独立完成并负责。"
                if lang == "zh"
                else "In line with Springer Nature editorial policy, AI tools do not meet authorship criteria. Verified via the Paper Studio proposal log, no AI-generated proposals were accepted in this manuscript."
            )
        else:
            body = (
                f"依据 Springer Nature 政策，大型语言模型/AI 工具不满足作者署名条件。作者仅在稿件制备阶段将 AI 工具（{model_str_zh}）用于受控辅助："
                f"语言编辑类 {light_zh}，内容生成类 {subst_zh}。台账共记录 {len(props)} 条提案，作者审阅采纳 {len(applied)} 条"
                f"（人工改写 {human_edited_count} 条，受保护项复核 {protected_applied_count} 条）。作者已完整核验全部文本、数据与引用并承担最终责任。"
                if lang == "zh"
                else f"In accordance with Springer Nature policy, AI tools do not satisfy authorship criteria. The authors used {model_str_en} solely as controlled assistance via Paper Studio: "
                f"copyediting/polishing ({light_en}); drafting/expansion ({subst_en}). "
                f"Of {len(props)} proposals logged, {len(applied)} were accepted after human verification ({human_edited_count} edited by authors; {protected_applied_count} protected-element warnings explicitly reviewed). "
                "The authors take full accountability for the manuscript."
            )
    elif template == "neurips":
        heading = "NeurIPS Paper Checklist — LLM Disclosure"
        if not used:
            body = (
                "1. 本研究/写作是否采纳了 LLM 输出？[No]\n"
                f"2. 台账核验摘要：Paper Studio 记录提案 {len(props)} 条，已采纳 0 条，使用模型：无。\n"
                "3. 核验与责任：全部论证、实验与表述均由作者独立完成并承担完全责任。"
                if lang == "zh"
                else "1. Were any LLMs used and accepted into this manuscript? [No]\n"
                f"2. Audit log summary: Paper Studio logged {len(props)} proposals (0 accepted; models used: none).\n"
                "3. Verification & responsibility: All claims, experiments, and text were authored and verified independently by the authors."
            )
        else:
            body = (
                "1. 本研究/写作是否采纳了 LLM 输出？[Yes]\n"
                f"2. 涉及模型与用途范围：模型={model_str_zh}；语言编辑={light_zh}；撰写/扩写={subst_zh}。\n"
                f"3. 人工审核与责任：共 {len(props)} 条提案，人工审阅采纳 {len(applied)} 条（二次人工改写 {human_edited_count} 条，"
                f"受保护要素复核 {protected_applied_count} 条）；作者对全部最终内容负责。"
                if lang == "zh"
                else "1. Were any LLMs used and accepted into this manuscript? [Yes]\n"
                f"2. Models & scope: models={model_str_en}; editing={light_en}; drafting/expansion={subst_en}.\n"
                f"3. Human review & responsibility: {len(applied)} / {len(props)} proposals accepted after human review "
                f"({human_edited_count} human-edited; {protected_applied_count} protected-element checks confirmed). "
                "The authors remain fully responsible for the final content."
            )
    else:  # cn_thesis
        heading = "学位论文《人工智能辅助说明》" if lang == "zh" else "Thesis AI Assistance Statement"
        if not used:
            body = (
                "本人郑重声明：经 Paper Studio 论文写作审计台账核验，本学位论文在撰写与修改过程中未采纳任何人工智能生成的文本或修改提案"
                f"（台账累计记录 {len(props)} 条，有效采纳 0 条）。论文全部研究内容、实验数据、分析结论及文字表述均由本人独立完成，严格遵守学术规范与科研诚信要求。"
                if lang == "zh"
                else "Verified against the Paper Studio proposal audit log, no AI-generated text or revision proposals were accepted into this thesis (0 accepted proposals). All research, data, analysis, and text were completed independently by the author."
            )
        else:
            body = (
                f"本学位论文在撰写与修订过程中，在导师指导与作者人工全程审阅下，通过 Paper Studio 使用了以下人工智能辅助工具（实际采纳模型：{model_str_zh}）。"
                f"一、辅助范围：语言润色与规范表达（{light_zh}）；内容扩写/撰写辅助（{subst_zh}）。"
                f"二、人工核验统计：台账累计生成提案 {len(props)} 条，经本人逐条审核后有效采纳 {len(applied)} 条"
                f"（二次人工修改 {human_edited_count} 条，受保护要素复核 {protected_applied_count} 条，拒绝 {summary['rejected_count']} 条，撤销 {summary['undone_count']} 条）。"
                "三、学术诚信承诺：AI 从未自动覆盖正文，所有核心观点、研究设计、实验结果及引用文献均由本人核验确认并承担全部学术责任。"
                if lang == "zh"
                else f"During preparation of this thesis, under human oversight via Paper Studio, the author used AI tools ({model_str_en}) strictly for: "
                f"language refinement ({light_en}) and drafting/expansion assistance ({subst_en}). "
                f"Audit statistics: {len(applied)} accepted out of {len(props)} proposals ({human_edited_count} human-edited; "
                f"{protected_applied_count} protected-element reviews; {summary['rejected_count']} rejected; {summary['undone_count']} undone). "
                "The author verified all arguments, data, and citations and bears full academic integrity responsibility."
            )

    place = place_zh if lang == "zh" else place_en
    if fmt == "markdown":
        lines = [f"## {heading}", ""]
        if title:
            lines.append(f"- **{'稿件题目' if lang == 'zh' else 'Manuscript'}**：{title}" if lang == "zh" else f"- **Manuscript**: {title}")
        if venue:
            lines.append(f"- **{'目标期刊/会议' if lang == 'zh' else 'Target Venue'}**：{venue}" if lang == "zh" else f"- **Target Venue**: {venue}")
        lines.append(f"- **{'核验时间（UTC）' if lang == 'zh' else 'Audit Timestamp (UTC)'}**：{generated_at}" if lang == "zh" else f"- **Audit Timestamp (UTC)**: {generated_at}")
        lines.append(f"- **{'有效采纳 AI 提案' if lang == 'zh' else 'Accepted AI Proposals'}**：{len(applied)} / {len(props)}" if lang == "zh" else f"- **Accepted AI Proposals**: {len(applied)} / {len(props)}")
        if models_seen:
            lines.append(f"- **{'实际使用模型' if lang == 'zh' else 'Models Recorded'}**：{model_str_zh}" if lang == "zh" else f"- **Models Recorded**: {model_str_en}")
        lines.append(f"- **{place}**")
        lines.extend(["", body, ""])
        return "\n".join(lines), heading
    meta_note = (
        f"% Generated by Paper Studio (template={template}) on {generated_at} "
        f"(applied={len(applied)}, total={len(props)})\n"
        f"% {_escape_latex(place)}\n"
    )
    return meta_note + f"\\section*{{{_escape_latex(heading)}}}\n" + _escape_latex(body) + "\n", heading


def build_disclosure(
    project_dir: str,
    pid: str,
    *,
    title: str = "",
    venue: str = "",
    lang: str = "zh",
    fmt: str = "markdown",
    template: str = "generic",
) -> dict:
    """基于 `.studio/paper-proposals/<pid>.jsonl` 生成确定性 AI 使用披露声明或 AI Usage Card JSON。

    红线：只读、零模型调用、零虚构、不输出个人邮箱等 PII；仅依据真实落盘台账汇总。
    """
    if lang not in ("zh", "en"):
        raise kind_error("validation", f"不支持的语言：{lang}（仅支持 zh / en）", detail=lang)
    if fmt not in ("markdown", "latex", "ai_card_json"):
        raise kind_error("validation", f"不支持的格式：{fmt}（仅支持 markdown / latex / ai_card_json）", detail=fmt)
    if template not in DISCLOSURE_TEMPLATES:
        raise kind_error(
            "validation",
            f"不支持的披露模板：{template}（支持：{' / '.join(DISCLOSURE_TEMPLATES)}）",
            detail=template,
        )

    # AI 披露台账严格排除人工协作者建议（origin == 'human'），防止导师/协作者审改被误计为 AI 生成
    props = [p for p in load(project_dir, pid) if p.origin != "human"]
    by_status: dict[str, int] = {}
    total_by_action: dict[str, int] = {}
    for p in props:
        by_status[p.status] = by_status.get(p.status, 0) + 1
        total_by_action[p.action] = total_by_action.get(p.action, 0) + 1

    applied = [p for p in props if p.status == "applied"]
    by_action: dict[str, int] = {}
    protected_by_flag: dict[str, int] = {}
    human_edited_count = 0
    protected_applied_count = 0
    models_seen: list[str] = []
    files_seen: list[str] = []
    timestamps: list[float] = []
    reviewer_tokens: list[str] = []

    for p in applied:
        by_action[p.action] = by_action.get(p.action, 0) + 1
        if p.applied_text is not None and p.applied_text.strip() != p.suggested_text.strip():
            human_edited_count += 1
        if p.protection_flags:
            protected_applied_count += 1
            for flag in p.protection_flags:
                protected_by_flag[flag] = protected_by_flag.get(flag, 0) + 1
        m = (p.model or "").strip()
        if m and m not in models_seen:
            models_seen.append(m)
        fn = (p.anchor.file or "").strip()
        if fn and fn not in files_seen:
            files_seen.append(fn)
        who = (p.applied_by or p.created_by or "").strip()
        if who and who not in reviewer_tokens:
            reviewer_tokens.append(who)
        ts = p.applied_at or p.updated_at or p.created_at
        if ts:
            timestamps.append(float(ts))

    time_range = None
    if timestamps:
        time_range = {"start": _iso_date(min(timestamps)), "end": _iso_date(max(timestamps))}

    generated_at = datetime.now(tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    summary = {
        "used_ai": len(applied) > 0,
        "total_proposals": len(props),
        "applied_count": len(applied),
        "human_edited_count": human_edited_count,
        "rejected_count": by_status.get("rejected", 0),
        "undone_count": by_status.get("undone", 0),
        "pending_count": by_status.get("pending", 0),
        "protected_applied_count": protected_applied_count,
        "protected_by_flag": protected_by_flag,
        "by_action": by_action,
        "models": models_seen,
        "files": files_seen,
        "time_range": time_range,
        "generated_at": generated_at,
    }

    if fmt == "ai_card_json":
        actions_breakdown = {
            act: {"accepted": by_action.get(act, 0), "total": total_by_action.get(act, 0)}
            for act in sorted(set(total_by_action) | set(by_action))
        }
        card = {
            "schema": "paper-studio/ai-usage-card@1",
            "standard_reference": "https://ai-cards.org",
            "template": template,
            "lang": lang,
            "generated_at": generated_at,
            "paper": {
                "project_id": pid,
                "title": title,
                "venue": venue,
            },
            "used_ai": len(applied) > 0,
            "models": models_seen,
            "files_touched": files_seen,
            "time_range": time_range,
            "proposals": {
                "total": len(props),
                "accepted": len(applied),
                "human_edited": human_edited_count,
                "rejected": by_status.get("rejected", 0),
                "undone": by_status.get("undone", 0),
                "pending": by_status.get("pending", 0),
                "stale": by_status.get("stale", 0),
                "failed": by_status.get("failed", 0),
            },
            "actions": actions_breakdown,
            "protection_audit": {
                "protected_accepted_count": protected_applied_count,
                "by_flag": protected_by_flag,
                "zero_silent_overwrite": True,
            },
            "review_attribution": {
                "human_reviewed": len(applied) > 0,
                "reviewer_count": len(reviewer_tokens),
                "reviewers": [f"reviewer-{i + 1}" for i in range(len(reviewer_tokens))],
            },
        }
        content = json.dumps(card, ensure_ascii=False, indent=2) + "\n"
        return {
            "lang": lang,
            "format": fmt,
            "template": template,
            "filename": f"ai-usage-card-{template}.json",
            "summary": summary,
            "card": card,
            "content": content,
        }

    if template != "generic":
        content, _heading = _render_publisher_template(
            template=template,
            lang=lang,
            fmt=fmt,
            title=title,
            venue=venue,
            applied=applied,
            props=props,
            summary=summary,
            by_action=by_action,
            models_seen=models_seen,
            protected_applied_count=protected_applied_count,
            protected_by_flag=protected_by_flag,
            human_edited_count=human_edited_count,
            generated_at=generated_at,
        )
        ext = "tex" if fmt == "latex" else "md"
        return {
            "lang": lang,
            "format": fmt,
            "template": template,
            "filename": f"ai-disclosure-{template}-{lang}.{ext}",
            "summary": summary,
            "content": content,
        }

    action_order = (
        "polish",
        "academic",
        "condense",
        "expand",
        "deai",
        "writing",
        "translate_en",
        "translate_zh",
        "custom",
    )
    if lang == "zh":
        action_parts = [f"{ACTION_LABELS[a]}（{by_action[a]} 条）" for a in action_order if by_action.get(a)]
        model_str = "、".join(models_seen) if models_seen else "未记录模型名称"
        flag_parts = [f"{PROTECTION_LABELS.get(k, k)} {v} 次" for k, v in protected_by_flag.items()]
        if not applied:
            statement = (
                "经 Paper Studio 平台提案审计台账核验，本稿件正文未采纳任何 AI 生成的修改或写作提案。"
                f"（台账累计记录提案 {len(props)} 条，其中有效采纳 0 条，已拒绝 {summary['rejected_count']} 条，"
                f"已撤销 {summary['undone_count']} 条。）稿件全部学术观点、实验数据与正文表述均由作者独立完成并承担全部学术责任。"
            )
        else:
            date_clause = (
                f"在 {time_range['start']} 至 {time_range['end']}（UTC）期间，"
                if time_range and time_range["start"] != time_range["end"]
                else (f"于 {time_range['start']}（UTC），" if time_range else "")
            )
            prot_clause = (
                f"其中涉及受保护要素变更的 {protected_applied_count} 条提案（{'；'.join(flag_parts)}）"
                "均触发了平台自动保护提示，并经作者逐条显式复核确认。"
                if protected_applied_count
                else "所有已采纳提案均未触发数值、单位、公式或引用键变更告警。"
            )
            statement = (
                f"{date_clause}作者在稿件撰写与修订过程中借助 Paper Studio 的「提案-确认」辅助流程使用了 AI 工具"
                f"（记录模型：{model_str}），具体用途限于{'、'.join(action_parts)}。"
                f"平台台账累计生成提案 {len(props)} 条，经作者人工逐条审阅后最终有效采纳 {len(applied)} 条"
                f"（其中 {human_edited_count} 条经作者二次人工改写后采纳；另拒绝 {summary['rejected_count']} 条、"
                f"撤销 {summary['undone_count']} 条）。{prot_clause}"
                "平台 AI 从未静默覆盖正文；全部研究设计、实验结果、逻辑论证与最终定稿均由作者核验并承担完整学术责任。"
            )
        if fmt == "markdown":
            lines = ["## 人工智能使用声明（AI Usage Disclosure）", ""]
            if title:
                lines.append(f"- **稿件题目**：{title}")
            if venue:
                lines.append(f"- **目标期刊/会议**：{venue}")
            lines.append(f"- **核验时间（UTC）**：{generated_at}")
            lines.append(f"- **有效采纳 AI 提案**：{len(applied)} / {len(props)} 条（人工二次编辑 {human_edited_count} 条）")
            if models_seen:
                lines.append(f"- **涉及模型**：{model_str}")
            lines.extend(["", statement, ""])
            content = "\n".join(lines)
        else:
            meta_note = f"% Generated by Paper Studio on {generated_at} (applied={len(applied)}, total={len(props)})\n"
            content = (
                meta_note
                + "\\section*{人工智能使用声明}\n"
                + _escape_latex(statement)
                + "\n"
            )
    else:
        action_parts = [f"{ACTION_LABELS_EN[a]} ({by_action[a]})" for a in action_order if by_action.get(a)]
        model_str = ", ".join(models_seen) if models_seen else "unspecified model"
        flag_parts = [f"{PROTECTION_LABELS_EN.get(k, k)} ({v})" for k, v in protected_by_flag.items()]
        if not applied:
            statement = (
                "Verified against the Paper Studio proposal audit log, no AI-generated revision or drafting "
                f"proposals were accepted into this manuscript (total logged proposals: {len(props)}; "
                f"accepted: 0; rejected: {summary['rejected_count']}; undone: {summary['undone_count']}). "
                "All research ideas, data, analysis, and text were authored independently by the authors, "
                "who take full responsibility for the content of the manuscript."
            )
        else:
            date_clause = (
                f"Between {time_range['start']} and {time_range['end']} (UTC), "
                if time_range and time_range["start"] != time_range["end"]
                else (f"On {time_range['start']} (UTC), " if time_range else "")
            )
            prot_clause = (
                f"Of the accepted proposals, {protected_applied_count} triggered automated protection warnings "
                f"({', '.join(flag_parts)}) and were explicitly reviewed and confirmed by the authors. "
                if protected_applied_count
                else "None of the accepted proposals triggered protection warnings for numbers, units, formulas, or citations. "
            )
            statement = (
                f"{date_clause}the authors used AI-assisted editing tools ({model_str}) through Paper Studio's "
                f"proposal-confirmation workflow strictly for {', '.join(action_parts)}. "
                f"Out of {len(props)} generated proposals, {len(applied)} were accepted after human review "
                f"({human_edited_count} further edited by the authors prior to acceptance; "
                f"{summary['rejected_count']} rejected; {summary['undone_count']} undone). "
                f"{prot_clause}"
                "No AI output was applied silently without explicit human confirmation. The authors reviewed, "
                "verified, and take full responsibility for all scientific claims, data, and final text."
            )
        if fmt == "markdown":
            lines = ["## AI Usage Disclosure", ""]
            if title:
                lines.append(f"- **Manuscript**: {title}")
            if venue:
                lines.append(f"- **Target Venue**: {venue}")
            lines.append(f"- **Audit Timestamp (UTC)**: {generated_at}")
            lines.append(
                f"- **Accepted AI Proposals**: {len(applied)} / {len(props)} "
                f"(human-edited before acceptance: {human_edited_count})"
            )
            if models_seen:
                lines.append(f"- **Models Recorded**: {model_str}")
            lines.extend(["", statement, ""])
            content = "\n".join(lines)
        else:
            meta_note = f"% Generated by Paper Studio on {generated_at} (applied={len(applied)}, total={len(props)})\n"
            content = (
                meta_note
                + "\\section*{AI Usage Disclosure}\n"
                + _escape_latex(statement)
                + "\n"
            )

    ext = "tex" if fmt == "latex" else "md"
    filename = f"ai-disclosure-{lang}.{ext}"
    return {
        "lang": lang,
        "format": fmt,
        "template": template,
        "filename": filename,
        "summary": summary,
        "content": content,
    }
