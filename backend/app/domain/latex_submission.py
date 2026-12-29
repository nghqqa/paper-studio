# -*- coding: utf-8 -*-
"""LaTeX 干净投稿打包与大修返修三件套导出：

- strip_tex_comments：安全剥离 % 注释，完整保留 \\% 与 verbatim/lstlisting/minted/Verbatim/comment 环境；
- find_referenced_media_in_texts：解析 \\graphicspath 与 \\includegraphics/\\includesvg/\\overpic，定位实际被引用的插图；
- latest_build_bbl：提取最近编译生成的 .bbl；
- build_submission_package：构造干净投稿 ZIP（支持去注释、带 .bbl、裁剪未引用媒体、50 MB arXiv 预警）；
- build_revision_kit_zip：打包返修三件套（干净终稿 PDF + 修订高亮 Diff PDF + 多格式审稿回复信 + 说明清单）。
"""

from __future__ import annotations

import io
import os
import posixpath
import re
import time
import zipfile
from urllib.parse import quote

from app.domain import latex_build, latex_diff, rebuttal
from app.domain.projects import ProjectError

MEDIA_EXTS = frozenset({".png", ".jpg", ".jpeg", ".pdf", ".eps", ".svg"})
_PRECOMPRESSED_EXTS = frozenset({".png", ".jpg", ".jpeg", ".pdf", ".eps"})
_BUILD_TEMP_EXTS = frozenset({".aux", ".log", ".out", ".toc", ".fls", ".fdb_latexmk"})
ARXIV_WARN_BYTES = 50 * 1024 * 1024

_BEGIN_VERBATIM_RE = re.compile(
    r"\\begin\{(verbatim\*|verbatim|lstlisting|minted|Verbatim)\}"
)
_BEGIN_COMMENT_RE = re.compile(r"\\begin\{comment\}")
_END_COMMENT_RE = re.compile(r"\\end\{comment\}")
_MAGIC_COMMENT_RE = re.compile(r"^[ \t]*%!\s*(?:TEX|BIB)\b", re.IGNORECASE)
_GRAPHICS_PATH_RE = re.compile(r"\\graphicspath\s*\{((?:\s*\{[^{}]*\}\s*)+)\}")
_BRACE_DIR_RE = re.compile(r"\{([^{}]*)\}")
_INC_GFX_RE = re.compile(
    r"\\(?:includegraphics|includesvg|overpic|includepdf|pgfimage)(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}"
)


def _is_build_temp(rel: str) -> bool:
    low = rel.lower()
    if low.endswith(".synctex.gz"):
        return True
    return os.path.splitext(low)[1] in _BUILD_TEMP_EXTS


def _skip_braced_arg(line: str, start: int) -> int:
    """从 start（允许前导空白）跳过一个配平的 {...} 参数并返回结束后的下标；无则返回 start。"""
    n = len(line)
    i = start
    while i < n and line[i] in " \t":
        i += 1
    if i >= n or line[i] != "{":
        return start
    depth = 0
    while i < n:
        ch = line[i]
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def _line_comment_start(line: str) -> int | None:
    """返回首个未转义 % 的下标（跳过 \\verb / \\url{...} / \\href{...} 内的 % 及 \\% 转义）；无则返回 None。"""
    n = len(line)
    i = 0
    while i < n:
        ch = line[i]
        if ch == "\\":
            # \verb*<delim>...<delim> 或 \verb<delim>...<delim>
            if line.startswith("\\verb", i) and (i + 5 < n):
                j = i + 5
                if j < n and line[j] == "*":
                    j += 1
                if j < n and not line[j].isalpha():
                    delim = line[j]
                    end = line.find(delim, j + 1)
                    if end == -1:
                        return None
                    i = end + 1
                    continue
            # \url{...} 或 \href{...}{...} 首参中的 % 不算注释（如 %20 URL 编码）
            for cmd in ("\\url", "\\href"):
                clen = len(cmd)
                if line.startswith(cmd, i) and (i + clen >= n or not line[i + clen].isalpha()):
                    after = _skip_braced_arg(line, i + clen)
                    if after > i + clen:
                        i = after
                        break
            else:
                # 常规转义字符：\% 跳过 2 字符不触发注释；\\ 跳过 2 字符使紧随的 % 仍被识别
                i += 2 if i + 1 < n else 1
                continue
            continue
        if ch == "%":
            return i
        i += 1
    return None


def strip_tex_comments(tex: str) -> str:
    """剥离 .tex 注释行、行内注释与 \\begin{comment}...\\end{comment} 块；
    保留 \\% 转义、\\verb/\\url/\\href 内 %、%!TEX/%!BIB 魔法注释、行尾续行 % 与 verbatim 类环境原文。"""
    out: list[str] = []
    active_env: str | None = None
    in_comment_env = False
    for line in tex.splitlines(keepends=True):
        if active_env is not None:
            out.append(line)
            if re.search(rf"\\end\{{{re.escape(active_env)}\}}", line):
                active_env = None
            continue

        eol = "\r\n" if line.endswith("\r\n") else ("\n" if line.endswith("\n") else "")
        if in_comment_env:
            m_end = _END_COMMENT_RE.search(line)
            if not m_end:
                continue
            in_comment_env = False
            line = line[m_end.end() :]
            if not line.strip():
                continue

        if _MAGIC_COMMENT_RE.match(line):
            out.append(line)
            continue

        # 剥离非注释区的 \begin{comment}...\end{comment} 块（支持同行与跨行）
        while True:
            c_probe = _line_comment_start(line)
            head = line[:c_probe] if c_probe is not None else line
            m_cb = _BEGIN_COMMENT_RE.search(head)
            if not m_cb:
                break
            m_ce = _END_COMMENT_RE.search(line, m_cb.end())
            if m_ce:
                line = line[: m_cb.start()] + line[m_ce.end() :]
                continue
            before = line[: m_cb.start()]
            in_comment_env = True
            line = (before.rstrip(" \t") + eol) if before.strip() else ""
            break
        if not line:
            continue

        c_idx = _line_comment_start(line)
        if c_idx is not None:
            code = line[:c_idx]
            comment_body = line[c_idx + 1 :].rstrip("\r\n")
            if not code.strip():
                continue
            # 保留行尾续行 %（裸 % 或紧贴代码无前导空白的 %），同时去除注释文本
            if not comment_body.strip() or not code[-1].isspace():
                kept = code + "%" + eol
            else:
                kept = code.rstrip(" \t") + eol
        else:
            kept = line

        out.append(kept)
        m = _BEGIN_VERBATIM_RE.search(kept)
        if m:
            env = m.group(1)
            if not re.search(rf"\\end\{{{re.escape(env)}\}}", kept[m.end() :]):
                active_env = env
    return "".join(out)


def find_referenced_media_in_texts(tex_map: dict[str, str], all_rels: set[str]) -> set[str]:
    """根据已剥离注释的 .tex 源码字典 {rel: clean_text} 找出实际引用的媒体文件集合。"""
    media_rels = {rel for rel in all_rels if os.path.splitext(rel)[1].lower() in MEDIA_EXTS}
    if not media_rels:
        return set()

    search_dirs: list[str] = [""]
    for clean_tex in tex_map.values():
        for gm in _GRAPHICS_PATH_RE.finditer(clean_tex):
            for dm in _BRACE_DIR_RE.finditer(gm.group(1)):
                d = dm.group(1).strip().replace("\\", "/").strip("/")
                if d and d not in search_dirs:
                    search_dirs.append(d)

    referenced: set[str] = set()
    for tex_rel, clean_tex in tex_map.items():
        tex_dir = posixpath.dirname(tex_rel)
        dirs = list(search_dirs)
        if tex_dir and tex_dir not in dirs:
            dirs.append(tex_dir)
        for im in _INC_GFX_RE.finditer(clean_tex):
            ref = im.group(1).strip().replace("\\", "/")
            if not ref or ref.startswith("{") or "#" in ref:
                continue
            ref = ref.lstrip("./") if ref.startswith("./") else ref
            for base_dir in dirs:
                cand = posixpath.normpath(posixpath.join(base_dir, ref)) if base_dir else posixpath.normpath(ref)
                if cand.startswith("../"):
                    continue
                if cand in media_rels:
                    referenced.add(cand)
                elif not os.path.splitext(cand)[1]:
                    for ext in (".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg"):
                        with_ext = f"{cand}{ext}"
                        if with_ext in media_rels:
                            referenced.add(with_ext)
    return referenced


def latest_build_bbl(project, *, read_bytes: bool = True) -> tuple[str, bytes, int] | None:
    """从最近一次编译产物中提取主文件对应的 .bbl；若不存在则返回 None。read_bytes=False 仅取路径体积。"""
    build = latex_build.latest_build(project, ok_only=True) or latex_build.latest_build(project, ok_only=False)
    if not build:
        return None
    main = build.get("main") or (project.settings.get("latex") or {}).get("main") or "main.tex"
    stem = os.path.splitext(main)[0]
    build_dir = os.path.join(latex_build.builds_dir(project), build["build_id"])
    cands: list[tuple[float, str, int]] = []
    seen_paths: set[str] = set()
    for cand_rel in (f"{stem}.bbl", f"{os.path.basename(stem)}.bbl"):
        p = os.path.join(build_dir, *cand_rel.split("/"))
        rp = os.path.normpath(p)
        if rp in seen_paths:
            continue
        seen_paths.add(rp)
        if os.path.isfile(p):
            size = os.path.getsize(p)
            if size > 0:
                cands.append((os.path.getmtime(p), p, size))
    if not cands:
        return None
    _mtime, best_path, best_size = max(cands, key=lambda x: x[0])
    if not read_bytes:
        return f"{stem}.bbl", b"", best_size
    with open(best_path, "rb") as f:
        data = f.read()
    return f"{stem}.bbl", data, len(data)


def _require_latex(project) -> None:
    if project.settings.get("source_format") != "latex":
        raise ProjectError("仅 LaTeX 工程支持此导出操作", 400)


def build_submission_package(
    project,
    *,
    strip_comments: bool = True,
    include_bbl: bool = True,
    prune_unused_media: bool = True,
    create_zip: bool = True,
) -> dict:
    """构造干净投稿 ZIP 包与完整清单报告（create_zip=False 时跳过二进制全读与 ZIP 压缩，大幅加速预览）。"""
    _require_latex(project)
    source_entries = latex_build.list_source_files(project)
    if not source_entries:
        raise ProjectError("当前 LaTeX 工程没有任何源文件", 404)

    all_rels: set[str] = set()
    sizes_by_rel: dict[str, int] = {}
    tex_raw: dict[str, bytes] = {}
    style_raw: dict[str, bytes] = {}
    other_files: dict[str, bytes] = {}
    for item in source_entries:
        rel = item["path"]
        if _is_build_temp(rel):
            continue
        all_rels.add(rel)
        sizes_by_rel[rel] = int(item.get("size") or 0)
        low = rel.lower()
        if low.endswith(".tex"):
            real = latex_build.resolve_source_path(project, rel)
            with open(real, "rb") as f:
                tex_raw[rel] = f.read()
        elif low.endswith((".cls", ".sty")):
            real = latex_build.resolve_source_path(project, rel)
            with open(real, "rb") as f:
                data = f.read()
            style_raw[rel] = data
            if create_zip:
                other_files[rel] = data
        elif create_zip:
            real = latex_build.resolve_source_path(project, rel)
            with open(real, "rb") as f:
                other_files[rel] = f.read()

    tex_clean_map = {
        rel: strip_tex_comments(data.decode("utf-8", errors="replace"))
        for rel, data in tex_raw.items()
    }
    media_scan_map = {
        **tex_clean_map,
        **{
            rel: strip_tex_comments(data.decode("utf-8", errors="replace"))
            for rel, data in style_raw.items()
        },
    }
    media_rels = {rel for rel in all_rels if os.path.splitext(rel)[1].lower() in MEDIA_EXTS}
    referenced_media = find_referenced_media_in_texts(media_scan_map, all_rels) if prune_unused_media else set(media_rels)

    out_files: dict[str, bytes] = {}
    out_sizes: dict[str, int] = {}
    pruned_media: list[str] = []
    kept_media: list[str] = []
    stripped_tex_count = 0

    for rel in sorted(all_rels):
        if rel in media_rels:
            if prune_unused_media and rel not in referenced_media:
                pruned_media.append(rel)
                continue
            kept_media.append(rel)
            if create_zip:
                out_files[rel] = other_files[rel]
                out_sizes[rel] = len(out_files[rel])
            else:
                out_sizes[rel] = sizes_by_rel[rel]
        elif rel in tex_raw:
            payload = tex_clean_map[rel].encode("utf-8") if strip_comments else tex_raw[rel]
            if strip_comments:
                stripped_tex_count += 1
            if create_zip:
                out_files[rel] = payload
            out_sizes[rel] = len(payload)
        else:
            if create_zip:
                out_files[rel] = other_files[rel]
                out_sizes[rel] = len(out_files[rel])
            else:
                out_sizes[rel] = sizes_by_rel[rel]

    warnings: list[str] = []
    bbl_file: str | None = None
    if include_bbl:
        bbl = latest_build_bbl(project, read_bytes=create_zip)
        if bbl is not None:
            bbl_rel, bbl_bytes, bbl_size = bbl
            if create_zip:
                out_files[bbl_rel] = bbl_bytes
            out_sizes[bbl_rel] = bbl_size
            bbl_file = bbl_rel
        else:
            has_bib_ref = any(
                re.search(r"\\(?:cite|bibliography|addbibresource)\b", txt)
                for txt in tex_clean_map.values()
            )
            if has_bib_ref:
                warnings.append("未找到最新编译生成的 .bbl；若提交至 arXiv，建议先编译一次再打包")

    total_bytes = sum(out_sizes.values())
    if create_zip:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for rel in sorted(out_files.keys()):
                ext = os.path.splitext(rel)[1].lower()
                comp = zipfile.ZIP_STORED if ext in _PRECOMPRESSED_EXTS else zipfile.ZIP_DEFLATED
                zf.writestr(rel, out_files[rel], compress_type=comp)
        zip_bytes = buf.getvalue()
        zip_size_bytes = len(zip_bytes)
    else:
        zip_bytes = b""
        # 未落盘预览按文件尺寸与 ZIP 条目头估算体积，避免为丢弃结果全量读写媒体与压缩
        zip_size_bytes = sum(sz + 96 + len(rel.encode("utf-8")) for rel, sz in out_sizes.items()) + 22
    exceeds = zip_size_bytes > ARXIV_WARN_BYTES or total_bytes > ARXIV_WARN_BYTES
    if exceeds:
        warnings.append("打包体积超过 50 MB（arXiv 常见上限），建议压缩高分辨率位图后重新打包")

    base = re.sub(r"[^A-Za-z0-9._-]+", "-", project.title or project.id).strip("-") or project.id
    return {
        "zip_bytes": zip_bytes,
        "filename": f"{base}-submission.zip",
        "included_files": sorted(out_sizes.keys()),
        "pruned_media": sorted(pruned_media),
        "kept_media": sorted(kept_media),
        "stripped_tex_count": stripped_tex_count,
        "bbl_file": bbl_file,
        "total_bytes": total_bytes,
        "zip_size_bytes": zip_size_bytes,
        "exceeds_arxiv_limit": exceeds,
        "warnings": warnings,
    }


def build_revision_kit_zip(project, *, diff_id: str | None = None) -> tuple[bytes, str]:
    """一键打包返修三件套 ZIP（干净终稿 PDF / latexdiff 高亮 PDF / 多格式回复信 / 说明文件）。"""
    _require_latex(project)
    included: list[str] = []
    notes: list[str] = []
    entries: list[tuple[str, bytes]] = []

    clean_build = latex_build.latest_build(project, ok_only=True)
    if clean_build:
        build_dir = os.path.join(latex_build.builds_dir(project), clean_build["build_id"])
        pdf_path, _gz = latex_build._build_artifact_pair(build_dir, clean_build["main"])
        if pdf_path and os.path.isfile(pdf_path):
            with open(pdf_path, "rb") as f:
                entries.append(("01-manuscript-clean.pdf", f.read()))
            included.append(f"01-manuscript-clean.pdf (build {clean_build['build_id']})")
        else:
            notes.append("01-manuscript-clean.pdf：最近编译记录缺少 PDF 产物")
    else:
        notes.append("01-manuscript-clean.pdf：尚无成功编译的 PDF，请先编译正文")

    picked_diff: dict | None = None
    if diff_id:
        diff_pdf = latex_diff.diff_pdf_path(project, diff_id)
        with open(diff_pdf, "rb") as f:
            entries.append(("02-manuscript-marked-up-diff.pdf", f.read()))
        included.append(f"02-manuscript-marked-up-diff.pdf (diff {diff_id})")
    else:
        for d in latex_diff.list_diffs(project):
            if d.get("status") == "ok":
                picked_diff = d
                break
        if picked_diff is not None:
            try:
                diff_pdf = latex_diff.diff_pdf_path(project, picked_diff["diff_id"])
                with open(diff_pdf, "rb") as f:
                    entries.append(("02-manuscript-marked-up-diff.pdf", f.read()))
                included.append(
                    f"02-manuscript-marked-up-diff.pdf ({picked_diff.get('base_label', '')} -> {picked_diff.get('target_label', '')})"
                )
            except ProjectError:
                notes.append("02-manuscript-marked-up-diff.pdf：Diff PDF 文件不存在")
        else:
            notes.append("02-manuscript-marked-up-diff.pdf：尚未生成已成功的返修版本对比（请在历史面板运行 Diff）")

    project_dict = {"id": project.id, "title": project.title, "dir": project.dir}
    try:
        reb_state = rebuttal.load_state(project.dir)
        items = reb_state.get("items") or []
        if items and rebuttal._has_exportable(items):
            for fmt in ("md", "tex", "docx"):
                content = rebuttal.export_letter(project_dict, reb_state, fmt)
                arcname = f"03-response-letter.{fmt}"
                entries.append((arcname, content))
                included.append(f"{arcname} (round {max(int(reb_state.get('round') or 0), 1)})")
        else:
            notes.append("03-response-letter.*：审稿回复信暂无已撰写内容")
    except rebuttal.RebuttalError as exc:
        notes.append(f"03-response-letter.*：{exc}")

    if not entries:
        raise ProjectError("当前工程尚无已编译 PDF、返修对比 PDF 或可导出的审稿回复信，无法生成返修包", 409)

    readme_lines = [
        f"Paper Studio Revision Kit - {project.title or project.id}",
        f"Generated: {time.strftime('%Y-%m-%d %H:%M:%S')}",
        "",
        "Included files:",
        *[f"  - {line}" for line in included],
    ]
    if notes:
        readme_lines.extend(["", "Skipped / Missing items:", *[f"  - {line}" for line in notes]])
    entries.append(("README-revision-kit.txt", ("\n".join(readme_lines) + "\n").encode("utf-8")))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            zf.writestr(name, data)

    base = re.sub(r"[^A-Za-z0-9._-]+", "-", project.title or project.id).strip("-") or project.id
    return buf.getvalue(), quote(f"{base}-revision-kit.zip")
