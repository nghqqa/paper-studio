# -*- coding: utf-8 -*-
"""R6 账号地基：唯一的依赖注入点（docs/plan/07 §3）。

`PATENT_STUDIO_AUTH=off`（默认）：`current_user` 恒为 None、`project_access` 直接返回——
不 import fastapi-users、不建 engine，现有路由与门禁逐字节不变。
`on`：`_resolve_user` 从 cookie `studio_session` 解 JWT（users.py），`_check_access` 查 projects_acl（acl.py）。
fastapi-users / SQLAlchemy 只在 on 分支内惰性 import。

W4-B（docs/plan/14）：角色加 reviewer（viewer < reviewer < editor）；源文档写路由降到 reviewer 门槛，路由内 save 前调
`check_source_write`（reviewer 只允许 CriticMarkup 建议 / 批注，否则 403）；`access_touch` 是访问记录写入点。
"""

import asyncio
import os
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from starlette.requests import HTTPConnection

from app import config
from app.errors import error_detail

ROLES = ("viewer", "reviewer", "editor", "agent", "owner")
ROLE_RANK = {"viewer": 0, "reviewer": 1, "editor": 2, "agent": 3, "owner": 4}

# 无 pid 覆盖表时按 HTTP 方法判定：读 → viewer，写 → editor
METHOD_ROLE = {"GET": "viewer", "HEAD": "viewer", "OPTIONS": "viewer"}
# 按路由模板覆盖（request.scope["route"].path；同一模板不同方法门槛不同时用 "METHOD path" 键）；
# 批注：viewer 也可发起/回复/解决；
# 构建 / lint / 体检 / AST / XML 导出只渲染到 .studio/builds，不改源码 ⇒ viewer 也能预览与导出
ROUTE_ROLE = {
    "/api/projects/{pid}/word/save": "reviewer",
    "/api/projects/{pid}/word/export/pdf": "viewer",
    "/api/projects/{pid}/word/diff": "viewer",
    "/api/projects/{pid}/word/export-revision-kit": "viewer",
    "/api/projects/{pid}/latex/build": "viewer",  # 编译只写 .studio/latex-builds，不改源码
    "/api/projects/{pid}/latex/builds/cancel": "viewer",  # 允许能发起编译的角色中止当前编译
    "/api/projects/{pid}/latex/builds/{build_id}/synctex/view": "viewer",
    "/api/projects/{pid}/latex/builds/{build_id}/synctex/edit": "viewer",
    "/api/projects/{pid}/latex/collab/status": "viewer",
    "/api/projects/{pid}/latex/collab/flush": "viewer",
    "/api/projects/{pid}/latex/files/{rel:path}/references": "viewer",
    "GET /api/projects/{pid}/latex/diffs": "viewer",
    "POST /api/projects/{pid}/latex/diffs": "editor",
    "/api/projects/{pid}/latex/vision-to-latex": "editor",
    "/api/projects/{pid}/latex/diffs/{diff_id}/pdf": "viewer",
    "/api/projects/{pid}/latex/export-docx": "viewer",
    "/api/projects/{pid}/latex/docx-exports": "viewer",
    "/api/projects/{pid}/latex/docx-exports/{eid}/artifacts/{name}": "viewer",
    "/api/projects/{pid}/latex/export-word": "viewer",
    "/api/projects/{pid}/latex/word-exports": "viewer",
    "/api/projects/{pid}/latex/word-exports/{eid}/artifacts/{name}": "viewer",
    "/api/projects/{pid}/latex/export-submission/preview": "viewer",
    "/api/projects/{pid}/latex/export-submission": "viewer",
    "/api/projects/{pid}/latex/export-revision-kit": "viewer",
    "/api/projects/{pid}/members": "owner",
    "/api/projects/{pid}/members/{user_id}": "owner",
    "/api/projects/{pid}/share": "owner",
    "/api/projects/{pid}/share/{token}": "owner",
    "/api/projects/{pid}/comments": "viewer",
    "/api/projects/{pid}/comments/{cid}": "viewer",
    "/api/projects/{pid}/comments/{cid}/replies": "viewer",
    "/api/projects/{pid}/comments/{cid}/resolve": "viewer",
    "/api/projects/{pid}/comments/{cid}/reopen": "viewer",
    "/api/projects/{pid}/leave": "viewer",
    "PUT /api/projects/{pid}/case": "agent",
    "/api/projects/{pid}/case/status": "agent",
    "/api/projects/{pid}/list-state": "editor",
    "/api/projects/{pid}/access": "owner",
    "/api/projects/{pid}/invites": "owner",
    "/api/projects/{pid}/invites/{email}": "owner",
    "/api/projects/{pid}/collab-settings": "viewer",
    "/api/projects/{pid}/public-links": "owner",
    "/api/projects/{pid}/public-links/{token}": "owner",
    # 智能文献管理
    "/api/projects/{pid}/library/import": "editor",
    "/api/projects/{pid}/library/lookup": "viewer",
    "GET /api/projects/{pid}/library/verify": "viewer",
    "POST /api/projects/{pid}/library/verify": "editor",
    "/api/projects/{pid}/library/reindex": "editor",
    "/api/projects/{pid}/library/citations": "viewer",
    "/api/projects/{pid}/library/export": "viewer",
    "/api/projects/{pid}/library/bibliography": "viewer",
    "/api/projects/{pid}/library/extract-pdf": "editor",
    "/api/projects/{pid}/library/entries/{rid}/ai-suggest": "editor",
    "/api/projects/{pid}/library/entries/{rid}/confirm": "editor",
    "/api/projects/{pid}/library/entries/{rid}/meta": "editor",
    # 论文 AI 修改提案
    "/api/projects/{pid}/paper-proposals": "viewer",
    "/api/projects/{pid}/paper-proposals/human": "reviewer",
    "/api/projects/{pid}/paper-proposals/generate": "editor",
    "/api/projects/{pid}/paper-proposals/generate/stream": "editor",
    "/api/projects/{pid}/paper-proposals/disclosure": "viewer",
    "/api/projects/{pid}/paper-proposals/{proposal_id}": "viewer",
    "/api/projects/{pid}/paper-proposals/{proposal_id}/status": "editor",
    "/api/projects/{pid}/paper-assistant/read": "viewer",
    "/api/projects/{pid}/paper-assistant/read/stream": "viewer",
    "/api/projects/{pid}/rebuttal/simulate-review": "editor",
    "/api/projects/{pid}/presence": "viewer",
    "/api/projects/{pid}/archive/export": "viewer",
    "/api/projects/{pid}/clone": "viewer",
}

# 免登录路径前缀（公开客户审阅；路由内以 token 校验 scope / 过期 / 撤销）；auth 中间件与前端 hash 路由 #/c/<token> 对应
PUBLIC_PATH_PREFIXES = ("/api/public/",)


def required_role(method: str, route_path: str | None) -> str:
    if route_path is None:
        return METHOD_ROLE.get(method.upper(), "editor")
    by_method = f"{method.upper()} {route_path}"
    if by_method in ROUTE_ROLE:
        return ROUTE_ROLE[by_method]
    need = ROUTE_ROLE.get(route_path)
    if need is None or (need == "reviewer" and method.upper() in METHOD_ROLE):
        return METHOD_ROLE.get(method.upper(), "editor")
    return need


def role_at_least(have: str | None, need: str) -> bool:
    return have is not None and ROLE_RANK[have] >= ROLE_RANK[need]


def login_required():
    return HTTPException(401, error_detail("auth", "需要登录"))


def forbidden(need: str):
    return HTTPException(403, error_detail("forbidden", f"权限不足：需要 {need} 及以上角色", detail=need))


def is_demo_user(user) -> bool:
    return user is not None and getattr(user, "email", None) == config.DEMO_USER_EMAIL


def forbid_demo(user, action_msg: str = "此操作") -> None:
    """统一拦截体验账号执行高危/持久/枚举类操作（403）。"""
    if is_demo_user(user):
        raise HTTPException(
            403,
            error_detail("forbidden", f"体验账号不支持{action_msg}", detail="demo_restricted"),
        )


async def check_demo_project_quota(user, store) -> None:
    """限制体验账号名下项目总数（默认 3 个），防止资源滥用。"""
    if not config.AUTH_ON or not is_demo_user(user):
        return
    visible = await visible_pids(user, store.list_ids())
    if len(visible) >= config.DEMO_MAX_PROJECTS:
        raise HTTPException(
            403,
            error_detail("forbidden", f"体验账号最多可保留 {config.DEMO_MAX_PROJECTS} 个项目", detail="demo_quota"),
        )


_USER_UNSET = object()


async def _resolve_user(request: Request):
    cached = getattr(request.state, "_resolved_user", _USER_UNSET)
    if cached is not _USER_UNSET:
        return cached
    auth_hdr = request.headers.get("authorization") or ""
    if auth_hdr.startswith("Bearer ps_pat_"):
        import uuid

        from app.auth import db as auth_db
        from app.auth.models import User
        from app.domain import pat as pat_mod

        rec = await asyncio.to_thread(pat_mod.verify_token, auth_hdr[7:].strip())
        if not rec:
            request.state._resolved_user = None
            return None
        uid = str(rec.get("user_id") or "")
        try:
            uid_obj = uuid.UUID(uid)
        except ValueError:
            request.state._resolved_user = None
            return None
        await auth_db.init_db()
        async with auth_db.SessionLocal() as session:
            u = await session.get(User, uid_obj)
        if u is None or not u.is_active:
            request.state._resolved_user = None
            return None
        request.state.auth_via = "pat"
        request.state.pat_scopes = set(rec.get("scopes") or ("read", "propose"))
        request.state._resolved_user = u
        return u

    from app.auth.users import read_cookie_user

    u = await read_cookie_user(request)
    request.state._resolved_user = u
    return u


async def _get_role_cached(request: Request | None, pid: str, user_id) -> str | None:
    from app.auth import acl

    if request is not None:
        cache = getattr(request.state, "_role_cache", None)
        if cache is None:
            cache = {}
            request.state._role_cache = cache
        ck = (pid, str(user_id))
        if ck in cache:
            return cache[ck]
        role = await acl.role_for(pid, user_id)
        cache[ck] = role
        return role
    return await acl.role_for(pid, user_id)


async def _check_access(request: Request, user, pid: str, need: str) -> None:
    """superuser 放行；查 projects_acl；未登录 401 kind=auth；角色不足 403 kind=forbidden。
    非成员 ∧ pid 不存在 ⇒ 404 not_found（“不泄露存在性”只对真存在的案子有意义）。"""
    from app.domain import projects

    if user is None:
        raise login_required()
    if not projects.ID_RE.match(pid) or pid in (".", ".."):
        raise HTTPException(404, error_detail("not_found", "项目不存在"))
    if user.is_superuser:
        return
    role = await _get_role_cached(request, pid, user.id)
    pdir = os.path.join(config.PROJECTS_DIR, pid)
    if role is None and not (
        os.path.isfile(os.path.join(pdir, "studio.json")) or os.path.isfile(os.path.join(pdir, "content.md"))
    ):
        raise HTTPException(404, error_detail("not_found", "项目不存在"))
    if not role_at_least(role, need):
        raise forbidden(need)


async def my_role(pid: str, user, request: Request | None = None) -> str | None:
    """当前用户在本案的角色：off ⇒ None（前端视为可写）；superuser ⇒ owner。
    GET /api/projects/{pid} 带给前端做只读壳。"""
    if not config.AUTH_ON or user is None:
        return None
    if user.is_superuser:
        return "owner"
    return await _get_role_cached(request, pid, user.id)


async def access_touch(pid: str, user) -> None:
    """访问记录写入点（14 D3）：GET /projects/{pid} 与领取分享链接时调；off / 匿名无事发生。"""
    if not config.AUTH_ON or user is None:
        return
    from app.auth import access

    await access.touch(pid, user)


async def grant_owner(pid: str, user) -> None:
    """新建案子后写 owner 行（integrate 在 main.create_project 调用）；off 或匿名时无事发生。"""
    if not config.AUTH_ON or user is None:
        return
    from app.auth import acl

    await acl.set_role(pid, user.id, "owner")


async def visible_pids(user, pids: list[str]) -> list[str]:
    """on 时 `GET /api/projects` 只列 ACL 命中（superuser 全部）；off 原样返回。"""
    if not config.AUTH_ON:
        return pids
    if user is None:
        raise login_required()
    if user.is_superuser:
        return pids
    from app.auth import acl

    mine = await acl.project_ids_for(user.id)
    return [p for p in pids if p in mine]


async def current_user(request: HTTPConnection):
    """off ⇒ None；on ⇒ User | None。所有需要"谁在操作"的代码只依赖这一处。"""
    if not config.AUTH_ON or request.scope.get("type") != "http":
        return None
    return await _resolve_user(request)  # type: ignore[arg-type]


CurrentUser = Annotated[object | None, Depends(current_user)]


async def project_access(request: HTTPConnection, user: CurrentUser) -> None:
    """全局依赖（main.py `FastAPI(dependencies=[Depends(project_access)])`）。只在 on 且 HTTP 路径含 pid 时校验。
    WebSocket 路由自行调用 `_resolve_user` 与 `check_access` 做握手鉴权。"""
    if not config.AUTH_ON or request.scope.get("type") != "http":
        return
    # DS 回拉/回调端点（/api/office/*）：purpose-bound cap JWT 自认证（word_editor.py 注释
    # 「these endpoints authenticate DS with purpose-bound capabilities, never cookies」），
    # ONLYOFFICE 服务端无用户 cookie——必须豁免全局登录校验，否则 DS 拉文档恒 401、编辑器「下载失败」。
    if request.url.path.startswith("/api/office/"):
        return
    if getattr(request.state, "auth_via", None) == "pat" and request.url.path != "/api/mcp":
        raise HTTPException(
            403,
            error_detail("forbidden", "个人访问令牌（PAT）仅允许访问 /api/mcp 端点", detail="pat_scope"),
        )
    pid = request.path_params.get("pid")
    if pid is None:
        return
    route = request.scope.get("route")
    await _check_access(request, user, pid, required_role(request.method, route.path if route is not None else None))


async def check_access(request: Request, user, pid: str, need: str) -> None:
    """pid 不在路径里（表单 / 请求体指向另一案）时手工校验；off 直接返回。"""
    if not config.AUTH_ON:
        return
    await _check_access(request, user, pid, need)


def require_role(role: str):
    """单路由显式门槛（比 project_access 的默认更高时用）。"""
    if role not in ROLE_RANK:
        raise ValueError(role)

    async def dep(request: Request, user: CurrentUser) -> None:
        if not config.AUTH_ON:
            return
        await _check_access(request, user, request.path_params["pid"], role)

    return dep


async def require_login(user: CurrentUser) -> None:
    """无 pid 的登录态路由（/api/notify、/api/deadlines、/api/admin/*）的路由级依赖：on 且匿名 ⇒ 401；off 放行。"""
    if config.AUTH_ON and user is None:
        raise login_required()


async def require_superuser(user: CurrentUser) -> None:
    """机构级路由（/api/admin/audit、settings、ai-usage）：on 且非超管 ⇒ 403 detail=superuser；off 放行。"""
    if not config.AUTH_ON:
        return
    if user is None:
        raise login_required()
    if not user.is_superuser:
        raise forbidden_superuser()


async def require_org_editor(user: CurrentUser) -> None:
    """机构级共享资源的写门槛（全局 /api/templates 写路由）：on 且匿名 ⇒ 401；
    登录者需在任一案持 editor+ 角色（或超管），纯 viewer/reviewer ⇒ 403。"""
    if not config.AUTH_ON:
        return
    if user is None:
        raise login_required()
    if user.is_superuser:
        return
    from app.auth import acl

    if not role_at_least(await acl.max_role_for(user.id), "editor"):
        raise HTTPException(403, error_detail("forbidden", "需要编辑者及以上角色", detail="editor"))


def forbidden_superuser():
    return HTTPException(403, error_detail("forbidden", "机构管理仅机构管理员可用", detail="superuser"))


async def check_download_allowed(pid: str, user, request: Request | None = None) -> None:
    """allow_download=False 时拦截非 owner/非超管下载源文件与导出产物；owner/superuser 始终豁免。"""
    if not config.AUTH_ON:
        return
    if user is not None and user.is_superuser:
        return
    if user is not None and await my_role(pid, user, request=request) == "owner":
        return
    from app.auth import access

    settings = await access.get_settings(pid)
    if not settings.get("allow_download", True):
        raise HTTPException(403, error_detail("forbidden", "此文档已关闭下载权限", detail="allow_download"))


async def check_comment_allowed(pid: str, user, request: Request | None = None) -> None:
    """allow_comment=False 时拦截 viewer/reviewer 创建或回复批注；owner/editor/agent/superuser 豁免。"""
    if not config.AUTH_ON or user is None or user.is_superuser:
        return
    role = await my_role(pid, user, request=request)
    if role_at_least(role, "editor"):
        return
    from app.auth import access

    settings = await access.get_settings(pid)
    if not settings.get("allow_comment", True):
        raise HTTPException(403, error_detail("forbidden", "当前项目协作设置已关闭批注权限", detail="allow_comment"))
