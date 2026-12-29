# -*- coding: utf-8 -*-
"""LaTeX Git 同步、ZIP/DOCX 导入、SyncTeX 与 AI 审阅子路由。"""

from __future__ import annotations

import asyncio
import base64
import os
import re
import weakref
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from app import auth, config
from app.ai import client as ai_client
from app.domain import (
    events,
    latex_build,
    latex_git,
    latex_import_service,
    latex_issues,
    user_ai,
)
from app.domain import projects as projects_domain
from app.domain.org import require_org_ai
from app.errors import error_detail

from . import read_bounded
from .latex_exports import _out

router = APIRouter(prefix="/api/projects/{pid}", tags=["latex"])
demo_router = APIRouter(tags=["latex"])

_import_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = weakref.WeakKeyDictionary()


def _get_import_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _import_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _import_locks[loop] = lock
    return lock


class GitRemoteIn(BaseModel):
    url: str = Field(min_length=1, max_length=400)
    branch: str = Field(default="main", max_length=120)
    token: str = Field(default="", max_length=300)


class GitPushIn(BaseModel):
    force: bool = False


class GitPullIn(BaseModel):
    force: bool = False


class SynctexViewIn(BaseModel):
    file: str = Field(min_length=1, max_length=400)
    line: int = Field(ge=1)


class SynctexEditIn(BaseModel):
    page: int = Field(ge=1)
    x: float = 0
    y: float = 0


class AiReviewIn(BaseModel):
    file: str = Field(min_length=1, max_length=400)
    content: str = Field(min_length=1, max_length=80000)


_parse_issue_array = latex_import_service.parse_ai_issue_array

_VISION_LATEX_MAX_BYTES = 10 * 1024 * 1024
_VISION_LATEX_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
_VISION_LATEX_CTS = {"application/octet-stream", "image/png", "image/jpeg", "image/jpg", "image/webp"}
_VISION_UNSUPPORTED_RE = re.compile(
    r"(image_url|vision|multimodal|not\s+support.*image|unsupported.*image|does\s+not\s+support|content\s+must\s+be\s+a\s+string|不支持图片|多模态)",
    re.IGNORECASE,
)
_SAFE_PKG_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_PACKAGE_HINTS = (
    ("booktabs", re.compile(r"\\(?:toprule|midrule|bottomrule|cmidrule)\b")),
    ("multirow", re.compile(r"\\multirow\b")),
    ("threeparttable", re.compile(r"\\begin\{threeparttable\}")),
    ("amsmath", re.compile(r"\\begin\{(?:align|equation|gather|multline|cases|bmatrix|pmatrix|vmatrix|split)\*?\}")),
    ("amssymb", re.compile(r"\\(?:mathbb|mathcal|leqslant|geqslant|therefore|because)\b")),
    ("graphicx", re.compile(r"\\resizebox\b")),
)


def _infer_latex_packages(tex: str, raw_pkgs: object, out_kind: str) -> list[str]:
    seen: list[str] = []
    if isinstance(raw_pkgs, list):
        for item in raw_pkgs:
            if isinstance(item, str):
                name = item.strip()
                if _SAFE_PKG_RE.match(name) and name not in seen:
                    seen.append(name)
    for pkg, pat in _PACKAGE_HINTS:
        if pat.search(tex) and pkg not in seen:
            seen.append(pkg)
    if not seen:
        seen.append("booktabs" if out_kind == "table" else "amsmath")
    return seen


def _is_vision_unsupported_error(exc: ai_client.AiError) -> bool:
    if exc.upstream_status in (400, 422):
        return True
    return bool(_VISION_UNSUPPORTED_RE.search(str(exc)))


@router.get("/latex/git")
async def git_status_route(pid: str, request: Request):
    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    from app.domain import latex_collab

    await latex_collab.flush_project_rooms(pid)
    return await asyncio.to_thread(latex_git.status, project)


@router.put("/latex/git/remote")
async def git_set_remote(pid: str, request: Request, body: GitRemoteIn, user: auth.CurrentUser):
    auth.forbid_demo(user, "配置或执行 Git 远端同步")
    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    try:
        row = await asyncio.to_thread(latex_git.save_remote, project, body.url, body.branch, body.token)
    except projects_domain.ProjectError as e:
        raise HTTPException(e.status, {"kind": "content", "message": str(e)})
    return {"ok": True, "remote": latex_git.masked_out(row)}


@router.delete("/latex/git/remote")
async def git_delete_remote(pid: str, request: Request, user: auth.CurrentUser):
    auth.forbid_demo(user, "配置或执行 Git 远端同步")
    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    return {"ok": True, "removed": await asyncio.to_thread(latex_git.delete_remote, project)}


@router.post("/latex/git/push")
async def git_push_route(pid: str, request: Request, body: GitPushIn | None = None, user: auth.CurrentUser = None):
    auth.forbid_demo(user, "配置或执行 Git 远端同步")
    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    from app.domain import latex_collab

    await latex_collab.flush_project_rooms(pid)
    try:
        return await asyncio.to_thread(latex_git.push, project, bool(body.force) if body else False)
    except projects_domain.ProjectError as e:
        kind = "conflict" if e.status == 409 else "content"
        raise HTTPException(e.status, {"kind": kind, "message": str(e)})


@router.post("/latex/git/pull")
async def git_pull_route(pid: str, request: Request, body: GitPullIn | None = None, user: auth.CurrentUser = None):
    auth.forbid_demo(user, "配置或执行 Git 远端同步")
    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    from app.domain import latex_collab

    await latex_collab.flush_project_rooms(pid)
    try:
        res = await asyncio.to_thread(latex_git.pull, project, bool(body.force) if body else False)
    except projects_domain.ProjectError as e:
        kind = "conflict" if e.status == 409 else "content"
        raise HTTPException(e.status, {"kind": kind, "message": str(e)})
    if res.get("changed"):
        from app.domain import latex_collab

        latex_collab.notify_project_external_write(project)
    return res


@demo_router.post("/api/projects/latex/import-docx/upload")
async def latex_import_docx_upload(request: Request, user: auth.CurrentUser = None):
    """Word(.docx) → LaTeX 导入第一段：pandoc 转换 + 暂存（返回 main.tex/media 清单与建议引擎）。"""
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    filename, payload = await latex_import_service.read_multipart_upload(request, label=".docx")
    from app.domain import latex_import, latex_import_docx

    async with _get_import_lock():
        try:
            meta = await asyncio.to_thread(latex_import_docx.stage_docx, filename, payload)
        except latex_import.ImportRejected as e:
            raise HTTPException(e.status, {"kind": "content", "message": str(e)})
        except projects_domain.ProjectError as e:
            raise HTTPException(e.status, {"kind": "content", "message": str(e)})
    return meta


@demo_router.post("/api/projects/latex/import-docx/create")
async def latex_import_docx_create(request: Request, user: auth.CurrentUser = None):
    """Word→LaTeX 导入第二段：暂存物化为正式工程（main.tex 单主文件；引擎可改建议值）。"""
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    await auth.check_demo_project_quota(user, request.app.state.store)
    body = await request.json()
    token = str(body.get("token") or "")
    engine = str(body.get("engine") or "")
    title = str(body.get("title") or "").strip()
    from app.domain import latex_import

    async with _get_import_lock():
        try:
            stage, meta = await asyncio.to_thread(latex_import.load_stage, token)
            if meta.get("filename", "").lower().endswith(".docx") is False:
                raise HTTPException(422, {"kind": "content", "message": "令牌不是 Word 导入暂存"})
            if not engine:
                engine = str(meta.get("engine") or "pdflatex")
            if engine not in config.LATEX_ENGINES:
                raise HTTPException(422, {"kind": "content", "message": f"未知 LaTeX 引擎：{engine}"})
            store = request.app.state.store
            project = await latex_import_service.materialize_staged_project(
                store,
                stage,
                prefix="word-imported",
                main="main.tex",
                engine=engine,
                title=title or "导入的 Word 论文",
            )
        except latex_import.ProjectError as e:
            raise HTTPException(e.status, {"kind": "content", "message": str(e)})
    await auth.grant_owner(project.id, user)
    events.emit(
        "case.created",
        pid=project.id,
        actor=events.actor_of(user),
        data={"title": title or "导入的 Word 论文", "source": "docx-import"},
    )
    return _out(project)


@demo_router.post("/api/projects/latex/import/upload")
async def latex_import_upload(request: Request, user: auth.CurrentUser = None):
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    filename, payload = await latex_import_service.read_multipart_upload(request, label=".zip")
    from app.domain import latex_import

    async with _get_import_lock():
        try:
            meta = await asyncio.to_thread(latex_import.stage_zip, filename, payload)
        except latex_import.ImportRejected as e:
            raise HTTPException(e.status, {"kind": "content", "message": str(e)})
    return {
        "token": meta["token"],
        "filename": meta["filename"],
        "files": meta["files"],
        "main_candidates": meta["main_candidates"],
        "excluded": meta["excluded"],
        "skipped": meta["skipped"],
        "sha256": meta["sha256"],
    }


@demo_router.post("/api/projects/latex/import/create")
async def latex_import_create(request: Request, user: auth.CurrentUser = None):
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    await auth.check_demo_project_quota(user, request.app.state.store)
    body = await request.json()
    token = str(body.get("token") or "")
    main = str(body.get("main") or "")
    engine = str(body.get("engine") or "pdflatex")
    title = str(body.get("title") or "").strip()
    if engine not in config.LATEX_ENGINES:
        raise HTTPException(
            422,
            {"kind": "content", "message": f"未知 LaTeX 引擎：{engine}（允许：{'、'.join(config.LATEX_ENGINES)}）"},
        )
    from app.domain import latex_import

    async with _get_import_lock():
        try:
            stage, meta = await asyncio.to_thread(latex_import.load_stage, token)
            if main not in meta["main_candidates"]:
                cand_str = ", ".join(meta["main_candidates"][:8])
                raise HTTPException(
                    422,
                    {"kind": "content", "message": f"主文件 {main} 不在候选列表中（候选：{cand_str}）"},
                )
            store = request.app.state.store
            project = await latex_import_service.materialize_staged_project(
                store,
                stage,
                prefix="imported-paper",
                main=main,
                engine=engine,
                title=title or "导入的 LaTeX 工程",
            )
        except latex_import.ProjectError as e:
            raise HTTPException(e.status, {"kind": "content", "message": str(e)})
    await auth.grant_owner(project.id, user)
    events.emit(
        "case.created",
        pid=project.id,
        actor=events.actor_of(user),
        data={"title": title or "导入的 LaTeX 工程", "source": "zip-import"},
    )
    return _out(project)


@router.post("/latex/builds/{build_id}/synctex/view")
async def synctex_view_route(pid: str, build_id: str, request: Request, body: SynctexViewIn):
    """正向：源码文件+行 → PDF 页与 72dpi 坐标。"""
    store = request.app.state.store
    project = store.get(pid)
    return await asyncio.to_thread(latex_build.synctex_view, project, build_id, body.file, body.line)


@router.post("/latex/builds/{build_id}/synctex/edit")
async def synctex_edit_route(pid: str, build_id: str, request: Request, body: SynctexEditIn):
    """反向：PDF 页+坐标 → 源码文件+行。"""
    store = request.app.state.store
    project = store.get(pid)
    return await asyncio.to_thread(latex_build.synctex_edit, project, build_id, body.page, body.x, body.y)


@router.post("/latex/ai-review", dependencies=[Depends(require_org_ai)])
async def ai_review_issues(pid: str, request: Request, body: AiReviewIn, user: auth.CurrentUser = None):
    """AI 审稿当前文件全文（前端已弹窗确认外发范围），问题清单逐条落为 Issue。"""
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    store = request.app.state.store
    project = store.get(pid)
    client, _provider = user_ai.resolve_ai_client(user)
    if len(body.content) > 60000:
        raise HTTPException(413, {"kind": "content", "message": "文件超过 6 万字符，请分段审阅（先拆分章节）"})
    system = (
        "你是论文审稿助手。审阅给定的 LaTeX 源文件，指出需要修改的问题："
        "论证漏洞、表述不清、结构问题、术语不一致、格式错误（引用/公式/图表）。"
        "每条问题一句话说明位置与修改建议。只输出 JSON 数组，"
        '形如 [{"line": 行号int, "message": "问题描述与建议"}]，最多 12 条，按重要性排序；无问题输出 []。'
    )
    user_content = f"【LaTeX 源文件：{body.file}】\n{body.content}\n\n请只输出 JSON 数组。"
    who = getattr(user, "email", None) or (str(getattr(user, "id", "")) if user else None)
    try:
        result = await client.chat(
            [{"role": "system", "content": system}, {"role": "user", "content": user_content}],
            "interactive",
            project_dir=project.dir,
            max_tokens=8192,
            temperature=0.3,
            user=who,
        )
    except Exception as e:  # noqa: BLE001 — AiError 等统一转 502
        raise HTTPException(502, {"kind": "ai", "message": f"AI 调用失败：{e}"})
    items = _parse_issue_array(result.text)[:12]
    created = []
    for item in items:
        created.append(
            await asyncio.to_thread(
                latex_issues.add_issue, project, item["message"], body.file, item["line"]
            )
        )
    return {"added": len(created), "issues": created}


@router.post("/latex/vision-to-latex", dependencies=[Depends(require_org_ai)])
async def vision_to_latex(
    pid: str,
    request: Request,
    file: Annotated[UploadFile, File()],
    kind: Annotated[Literal["formula", "table", "auto"], Form()] = "auto",
    hint: Annotated[str, Form()] = "",
    user: auth.CurrentUser = None,
) -> dict:
    """多模态 Vision 截图识别转 LaTeX 公式或 booktabs 三线表（限 PNG/JPEG/WebP ≤ 10 MB）。"""
    if config.AUTH_ON and user is None:
        raise auth.login_required()
    hint_clean = (hint or "").strip()
    if len(hint_clean) > 200:
        await file.close()
        raise HTTPException(
            422,
            error_detail("validation", "补充提示过长（上限 200 字） / Hint too long (max 200 chars)"),
        )
    fname = (file.filename or "").lower()
    ext = os.path.splitext(fname)[1]
    base_ct = (file.content_type or "").split(";", 1)[0].strip().lower()
    if base_ct and base_ct not in _VISION_LATEX_CTS:
        await file.close()
        raise HTTPException(
            422,
            error_detail("validation", "仅支持 PNG / JPEG / WebP 图片 / Only PNG, JPEG, or WebP images are supported"),
        )
    if ext and ext not in _VISION_LATEX_EXTS:
        await file.close()
        raise HTTPException(
            422,
            error_detail("validation", "仅支持 PNG / JPEG / WebP 图片 / Only PNG, JPEG, or WebP images are supported"),
        )
    try:
        raw = await read_bounded(file, "file", _VISION_LATEX_MAX_BYTES)
    finally:
        await file.close()
    if not raw:
        raise HTTPException(
            422,
            error_detail("validation", "上传的图片为空 / Uploaded image is empty"),
        )
    from .charts import _detect_image_mime

    mime = _detect_image_mime(raw)
    if not mime:
        raise HTTPException(
            422,
            error_detail(
                "validation",
                "图片文件内容无效，仅支持合法 PNG / JPEG / WebP / Invalid image header; only PNG, JPEG, or WebP allowed",
            ),
        )

    store = request.app.state.store
    project = store.get(pid)
    latex_build._require_latex_project(store, pid)
    client, _provider = user_ai.resolve_ai_client(user)

    mode_rules = {
        "formula": (
            "目标类型：公式（kind 必须为 \"formula\"）。"
            "优先使用标准 amsmath 环境（如 equation / align / cases / bmatrix 等行间公式），"
            "禁止包裹 \\documentclass 或 \\begin{document}；完整保留上下标、希腊字母、矩阵、积分求和与分段函数。"
        ),
        "table": (
            "目标类型：学术三线表（kind 必须为 \"table\"）。"
            "优先生成标准 \\begin{table}[htbp] ... \\begin{tabular}{...} \\toprule ... \\midrule ... \\bottomrule \\end{tabular} \\end{table}，"
            "按需使用 booktabs / multirow / threeparttable；非数学公式单元格内的 %、_、&、$、# 须正确转义；"
            "禁止编造图片中不存在的数据。"
        ),
        "auto": (
            "目标类型：自动判断为 \"formula\" 或 \"table\"。"
            "若是公式，优先标准 amsmath 行间环境（不包 \\documentclass），保留上下标/矩阵/分段函数；"
            "若是表格，优先学术三线表（\\toprule / \\midrule / \\bottomrule + booktabs，按需 multirow / threeparttable），自动转义 %/_/&。"
        ),
    }[kind]
    sys_msg = (
        "[paper-studio:vision_latex] 你是严谨的学术 LaTeX OCR 助手。"
        "请仔细识别图片内容，严格只输出单个合法 JSON 对象，禁止额外解释或 Markdown 前后缀："
        '{"kind": "formula"|"table", "latex": "<干净可编译的 LaTeX 代码>", '
        '"packages": ["amsmath"|"booktabs"|...], "notes": "<简短核对提示，提醒易混淆符号或不确定数字>"}。'
        + mode_rules
    )
    user_text = (
        f"补充提示：{hint_clean}\n请输出标准 JSON。"
        if hint_clean
        else "请识别图片并严格按 JSON 格式返回可编译的 LaTeX 代码。"
    )
    b64 = base64.b64encode(raw).decode("ascii")
    messages = [
        {"role": "system", "content": sys_msg},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": user_text},
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
            ],
        },
    ]
    who = getattr(user, "email", None) or (str(getattr(user, "id", "")) if user else None)
    try:
        res = await client.chat(
            messages,
            "interactive",
            project_dir=project.dir,
            max_tokens=4096,
            temperature=0.1,
            user=who,
        )
    except ai_client.AiError as exc:
        if _is_vision_unsupported_error(exc):
            raise HTTPException(
                422,
                error_detail(
                    "vision_unsupported",
                    "当前 AI 模型不支持多模态图片识别或拒绝了图片请求，请在「账户 → AI 接入」或机构设置中配置支持 Vision 的模型（如 GPT-4o / Gemini / Claude / Qwen-VL）。 / "
                    "The configured AI model does not support vision input or rejected the image request. Please configure a Vision-capable model (e.g., GPT-4o, Gemini, Claude, Qwen-VL) in Account → AI or Org settings.",
                ),
            ) from exc
        raise HTTPException(exc.status or 502, error_detail(exc.kind, str(exc))) from exc

    try:
        parsed = ai_client.parse_json(res.text, {"required": ["latex"]})
        latex_str = ai_client.strip_fence(str(parsed.get("latex") or "")).strip()
        if not latex_str:
            raise ValueError("latex 字段为空")
    except ValueError as exc:
        raise HTTPException(
            502,
            error_detail("format", f"图片识别结果未能通过 JSON 结构校验：{exc}"),
        ) from exc

    raw_kind = parsed.get("kind")
    if raw_kind in ("formula", "table"):
        out_kind = raw_kind
    elif kind in ("formula", "table"):
        out_kind = kind
    else:
        out_kind = "table" if ("\\begin{tabular" in latex_str or "\\toprule" in latex_str) else "formula"

    packages = _infer_latex_packages(latex_str, parsed.get("packages"), out_kind)
    notes = str(parsed.get("notes") or "").strip()[:500]
    return {
        "kind": out_kind,
        "latex": latex_str,
        "packages": packages,
        "notes": notes,
        "model": res.model,
    }
