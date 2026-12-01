# -*- coding: utf-8 -*-
"""审稿回复信导出模块：将 rebuttal 条目导出为 docx / tex / md 格式。"""

from __future__ import annotations

import io
import re
from datetime import UTC, datetime

FORMATS = ("docx", "md", "tex")
_CATEGORY_ZH = {"major": "重大", "minor": "次要", "editorial": "编辑性", "general": "一般"}

_TEX_ESCAPES = {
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
}
_TEX_RE = re.compile("|".join(re.escape(k) for k in _TEX_ESCAPES))


def _location_desc(it: dict) -> str:
    loc = it.get("location") or {}
    bits = []
    if loc.get("file"):
        bits.append(str(loc["file"]) + (f" 第 {loc['line']} 行" if loc.get("line") else ""))
    if loc.get("section"):
        bits.append(f"章节「{loc['section']}」")
    if loc.get("label"):
        bits.append(f"标记 {loc['label']}")
    return "；".join(bits)


def _anchor_desc(it: dict) -> str:
    """工程锚点摘要行（导出用）：关联批注数 + 版本快照标识；无锚点返回空串。"""
    bits = []
    ids = it.get("comment_ids") or []
    if ids:
        bits.append(f"关联批注 {len(ids)} 条（{', '.join('#' + c for c in ids[:3])}{'…' if len(ids) > 3 else ''}）")
    snap = it.get("snapshot")
    if snap:
        ident = snap.get("vid") or str(snap.get("sha") or "")[:12]
        bits.append(f"快照 {snap['type']} {ident}")
    return "；".join(bits)


def _group_by_reviewer(items: list[dict]) -> list[tuple[str, list[dict]]]:
    """保持出现顺序，按审稿人聚合条目（同名审稿人不相邻也归并到首次出现的组）。"""
    out: list[tuple[str, list[dict]]] = []
    idx: dict[str, int] = {}
    for it in items:
        r = it.get("reviewer") or "Reviewer 1"
        if r not in idx:
            idx[r] = len(out)
            out.append((r, []))
        out[idx[r]][1].append(it)
    return out


def _has_exportable(items: list[dict]) -> bool:
    return bool(
        items
        and any((it.get("response") or "").strip() or (it.get("edits_summary") or "").strip() for it in items)
    )


def _export_docx(project: dict, items: list[dict], round_no: int = 1) -> bytes:
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt

    font_name = "宋体"

    def _font(run, size: float, bold: bool = False, italic: bool = False):
        run.font.name = font_name
        run.font.size = Pt(size)
        run.font.bold = bold
        run.font.italic = italic
        run._element.rPr.rFonts.set(qn("w:eastAsia"), font_name)

    def _para(doc, text: str, size: float = 12, bold: bool = False, italic: bool = False, align=None):
        p = doc.add_paragraph()
        if align is not None:
            p.alignment = align
        _font(p.add_run(text), size, bold, italic)
        return p

    def _cell(cell, text: str, size: float = 10.5):
        cell.text = ""
        lines = text.split("\n") if text else [""]
        _font(cell.paragraphs[0].add_run(lines[0]), size, italic=True)
        for ln in lines[1:]:
            _font(cell.add_paragraph().add_run(ln), size, italic=True)

    def _borders(table):
        tbl_pr = table._tbl.tblPr
        borders = OxmlElement("w:tblBorders")
        for edge in ("top", "left", "bottom", "right"):
            el = OxmlElement(f"w:{edge}")
            el.set(qn("w:val"), "single")
            el.set(qn("w:sz"), "4")
            el.set(qn("w:color"), "808080")
            borders.append(el)
        tbl_pr.append(borders)

    doc = Document()
    doc.styles["Normal"].font.name = font_name
    doc.styles["Normal"].element.rPr.rFonts.set(qn("w:eastAsia"), font_name)

    _para(doc, "Response to Reviewers", 22, True, align=WD_ALIGN_PARAGRAPH.CENTER)
    _para(doc, f"Round {round_no}", 13, True, align=WD_ALIGN_PARAGRAPH.CENTER)
    _para(doc, f"Manuscript: {project.get('title') or '（未命名）'}", 12)
    _para(doc, f"Date: {datetime.now(UTC).strftime('%Y-%m-%d')}", 12)
    _para(
        doc,
        "We sincerely thank the editor and all reviewers for their careful reading and constructive "
        "comments. We have addressed each point below; the reviewers' comments are quoted in italics, "
        "followed by our response.",
        12,
    )
    _para(doc, "", 12)

    for reviewer, its in _group_by_reviewer(items):
        _para(doc, reviewer, 14, True)
        for k, it in enumerate(its, 1):
            _para(doc, f"Comment {k}（{_CATEGORY_ZH.get(it['category'], it['category'])}）", 12, True)
            table = doc.add_table(rows=1, cols=1)
            _borders(table)
            _cell(table.rows[0].cells[0], it["text"])
            _para(doc, "", 8)
            _para(doc, "Response:", 12, True)
            _para(doc, (it.get("response") or "").strip() or "（尚未回复）", 12)
            if (it.get("edits_summary") or "").strip():
                _para(doc, "Changes: " + it["edits_summary"].strip(), 12)
            loc = _location_desc(it)
            if loc:
                _para(doc, f"Location: {loc}", 12)
            anc = _anchor_desc(it)
            if anc:
                _para(doc, f"Refs: {anc}", 12)
            _para(doc, "", 10)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _tex_escape(text: str) -> str:
    # 单遍正则替换，避免 \textbackslash{} 里的 {} 被后续规则二次转义成 \{\}
    norm = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    escaped = _TEX_RE.sub(lambda m: _TEX_ESCAPES[m.group(0)], norm)
    paras = re.split(r"\n{2,}", escaped)
    return "\n\n".join(p.replace("\n", r"\\\relax ") for p in paras)


def _export_tex(project: dict, items: list[dict], round_no: int = 1) -> str:
    out = [
        "% Response Letter — 由研稿 rebuttal 工具生成；仅用 LaTeX 通用环境（quote/itemize），无需额外宏包",
        "\\section*{Response to Reviewers}",
        "",
        f"\\noindent\\textbf{{Round {round_no}}}",
        "",
        "\\noindent\\textbf{Manuscript:} " + _tex_escape(project.get("title") or "（未命名）"),
        "",
        "\\noindent\\textbf{Date:} " + datetime.now(UTC).strftime("%Y-%m-%d"),
        "",
        "\\noindent We sincerely thank the editor and all reviewers for their careful reading and "
        "constructive comments. We have addressed each point below.",
        "",
    ]
    for reviewer, its in _group_by_reviewer(items):
        out.append("\\subsection*{" + _tex_escape(reviewer) + "}")
        out.append("")
        out.append("\\begin{itemize}")
        for k, it in enumerate(its, 1):
            cat = _CATEGORY_ZH.get(it["category"], it["category"])
            out.append("  \\item \\textbf{Comment %d（%s）.}" % (k, _tex_escape(cat)))
            out.append("  \\begin{quote}\\itshape")
            out.append("    " + _tex_escape(it["text"]))
            out.append("  \\end{quote}")
            resp = _tex_escape((it.get("response") or "").strip() or "（尚未回复）")
            out.append("  \\textbf{Response:} " + resp)
            if (it.get("edits_summary") or "").strip():
                out.append("  \\textbf{Changes:} " + _tex_escape(it["edits_summary"].strip()))
            loc = _location_desc(it)
            if loc:
                out.append("  \\textit{Location: " + _tex_escape(loc) + "}")
            anc = _anchor_desc(it)
            if anc:
                out.append("  \\textit{Refs: " + _tex_escape(anc) + "}")
        out.append("\\end{itemize}")
        out.append("")
    return "\n".join(out)


def _export_md(project: dict, items: list[dict], round_no: int = 1) -> str:
    out = [
        "# Response to Reviewers",
        "",
        f"**Round {round_no}**",
        "",
        f"**Manuscript:** {project.get('title') or '（未命名）'}",
        "",
        f"**Date:** {datetime.now(UTC).strftime('%Y-%m-%d')}",
        "",
        "We sincerely thank the editor and all reviewers for their careful reading and constructive "
        "comments. We have addressed each point below.",
        "",
    ]
    for reviewer, its in _group_by_reviewer(items):
        out.append(f"## {reviewer}")
        out.append("")
        for k, it in enumerate(its, 1):
            cat = _CATEGORY_ZH.get(it["category"], it["category"])
            out.append(f"### Comment {k}（{cat}）")
            out.append("")
            out.append("> " + it["text"].replace("\n", "\n> "))
            out.append("")
            out.append("**Response:**")
            out.append("")
            out.append((it.get("response") or "").strip() or "（尚未回复）")
            out.append("")
            if (it.get("edits_summary") or "").strip():
                out.append(f"**Changes:** {it['edits_summary'].strip()}")
                out.append("")
            loc = _location_desc(it)
            if loc:
                out.append(f"*Location: {loc}*")
            anc = _anchor_desc(it)
            if anc:
                out.append(f"*Refs: {anc}*")
                out.append("")
    return "\n".join(out)


def export_letter(project: dict, state: dict, fmt: str) -> bytes:
    """导出 Response Letter 字节流。条目为空，或所有条目既无回复也无修改说明 ⇒ 409。"""
    from app.domain.rebuttal import RebuttalError

    if fmt not in FORMATS:
        raise RebuttalError(f"导出格式必须是 {'/'.join(FORMATS)} 之一")
    items = state.get("items") or []
    if not items:
        raise RebuttalError("暂无审稿意见条目，请先导入审稿意见", status=409, kind="conflict")
    if not _has_exportable(items):
        raise RebuttalError("尚无任何作者回复或修改说明可导出，请先逐条填写回复", status=409, kind="conflict")
    round_no = max(int(state.get("round") or 0), 1)
    if fmt == "docx":
        return _export_docx(project, items, round_no)
    if fmt == "tex":
        return _export_tex(project, items, round_no).encode("utf-8")
    return _export_md(project, items, round_no).encode("utf-8")
