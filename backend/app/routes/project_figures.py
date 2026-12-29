# -*- coding: utf-8 -*-
"""科研图表（论文线 v0.3）：数据图（chart）与方法图（diagram）的存储与插图贯通。

每个项目的 `figures/` 目录下保存渲染产物和 `index.json` 元数据。
- chart（数据图，v0.3 原有能力）：`<fid>.png` 由后端 matplotlib 渲染，行字段保持 v0.3
  原样（不加 kind 等新键——历史行缺 kind 读端一律视为 chart，兼容旧数据与既有测试）。
- diagram（方法图，B1 新增）：编辑真源 = `<fid>.excalidraw` 场景 JSON（内嵌图片资源），
  展示/插图产物 = `<fid>.png`（前端编辑器高清导出后随保存上传）。每次 PUT version+1，
  `expected_version` 不符 409（乐观并发）。fid 沿用同一正则，Word 插件
  `paper-figure:<fid>:<sha16>` 原位替换链路对两种 kind 一致生效（sha256 为读取时现算）。
删除移除 PNG/场景文件和索引记录。项目删除时 figures/ 随项目目录一起删除。
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Path, Query, Request, Response
from PIL import Image
from pydantic import BaseModel, Field

from app import atomic, auth, config
from app.auth import CurrentUser
from app.domain import cases, latex_files, latex_history, word_documents
from app.routes.charts import ChartIn, render_chart, render_png

# 独立前缀：/api/projects/{pid}/figures 已被旧版论文插图路由（routes/figures.py）占用，
# 先注册先匹配会把本路由整个遮蔽（图表页拿到旧数据 shape → id/created_at 全丢）。
router = APIRouter(prefix="/api/project-figures/{pid}", tags=["figures"])
# main 的全局 project_access 根据 pid 校验：读 viewer，写 editor。
FigureId = Annotated[str, Path(pattern=r"^fig-[0-9]+-[0-9a-f]{6}$")]
MAX_WORD_IMAGE_BYTES = 5 * 1024 * 1024
MAX_WORD_IMAGE_PIXELS = 16_000_000
# 方法图场景真源上限：scene JSON（含内嵌资源 dataURL）与元素数量。
MAX_SCENE_BYTES = 10 * 1024 * 1024
MAX_SCENE_ELEMENTS = 5000
MAX_SVG_BYTES = 5 * 1024 * 1024


def _fig_dir(pid: str) -> str:
    return os.path.join(config.PROJECTS_DIR, pid, ".studio", "figures")


def _legacy_fig_dir(pid: str) -> str:
    return os.path.join(config.PROJECTS_DIR, pid, "figures")


def _fig_meta(pid: str) -> str:
    return os.path.join(_fig_dir(pid), "index.json")


def _migrate_legacy_figures_if_needed(pid: str) -> None:
    """将旧版存放在项目根目录 `figures/` 下的图表库内部文件迁至 `.studio/figures/`。
    仅迁移 `index.json` 及索引中登记的 `<fid>.png`/`<fid>.excalidraw`，保留用户手动上传或已发布到 `figures/` 的插图。"""
    new_meta = _fig_meta(pid)
    if os.path.isfile(new_meta):
        return
    legacy_dir = _legacy_fig_dir(pid)
    legacy_meta = os.path.join(legacy_dir, "index.json")
    if not os.path.isfile(legacy_meta):
        return
    project_dir = os.path.join(config.PROJECTS_DIR, pid)
    if not os.path.isdir(project_dir):
        return
    with atomic.studio_lock(project_dir, "project-figures"):
        if os.path.isfile(new_meta) or not os.path.isfile(legacy_meta):
            return
        try:
            with open(legacy_meta, encoding="utf-8") as f:
                rows = json.load(f)
        except (OSError, ValueError):
            return
        if not isinstance(rows, list):
            return
        new_dir = _fig_dir(pid)
        os.makedirs(new_dir, exist_ok=True)
        tex_blobs: list[str] = []
        for root, dirs, files in os.walk(project_dir):
            dirs[:] = [d for d in dirs if d != ".studio"]
            for fn in files:
                if fn.lower().endswith(".tex"):
                    try:
                        with open(os.path.join(root, fn), encoding="utf-8", errors="replace") as tf:
                            tex_blobs.append(tf.read())
                    except OSError:
                        pass
        tex_all = "\n".join(tex_blobs)
        for row in rows:
            fid = str((row or {}).get("id") or "").strip()
            if not fid or not re.match(r"^fig-[0-9]+-[0-9a-f]{6}$", fid):
                continue
            png_referenced = f"figures/{fid}" in tex_all
            for suffix in (".png", ".excalidraw"):
                src = os.path.join(legacy_dir, fid + suffix)
                dst = os.path.join(new_dir, fid + suffix)
                if os.path.isfile(src) and not os.path.isfile(dst):
                    if suffix == ".png" and png_referenced:
                        shutil.copy2(src, dst)
                    else:
                        os.replace(src, dst)
        atomic.write_json(new_meta, rows)
        try:
            os.remove(legacy_meta)
        except OSError:
            pass
        try:
            if os.path.isdir(legacy_dir) and not os.listdir(legacy_dir):
                os.rmdir(legacy_dir)
        except OSError:
            pass


def _load_meta(pid: str) -> list[dict]:
    _migrate_legacy_figures_if_needed(pid)
    p = _fig_meta(pid)
    if not os.path.isfile(p):
        return []
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _save_meta(pid: str, rows: list[dict]) -> None:
    atomic.write_json(_fig_meta(pid), rows)


def _require_project(request: Request, pid: str) -> str:
    # 统一校验项目标识和工程存在性，不能直接把路由参数拼入文件路径。
    project = request.app.state.store.get(pid)
    # 归档项目不可操作图表
    if project.settings.get("archived") or cases.load_case(project.dir).archived:
        raise HTTPException(403, "项目已归档，图表不可读写")
    return project.dir


class FigureCreate(ChartIn):
    name: str = Field(min_length=1, max_length=120)


class DiagramCreate(BaseModel):
    """方法图首存：场景 JSON 文本 + 高清导出 PNG + 可选矢量 SVG（前端编辑器产出）。"""
    kind: Literal["diagram"]
    name: str = Field(min_length=1, max_length=120)
    scene: str
    png_data_url: str
    svg: str | None = None


class DiagramUpdate(BaseModel):
    """方法图原地更新：expected_version 不符 409，成功后 version+1。"""
    name: str | None = Field(default=None, min_length=1, max_length=120)
    scene: str
    png_data_url: str
    svg: str | None = None
    expected_version: int = Field(ge=1)


class PublishLatexIn(BaseModel):
    """发布到 LaTeX 工程的目标文件名（不含目录/扩展名）；留空由服务端从图名清洗。"""
    stem: str = Field(default="", max_length=120)
    overwrite: bool = False
    format: Literal["png", "pdf", "svg"] = "png"


def _chart_in_from_row(figure: dict, *, dpi: int) -> ChartIn:
    return ChartIn(
        type=figure.get("type") or "line",
        title=figure.get("title") or "",
        x_label=figure.get("x_label") or "",
        y_label=figure.get("y_label") or "",
        categories=figure.get("categories") or [],
        series=figure.get("series") or [],
        palette=figure.get("palette") or "default",
        layout_preset=figure.get("layout_preset") or "default",
        dpi=dpi,
        show_values=bool(figure.get("show_values", False)),
    )


def _render_png(body: FigureCreate) -> bytes:
    return render_png(body)


def _validate_scene(scene: str) -> None:
    """场景真源只做轻量结构校验（格式/体量/元素数），不做深度语义解析，不执行任何内容。"""
    if len(scene.encode("utf-8")) > MAX_SCENE_BYTES:
        raise HTTPException(413, "场景文件超过 10MB 上限")
    try:
        data = json.loads(scene)
    except ValueError as e:
        raise HTTPException(422, "场景文件不是合法 JSON") from e
    if not isinstance(data, dict) or data.get("type") != "excalidraw":
        raise HTTPException(422, "场景文件不是 .excalidraw 格式")
    elements = data.get("elements")
    if not isinstance(elements, list):
        raise HTTPException(422, "场景文件缺少 elements 数组")
    if len(elements) > MAX_SCENE_ELEMENTS:
        raise HTTPException(422, "场景元素数量超限（>5000）")


def _decode_diagram_png(png_data_url: str) -> tuple[bytes, int, int]:
    """编辑器导出的 dataURL → PNG 字节；上限与 word-image 同规格（5MB / 1600 万像素）。"""
    prefix = "data:image/png;base64,"
    if not png_data_url.startswith(prefix):
        raise HTTPException(422, "图片必须是 PNG data URL")
    b64 = png_data_url[len(prefix):]
    if len(b64) > (MAX_WORD_IMAGE_BYTES * 4 + 3) // 3 + 4096:
        raise HTTPException(413, "图片超过 5MB，请在编辑器中降低导出清晰度后重试")
    try:
        png = base64.b64decode(b64, validate=True)
    except ValueError as e:
        raise HTTPException(422, "图片 base64 解码失败") from e
    if len(png) > MAX_WORD_IMAGE_BYTES:
        raise HTTPException(413, "图片超过 5MB，请在编辑器中降低导出清晰度后重试")
    try:
        with Image.open(io.BytesIO(png)) as image:
            if image.format != "PNG":
                raise HTTPException(422, "图片不是有效的 PNG")
            width, height = image.size
            if width <= 0 or height <= 0 or width * height > MAX_WORD_IMAGE_PIXELS:
                raise HTTPException(413, "图片像素过大，请缩小图片后重试")
            image.load()
    except Image.DecompressionBombError:
        raise HTTPException(413, "图片像素过大，请缩小图片后重试") from None
    except (OSError, ValueError):
        raise HTTPException(422, "图片损坏，请在编辑器中重新导出") from None
    return png, width, height


def _sanitize_svg(raw_svg: str) -> bytes:
    """对上传的矢量 SVG 做体积、XML 结构与安全净化（拒绝 DOCTYPE/ENTITY，剥离 script 与 on* 事件属性）。"""
    raw_bytes = raw_svg.encode("utf-8")
    if len(raw_bytes) > MAX_SVG_BYTES:
        raise HTTPException(413, "矢量 SVG 超过 5MB 上限")
    if re.search(r"<!(?:DOCTYPE|ENTITY)\b", raw_svg, re.IGNORECASE):
        raise HTTPException(422, "SVG 不允许包含 DOCTYPE 或外部实体声明")
    try:
        root = ET.fromstring(raw_bytes)
    except ET.ParseError as exc:
        raise HTTPException(422, "SVG 不是有效的 XML 文档") from exc
    root_tag = root.tag.rsplit("}", 1)[-1].lower()
    if root_tag != "svg":
        raise HTTPException(422, "SVG 根节点必须为 <svg>")

    def _clean(el: ET.Element) -> None:
        # 移除危险子元素
        for child in list(el):
            ctag = child.tag.rsplit("}", 1)[-1].lower()
            if ctag in ("script", "foreignobject"):
                el.remove(child)
            else:
                _clean(child)
        # 移除事件属性与 javascript: URI
        for attr in list(el.attrib.keys()):
            local_attr = attr.rsplit("}", 1)[-1].lower()
            val = (el.attrib.get(attr) or "").strip()
            if local_attr.startswith("on") or re.match(r"^\s*javascript:", val, re.IGNORECASE):
                del el.attrib[attr]

    _clean(root)
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _convert_svg_to_pdf(svg_bytes: bytes) -> bytes | None:
    """尝试将 SVG 转为矢量 PDF：优先 rsvg-convert，其次 cairosvg；均不可用则返回 None。"""
    rsvg = shutil.which("rsvg-convert")
    if rsvg:
        try:
            proc = subprocess.run(
                [rsvg, "-f", "pdf"],
                input=svg_bytes,
                capture_output=True,
                timeout=30,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.startswith(b"%PDF"):
                return proc.stdout
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        import cairosvg  # type: ignore[import-not-found]

        out = cairosvg.svg2pdf(bytestring=svg_bytes)
        if isinstance(out, bytes) and out.startswith(b"%PDF"):
            return out
    except Exception:
        pass
    return None


def _diagram_row(fid: str, name: str, png_len: int, width: int, height: int,
                 version: int, created_at: float | None = None, *, has_svg: bool = False) -> dict:
    now = time.time()
    row = {"id": fid, "kind": "diagram", "name": name, "version": version,
           "created_at": created_at if created_at is not None else now,
           "updated_at": now, "bytes": png_len, "width_px": width, "height_px": height}
    if has_svg:
        row["has_svg"] = True
    return row


def _load_scene_bytes(pid: str, fid: str) -> str:
    path = os.path.join(_fig_dir(pid), fid + ".excalidraw")
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        raise HTTPException(404, "场景文件不存在") from None


def _restore_file(path: str, old: bytes | None) -> None:
    """回滚单文件：旧字节存在则复原，否则删除新写入文件。"""
    if old is None:
        if os.path.exists(path):
            os.remove(path)
    else:
        atomic.write_bytes(path, old)


_TEX_SPECIALS = {"\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$",
                 "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}",
                 "~": r"\textasciitilde{}", "^": r"\textasciicircum{}"}


def _tex_escape(text: str) -> str:
    return "".join(_TEX_SPECIALS.get(ch, ch) for ch in text)


def _latex_stem(name: str, fid: str) -> str:
    """图名 → LaTeX 工程文件名：仅保留安全字符；纯中文等清洗为空时回退 fid。"""
    stem = re.sub(r"[^A-Za-z0-9_-]+", "-", name).strip("-_")
    return (stem[:80] or fid)


def _read_locked_png(pid: str, fid: str) -> tuple[dict, bytes]:
    """项目锁内读图表行与 PNG 字节（发布/快照共用）。"""
    row = next((r for r in _load_meta(pid) if r.get("id") == fid), None)
    if row is None:
        raise HTTPException(404, "图表不存在")
    try:
        with open(os.path.join(_fig_dir(pid), fid + ".png"), "rb") as f:
            png = f.read()
    except FileNotFoundError:
        raise HTTPException(404, "图表图片不存在") from None
    return row, png


@router.post("")
async def create_figure(pid: str, body: FigureCreate | DiagramCreate,
                        request: Request, user: CurrentUser) -> dict:
    project_dir = _require_project(request, pid)
    fid = f"fig-{int(time.time())}-{os.urandom(3).hex()}"
    if isinstance(body, DiagramCreate):
        # 校验、解码、加锁与落盘全部放进工作线程，避免阻塞主事件循环。
        def _create_diagram() -> dict:
            _validate_scene(body.scene)
            png, width, height = _decode_diagram_png(body.png_data_url)
            svg_bytes = _sanitize_svg(body.svg) if body.svg else None
            row = _diagram_row(fid, body.name, len(png), width, height, version=1, has_svg=svg_bytes is not None)
            with atomic.studio_lock(project_dir, "project-figures"):
                rows = _load_meta(pid)
                scene_path = os.path.join(_fig_dir(pid), fid + ".excalidraw")
                png_path = os.path.join(_fig_dir(pid), fid + ".png")
                svg_path = os.path.join(_fig_dir(pid), fid + ".svg")
                atomic.write_text(scene_path, body.scene)
                atomic.write_bytes(png_path, png)
                if svg_bytes is not None:
                    atomic.write_bytes(svg_path, svg_bytes)
                try:
                    _save_meta(pid, [*rows, row])
                except Exception:
                    _restore_file(scene_path, None)
                    _restore_file(svg_path, None)
                    os.remove(png_path)
                    raise
            return row

        row = await asyncio.to_thread(_create_diagram)
        return {"figure": row}
    # 数据图（chart）分支：matplotlib 渲染与磁盘锁落盘放进工作线程。
    def _create_chart() -> dict:
        png = _render_png(body)
        row = {
            "id": fid, "name": body.name, "type": body.type,
            "title": body.title, "x_label": body.x_label, "y_label": body.y_label,
            "categories": body.categories,
            "series": [s.model_dump(exclude_none=True) for s in body.series],
            "created_at": time.time(), "bytes": len(png),
        }
        if body.palette != "default":
            row["palette"] = body.palette
        if body.layout_preset != "default":
            row["layout_preset"] = body.layout_preset
        if body.show_values:
            row["show_values"] = True
        with atomic.studio_lock(project_dir, "project-figures"):
            rows = _load_meta(pid)
            png_path = os.path.join(_fig_dir(pid), fid + ".png")
            atomic.write_bytes(png_path, png)
            try:
                _save_meta(pid, [*rows, row])
            except Exception:
                os.remove(png_path)
                raise
        return row

    row = await asyncio.to_thread(_create_chart)
    return {"figure": row}


@router.get("")
async def list_figures(pid: str, request: Request, user: CurrentUser) -> dict:
    _require_project(request, pid)
    rows = _load_meta(pid)
    fig_dir = _fig_dir(pid)
    out = []
    for row in rows:
        if row.get("kind") == "diagram" and not row.get("has_svg"):
            fid = str(row.get("id") or "")
            if fid and os.path.isfile(os.path.join(fig_dir, fid + ".svg")):
                row = {**row, "has_svg": True}
        out.append(row)
    return {"figures": out}


@router.get("/{fid}/png")
async def figure_png(pid: str, fid: FigureId, request: Request, user: CurrentUser):
    # ETag=sha16 + no-cache：原地更新（PUT）后浏览器不得再吃缓存旧图（已知缺陷修复）。
    _require_project(request, pid)
    _migrate_legacy_figures_if_needed(pid)
    png = os.path.join(_fig_dir(pid), fid + ".png")
    if not os.path.isfile(png):
        raise HTTPException(404, "图表不存在")
    with open(png, "rb") as f:
        data = f.read()
    etag = '"' + hashlib.sha256(data).hexdigest()[:16] + '"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})
    return Response(content=data, media_type="image/png",
                    headers={"ETag": etag, "Cache-Control": "no-cache"})


_EXPORT_MIME = {
    "png": "image/png",
    "pdf": "application/pdf",
    "svg": "image/svg+xml",
}


@router.get("/{fid}/export")
async def export_figure(
    pid: str,
    fid: FigureId,
    request: Request,
    user: CurrentUser,
    format: Literal["png", "pdf", "svg"] = "png",
    dpi: int = Query(300, ge=72, le=600),
):
    """出版级科研图表导出：支持 300/600 DPI 高清 PNG 与嵌入字体的矢量 PDF/SVG。"""
    _require_project(request, pid)
    figure = next((row for row in _load_meta(pid) if row.get("id") == fid), None)
    if figure is None:
        raise HTTPException(404, "图表不存在")
    safe_base = re.sub(r"[^a-zA-Z0-9._-]+", "_", figure.get("name") or fid).strip("_") or fid
    disp = f"attachment; filename=\"{safe_base}.{format}\"; filename*=UTF-8''{quote(figure.get('name') or fid)}.{format}"
    if figure.get("kind") == "diagram":
        if format == "png":
            png_path = os.path.join(_fig_dir(pid), fid + ".png")
            if not os.path.isfile(png_path):
                raise HTTPException(404, "图表文件不存在")
            with open(png_path, "rb") as f:
                data = f.read()
            return Response(content=data, media_type="image/png", headers={"Content-Disposition": disp})
        svg_path = os.path.join(_fig_dir(pid), fid + ".svg")
        if not os.path.isfile(svg_path):
            raise HTTPException(422, "该方法图尚未保存矢量 SVG，请在编辑器中点击「保存更新」后再导出矢量稿")
        with open(svg_path, "rb") as f:
            svg_bytes = f.read()
        if format == "svg":
            return Response(content=svg_bytes, media_type="image/svg+xml", headers={"Content-Disposition": disp})
        pdf_bytes = await asyncio.to_thread(_convert_svg_to_pdf, svg_bytes)
        if pdf_bytes is None:
            raise HTTPException(422, "服务端未安装 rsvg-convert 或 cairosvg，请改用 SVG 或高清 PNG 导出")
        return Response(content=pdf_bytes, media_type="application/pdf", headers={"Content-Disposition": disp})

    chart_in = _chart_in_from_row(figure, dpi=dpi)
    data = await asyncio.to_thread(render_chart, chart_in, fmt=format, dpi=dpi)
    return Response(content=data, media_type=_EXPORT_MIME[format], headers={"Content-Disposition": disp})


@router.delete("/{fid}")
async def delete_figure(pid: str, fid: FigureId, request: Request, user: CurrentUser) -> dict:
    project_dir = _require_project(request, pid)

    def _delete() -> None:
        with atomic.studio_lock(project_dir, "project-figures"):
            rows = [r for r in _load_meta(pid) if r["id"] != fid]
            _save_meta(pid, rows)
            for suffix in (".png", ".excalidraw", ".svg"):
                path = os.path.join(_fig_dir(pid), fid + suffix)
                if os.path.isfile(path):
                    os.remove(path)

    await asyncio.to_thread(_delete)
    return {"ok": True}


@router.put("/{fid}")
async def update_diagram(pid: str, fid: FigureId, body: DiagramUpdate,
                         request: Request, user: CurrentUser) -> dict:
    """方法图原地更新：场景与 PNG 双文件原子替换 + version 乐观并发守卫。"""
    project_dir = _require_project(request, pid)

    def _update() -> dict:
        _validate_scene(body.scene)
        png, width, height = _decode_diagram_png(body.png_data_url)
        svg_bytes = _sanitize_svg(body.svg) if body.svg else None
        scene_path = os.path.join(_fig_dir(pid), fid + ".excalidraw")
        png_path = os.path.join(_fig_dir(pid), fid + ".png")
        svg_path = os.path.join(_fig_dir(pid), fid + ".svg")
        with atomic.studio_lock(project_dir, "project-figures"):
            rows = _load_meta(pid)
            index = next((i for i, r in enumerate(rows) if r.get("id") == fid), None)
            if index is None:
                raise HTTPException(404, "图表不存在")
            row = rows[index]
            if row.get("kind") != "diagram":
                raise HTTPException(422, "数据图不支持画布更新")
            version = int(row.get("version") or 0)
            if version != body.expected_version:
                raise HTTPException(409, {"kind": "version_conflict",
                                          "message": "该方法图已被他人更新，请重新打开编辑器后再保存",
                                          "current_version": version})
            old_scene_bytes: bytes | None = None
            if os.path.isfile(scene_path):
                with open(scene_path, "rb") as f:
                    old_scene_bytes = f.read()
            old_png_bytes: bytes | None = None
            if os.path.isfile(png_path):
                with open(png_path, "rb") as f:
                    old_png_bytes = f.read()
            old_svg_bytes: bytes | None = None
            if os.path.isfile(svg_path):
                with open(svg_path, "rb") as f:
                    old_svg_bytes = f.read()
            has_svg = svg_bytes is not None or old_svg_bytes is not None
            updated = _diagram_row(fid, body.name or row["name"], len(png), width, height,
                                   version=version + 1,
                                   created_at=row.get("created_at"),
                                   has_svg=has_svg)
            try:
                atomic.write_text(scene_path, body.scene)
                atomic.write_bytes(png_path, png)
                if svg_bytes is not None:
                    atomic.write_bytes(svg_path, svg_bytes)
                _save_meta(pid, rows[:index] + [updated] + rows[index + 1:])
            except Exception:
                _restore_file(scene_path, old_scene_bytes)
                _restore_file(png_path, old_png_bytes)
                _restore_file(svg_path, old_svg_bytes)
                raise
        return updated

    updated = await asyncio.to_thread(_update)
    return {"figure": updated}


@router.get("/{fid}/scene")
async def figure_scene(pid: str, fid: FigureId, request: Request, response: Response,
                       user: CurrentUser) -> dict:
    """方法图场景真源（编辑器重开恢复用）；chart 无场景文件。"""
    _require_project(request, pid)
    row = next((r for r in _load_meta(pid) if r.get("id") == fid), None)
    if row is None:
        raise HTTPException(404, "图表不存在")
    if row.get("kind") != "diagram":
        raise HTTPException(404, "数据图没有场景文件")
    scene = _load_scene_bytes(pid, fid)
    response.headers["Cache-Control"] = "no-store"
    return {"id": fid, "name": row["name"], "version": int(row.get("version") or 0),
            "updated_at": row.get("updated_at"), "scene": scene}


@router.post("/{fid}/publish-latex")
async def publish_figure_to_latex(pid: str, fid: FigureId, body: PublishLatexIn,
                                  request: Request, user: CurrentUser) -> dict:
    """发布图表（PNG 或矢量 PDF）到 LaTeX 工程 figures/<stem>.<ext>（默认拒绝覆盖），返回 figure 片段。"""
    project_dir = _require_project(request, pid)
    project = request.app.state.store.get(pid)
    if project.settings.get("source_format") != "latex":
        raise HTTPException(400, "只有 LaTeX 项目可以发布图表")
    with atomic.studio_lock(project_dir, "project-figures"):
        row, png = _read_locked_png(pid, fid)
        svg_bytes: bytes | None = None
        if row.get("kind") == "diagram" and body.format in ("svg", "pdf"):
            svg_path = os.path.join(_fig_dir(pid), fid + ".svg")
            if os.path.isfile(svg_path):
                with open(svg_path, "rb") as sf:
                    svg_bytes = sf.read()

    stem = _latex_stem(body.stem.strip() or row["name"], fid)
    ext = body.format
    rel = f"figures/{stem}.{ext}"
    if row.get("kind") == "diagram":
        if ext == "png":
            payload = png
        elif ext == "svg":
            if svg_bytes is None:
                raise HTTPException(422, "该方法图尚未保存矢量 SVG，请在画布编辑器中重新保存后再发布 SVG")
            payload = svg_bytes
        else:  # pdf
            if svg_bytes is None:
                raise HTTPException(422, "该方法图尚未保存矢量 SVG，请在画布编辑器中重新保存，或改选 PNG 发布")
            pdf_bytes = await asyncio.to_thread(_convert_svg_to_pdf, svg_bytes)
            if pdf_bytes is None:
                raise HTTPException(422, "服务端未安装 rsvg-convert 或 cairosvg，无法自动转为矢量 PDF，请改选 SVG 或 PNG 发布")
            payload = pdf_bytes
    elif ext in ("pdf", "svg"):
        chart_in = _chart_in_from_row(row, dpi=300)
        payload = await asyncio.to_thread(render_chart, chart_in, fmt=ext, dpi=300)
    else:
        payload = png

    saved = await asyncio.to_thread(latex_files.upload_file, project, rel, payload, body.overwrite)
    await asyncio.to_thread(latex_history.commit, project.dir,
                            f"publish figure {fid} -> {saved}",
                            user.email if user is not None else None, True)
    include_cmd = (
        f"  \\includesvg[width=0.8\\linewidth]{{{os.path.splitext(saved)[0]}}} % 需 \\usepackage{{svg}}\n"
        if ext == "svg"
        else f"  \\includegraphics[width=0.8\\linewidth]{{{os.path.splitext(saved)[0]}}}\n"
    )
    snippet = ("\\begin{figure}[htbp]\n  \\centering\n"
               + include_cmd
               + f"  \\caption{{{_tex_escape(row['name'])}}}\n"
               + f"  \\label{{fig:{stem}}}\n\\end{{figure}}")
    return {"ok": True, "path": saved, "stem": stem, "format": ext, "snippet": snippet}


@router.get("/{fid}/word-image")
async def word_image(pid: str, fid: FigureId, request: Request, response: Response, user: CurrentUser,
                     doc_key: Annotated[str, Query(min_length=8, max_length=80)]) -> dict:
    """当前 Word 插件取得本项目 PNG 快照；会话键只做绑定，不能代替编辑权限。"""
    await auth.check_access(request, user, pid, "editor")
    project_dir = _require_project(request, pid)
    project = request.app.state.store.get(pid)
    if project.settings.get("source_format") != "docx":
        raise HTTPException(400, "只有原生 Word 项目可以插入图表")
    if cases.get_state(cases.user_key(user), pid) != "active":
        raise HTTPException(403, "请先将项目移出归档或回收站，再插入图表")
    session = word_documents.session(project_dir, rotate_if_closed=False)
    if session.get("closed") or session.get("key") != doc_key:
        raise HTTPException(409, {"kind": "stale", "message": "Word 会话已结束或更新，请重新打开文档"})

    # 与创建/删除使用同一项目锁，并在工作线程内完成读取与 PIL 解码。
    def _load_and_decode_word_image() -> tuple[dict, bytes, int, int]:
        with atomic.studio_lock(project_dir, "project-figures"):
            figure = next((row for row in _load_meta(pid) if row.get("id") == fid), None)
            if figure is None:
                raise HTTPException(404, "图表不存在")
            try:
                with open(os.path.join(_fig_dir(pid), fid + ".png"), "rb") as f:
                    png = f.read(MAX_WORD_IMAGE_BYTES + 1)
            except FileNotFoundError:
                raise HTTPException(404, "图表图片不存在") from None
        if len(png) > MAX_WORD_IMAGE_BYTES:
            raise HTTPException(413, "图表图片超过 5 MB，请缩小图片后重试")
        try:
            with Image.open(io.BytesIO(png)) as image:
                if image.format != "PNG":
                    raise HTTPException(422, "图表图片不是有效的 PNG")
                width, height = image.size
                if width <= 0 or height <= 0 or width * height > MAX_WORD_IMAGE_PIXELS:
                    raise HTTPException(413, "图表图片像素过大，请缩小图片后重试")
                image.load()
        except Image.DecompressionBombError:
            raise HTTPException(413, "图表图片像素过大，请缩小图片后重试") from None
        except (OSError, ValueError):
            raise HTTPException(422, "图表图片损坏，请重新生成图表") from None
        return figure, png, width, height

    figure, png, width, height = await asyncio.to_thread(_load_and_decode_word_image)
    response.headers["Cache-Control"] = "no-store"
    return {"id": fid, "name": figure["name"],
            "data_url": "data:image/png;base64," + base64.b64encode(png).decode("ascii"),
            "width_px": width, "height_px": height, "sha256": hashlib.sha256(png).hexdigest(),
            "bytes": len(png)}
