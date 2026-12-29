# -*- coding: utf-8 -*-
"""工程文件面板三操作（v0.4.2）：新建文本文件 / 上传单文件 / 上传 ZIP 合并入包 / 整包下载。

安全口径：
- 全部经 latex_build.resolve_source_path（穿越/绝对路径/内部目录/符号链接越界一律 400）；
- 扩展名白名单 = 文本可编辑族（LATEX_TEXT_EXTS）+ 预览资源族（图片/PDF/EPS）；
- 上传单文件默认拒绝覆盖已有文件（overwrite 显式开启才覆盖），≤25MB；
- ZIP 合并与导入同规拒绝（穿越/绝对路径/符号链接/加密条目/嵌套归档/超限/平台保留名），
  已存在文件与平台内部目录一律「跳过并报告」，绝不静默覆盖。
"""
from __future__ import annotations

import contextlib
import io
import os
import re
import zipfile

from app import atomic, config
from app.domain import latex_build
from app.domain.latex_import import (
    ARCHIVE_EXTS,
    JUNK_DIRS,
    JUNK_FILES,
    read_zip_member_bounded,
)
from app.domain.projects import LATEX_TEXT_EXTS, ProjectError

BINARY_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".pdf", ".eps", ".tif", ".tiff")
UPLOAD_MAX_BYTES = 25 * 1024 * 1024
ZIP_MERGE_MAX_TOTAL = config.IMPORT_MAX_TOTAL_MB * 1024 * 1024


def ext_allowed(name: str) -> bool:
    low = name.lower()
    return low.endswith(LATEX_TEXT_EXTS + BINARY_EXTS)


def create_text_file(project, rel: str, content: str = "") -> str:
    p = latex_build.resolve_source_path(project, rel)
    lock_name = latex_build._source_file_lock_name(project, p)
    with atomic.studio_lock(project.dir, lock_name):
        if os.path.exists(p):
            raise ProjectError(f"已存在同名文件：{rel}", 409)
        ext = os.path.splitext(p)[1].lower()
        if ext not in LATEX_TEXT_EXTS:
            raise ProjectError(f"新建仅支持文本类型（{', '.join(LATEX_TEXT_EXTS)}）", 415)
        atomic.write_text(p, content, newline="")
    return rel


def upload_file(project, rel: str, data: bytes, overwrite: bool = False) -> str:
    p = latex_build.resolve_source_path(project, rel)
    if len(data) > UPLOAD_MAX_BYTES:
        raise ProjectError("单个文件超过 25MB 上限", 413)
    low = rel.lower()
    if not low.endswith(BINARY_EXTS) and not low.endswith(LATEX_TEXT_EXTS):
        raise ProjectError(f"不支持的文件类型：{rel}", 415)
    text: str | None = None
    if not low.endswith(BINARY_EXTS):
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError as e:
            raise ProjectError("文本文件必须是 UTF-8 编码", 422) from e
    lock_name = latex_build._source_file_lock_name(project, p)
    with atomic.studio_lock(project.dir, lock_name):
        if os.path.exists(p) and not overwrite:
            raise ProjectError(f"已存在同名文件：{rel}（重传同名请先在编辑器中修改，或更换文件名）", 409)
        if text is None:
            atomic.write_bytes(p, data)
        else:
            atomic.write_text(p, text, newline="")
    return rel


def merge_zip(project, payload: bytes) -> dict:
    """ZIP 合并入已有工程（不覆盖）：两阶段——先全量校验（任一硬拒绝则整体不入包），
    再统一写入；已存在文件与平台内部目录「跳过并报告」，绝不静默覆盖。
    返回 {added, skipped_existing, skipped_rejected}。"""
    added: list[str] = []
    skipped_existing: list[str] = []
    skipped_rejected: list[str] = []
    if len(payload) > config.IMPORT_MAX_UPLOAD_MB * 1024 * 1024:
        raise ProjectError(f"压缩包超过上传上限 {config.IMPORT_MAX_UPLOAD_MB}MB", 413)
    try:
        zf = zipfile.ZipFile(io.BytesIO(payload))
    except zipfile.BadZipFile as e:
        raise ProjectError("损坏的 ZIP 压缩包", 422) from e
    total = 0
    staged: list[tuple[str, bytes]] = []
    with zf:
        for info in zf.infolist():
            name = info.orig_filename
            if info.is_dir() or not name:
                continue
            parts = name.split("/")
            base = parts[-1]
            if parts[0] in JUNK_DIRS or base in JUNK_FILES:
                continue
            norm = name.replace("\\", "/")
            if (name.startswith("/") or name.startswith("\\") or ".." in norm.split("/")
                    or ":" in norm.split("/")[0]):
                raise ProjectError(f"拒绝路径穿越/绝对路径条目：{norm}", 422)
            if (info.create_system == 3 and (info.external_attr >> 16) & 0o170000 == 0o120000):
                raise ProjectError(f"拒绝符号链接条目：{norm}", 422)
            if norm.lower().endswith(ARCHIVE_EXTS):
                raise ProjectError(f"拒绝嵌套归档条目：{norm}（请解压后按普通文件上传）", 422)
            low_parts = [q.lower() for q in norm.split("/")]
            if any(d in (".studio", "studio", "reviews", "figs-src", "attachments", "__pycache__", "docs") for d in low_parts[:-1]) \
                    or low_parts[-1] in ("studio.json", "content.md", "case.json", "project.json", ".env"):
                skipped_rejected.append(norm)
                continue
            if not ext_allowed(norm):
                skipped_rejected.append(norm)
                continue
            if info.file_size > UPLOAD_MAX_BYTES or total + info.file_size > ZIP_MERGE_MAX_TOTAL:
                raise ProjectError("解压总量超过上限", 413)
            data = read_zip_member_bounded(
                zf, info, min(UPLOAD_MAX_BYTES, ZIP_MERGE_MAX_TOTAL - total), label=norm
            )
            total += len(data)
            staged.append((norm, data))
    # 校验全部通过 → 统一写入（resolve_source_path 在此再做一次穿越兜底）
    for norm, data in staged:
        p = latex_build.resolve_source_path(project, norm)
        lock_name = latex_build._source_file_lock_name(project, p)
        with atomic.studio_lock(project.dir, lock_name):
            if os.path.exists(p):
                skipped_existing.append(norm)
                continue
            os.makedirs(os.path.dirname(p) or p, exist_ok=True)
            atomic.write_bytes(p, data)
            added.append(norm)
    return {"added": added, "skipped_existing": skipped_existing, "skipped_rejected": skipped_rejected}


def export_zip_bytes(project) -> bytes:
    """整包下载：全部源文件（含二进制资源）打 zip（deflate）。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for item in latex_build.list_source_files(project):
            p = os.path.join(latex_build.source_root(project), item["path"])
            z.write(p, item["path"])
    return buf.getvalue()


def validate_rename(project, old_rel: str, new_rel: str) -> tuple[str, str]:
    """校验重命名路径合法性（不修改磁盘，供重命名路由在刷盘与驱逐房间前调用）。"""
    old_rel = (old_rel or "").strip()
    new_rel = (new_rel or "").strip().replace("\\", "/")
    if not old_rel or not new_rel:
        raise ProjectError("重命名需要原路径与新路径", 422)
    old_p = latex_build.resolve_source_path(project, old_rel)
    if not os.path.isfile(old_p):
        raise ProjectError(f"文件不存在：{old_rel}", 404)
    old_ext = os.path.splitext(old_p)[1].lower()
    is_text = old_ext in LATEX_TEXT_EXTS
    is_binary = old_ext in BINARY_EXTS
    if not is_text and not is_binary:
        raise ProjectError("不支持重命名该类型文件", 415)
    new_p = latex_build.resolve_source_path(project, new_rel)
    new_ext = os.path.splitext(new_p)[1].lower()
    if is_text and new_ext not in LATEX_TEXT_EXTS:
        raise ProjectError(f"新扩展名不在可编辑白名单（{', '.join(LATEX_TEXT_EXTS)}）", 415)
    if is_binary and new_ext not in BINARY_EXTS:
        raise ProjectError(f"媒体文件重命名须保留支持的媒体扩展名（{', '.join(BINARY_EXTS)}）", 415)
    if os.path.exists(new_p):
        raise ProjectError(f"目标已存在：{new_rel}", 409)
    return old_p, new_p


def rename_file(project, old_rel: str, new_rel: str) -> str:
    """重命名/移动源文件（支持文本源文件与图片/PDF 等媒体资源）。返回新相对路径。"""
    old_p, new_p = validate_rename(project, old_rel, new_rel)
    new_rel = (new_rel or "").strip().replace("\\", "/")
    locks = sorted({
        latex_build._source_file_lock_name(project, old_p),
        latex_build._source_file_lock_name(project, new_p),
    })
    with contextlib.ExitStack() as stack:
        for ln in locks:
            stack.enter_context(atomic.studio_lock(project.dir, ln))
        if not os.path.isfile(old_p):
            raise ProjectError(f"文件不存在：{old_rel}", 404)
        if os.path.exists(new_p):
            raise ProjectError(f"目标已存在：{new_rel}", 409)
        os.makedirs(os.path.dirname(new_p) or new_p, exist_ok=True)
        os.replace(old_p, new_p)
    return new_rel


def delete_file(project, rel: str) -> None:
    """删除源文件（支持文本源文件与图片/媒体资源；主文件删除由路由层拒绝）。"""
    p = latex_build.resolve_source_path(project, rel)
    lock_name = latex_build._source_file_lock_name(project, p)
    with atomic.studio_lock(project.dir, lock_name):
        if not os.path.isfile(p):
            raise ProjectError(f"文件不存在：{rel}", 404)
        ext = os.path.splitext(p)[1].lower()
        if ext not in LATEX_TEXT_EXTS and ext not in BINARY_EXTS:
            raise ProjectError("不支持删除该类型文件", 415)
        os.remove(p)


_GFX_CMD_RE = re.compile(
    r"\\(?:includegraphics|includesvg|includepdf|pgfimage)\*?(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}"
)


def _strip_tex_comment_line(line: str) -> str:
    i = 0
    while i < len(line):
        if line[i] == "\\":
            i += 2
            continue
        if line[i] == "%":
            return line[:i]
        i += 1
    return line


def _matches_media_arg(arg: str, target_rel: str, from_tex_rel: str) -> bool:
    clean_arg = arg.strip().replace("\\", "/").lstrip("./")
    clean_target = target_rel.strip().replace("\\", "/").lstrip("./")
    if not clean_arg or not clean_target:
        return False
    target_stem, _ = os.path.splitext(clean_target)
    base_dir = os.path.dirname(from_tex_rel.replace("\\", "/"))
    candidates = {clean_arg}
    if base_dir and "/" not in clean_arg:
        candidates.add(f"{base_dir}/{clean_arg}")
    if "/" not in clean_arg and clean_target.startswith("figures/"):
        candidates.add(f"figures/{clean_arg}")
    for cand in candidates:
        cand_stem, cand_ext = os.path.splitext(cand)
        if cand == clean_target:
            return True
        if not cand_ext and cand_stem == target_stem:
            return True
    return False


def find_graphics_references(project, rel: str) -> list[dict]:
    """扫描工程 .tex/.ltx 文件中引用目标图片/媒体路径的 \\includegraphics 等命令位置。"""
    norm_rel = (rel or "").strip().replace("\\", "/").lstrip("./")
    if not norm_rel:
        return []
    hits: list[dict] = []
    for item in latex_build.list_source_files(project):
        fpath = item["path"]
        if not fpath.lower().endswith((".tex", ".ltx")):
            continue
        try:
            content = latex_build.read_source_file(project, fpath)
        except Exception:
            continue
        for lineno, raw_line in enumerate(content.splitlines(), 1):
            clean = _strip_tex_comment_line(raw_line)
            for m in _GFX_CMD_RE.finditer(clean):
                arg = m.group(1).strip()
                if _matches_media_arg(arg, norm_rel, fpath):
                    hits.append({"file": fpath, "line": lineno, "match": arg})
    return hits


def rewrite_graphics_references(project, old_rel: str, new_rel: str) -> list[str]:
    """在图片重命名后，同步更新工程 .tex/.ltx 中指向旧路径的 \\includegraphics 参数。"""
    norm_old = (old_rel or "").strip().replace("\\", "/").lstrip("./")
    norm_new = (new_rel or "").strip().replace("\\", "/").lstrip("./")
    if not norm_old or not norm_new or norm_old == norm_new:
        return []
    old_ext = os.path.splitext(norm_old)[1].lower()
    new_stem, new_ext = os.path.splitext(norm_new)
    updated_files: list[str] = []

    for item in latex_build.list_source_files(project):
        fpath = item["path"]
        if not fpath.lower().endswith((".tex", ".ltx")):
            continue
        try:
            content = latex_build.read_source_file(project, fpath)
        except Exception:
            continue

        changed = False
        out_lines: list[str] = []
        for raw_line in content.splitlines(keepends=True):
            line_body = raw_line.rstrip("\r\n")
            line_end = raw_line[len(line_body):]
            code_part = _strip_tex_comment_line(line_body)
            comment_part = line_body[len(code_part):]

            def _repl(m: re.Match, cur_fpath: str = fpath) -> str:
                nonlocal changed
                arg = m.group(1)
                if not _matches_media_arg(arg, norm_old, cur_fpath):
                    return m.group(0)
                arg_clean = arg.strip()
                had_dot_slash = arg_clean.startswith("./")
                _, arg_ext = os.path.splitext(arg_clean)
                replacement_path = new_stem if (not arg_ext and old_ext == new_ext.lower()) else norm_new
                if had_dot_slash:
                    replacement_path = f"./{replacement_path}"
                changed = True
                full = m.group(0)
                brace_pos = full.rfind("{")
                return full[: brace_pos + 1] + replacement_path + "}"

            new_code = _GFX_CMD_RE.sub(_repl, code_part)
            out_lines.append(new_code + comment_part + line_end)

        if changed:
            new_content = "".join(out_lines)
            p = latex_build.resolve_source_path(project, fpath)
            lock_name = latex_build._source_file_lock_name(project, p)
            with atomic.studio_lock(project.dir, lock_name):
                atomic.write_text(p, new_content, newline="")
            updated_files.append(fpath)

    return updated_files
