# -*- coding: utf-8 -*-
"""项目便携整档导出 / 导入路由。"""
from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, Field

from app import auth, config
from app.domain import cases, events, project_archive
from app.errors import kind_error

router = APIRouter(tags=["archive"])


class CloneProjectIn(BaseModel):
    title: str | None = Field(default=None, max_length=200)


@router.get("/api/projects/{pid}/archive/export")
async def export_archive(pid: str, request: Request, user: auth.CurrentUser = None):
    project = request.app.state.store.get(pid)
    await auth.check_download_allowed(pid, user, request=request)
    if project.settings.get("source_format") == "latex":
        from app.domain import latex_collab

        await latex_collab.flush_project_rooms(pid)
    payload, encoded_name = await asyncio.to_thread(project_archive.export_project_archive, project)
    return Response(
        payload,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
    )


@router.post("/api/projects/archive/import", dependencies=[Depends(auth.require_login)])
async def import_archive(
    request: Request,
    user: auth.CurrentUser,
    file: Annotated[UploadFile | None, File()] = None,
    preferred_id: str | None = Form(default=None),
):
    if file is None:
        raise kind_error("validation", "请上传 .zip 项目归档文件", detail="file")
    await auth.check_demo_project_quota(user, request.app.state.store)
    max_bytes = config.IMPORT_MAX_UPLOAD_MB * 1024 * 1024
    raw = await file.read(max_bytes + 1)
    proj, restored = await asyncio.to_thread(
        project_archive.import_project_archive,
        request.app.state.store,
        raw,
        preferred_id=preferred_id,
    )
    await auth.grant_owner(proj.id, user)
    cases.ensure_case(proj.dir)
    if user is not None:
        cases.claim_owner(proj.dir, str(user.id), force=True)
    events.emit("case.created", pid=proj.id, actor=events.actor_of(user), data={"title": proj.title, "via": "archive_import"})
    return {
        "project": {
            "id": proj.id,
            "title": proj.title,
            "source_format": proj.settings.get("source_format", "markdown"),
        },
        "restored_files": restored,
    }


@router.post("/api/projects/{pid}/clone")
async def clone_project(
    pid: str,
    request: Request,
    body: CloneProjectIn | None = None,
    user: auth.CurrentUser = None,
):
    """一键克隆项目：复用便携归档白名单清洗导出再导入，隔离原项目凭据与归属。"""
    store = request.app.state.store
    src = store.get(pid)
    await auth.check_download_allowed(pid, user, request=request)
    await auth.check_demo_project_quota(user, store)
    if src.settings.get("source_format") == "latex":
        from app.domain import latex_collab

        await latex_collab.flush_project_rooms(pid)

    new_title = ((body.title if body else None) or "").strip() or f"{src.title or src.id} (副本)"

    def _clone() -> tuple[object, int]:
        payload, _name = project_archive.export_project_archive(src)
        cloned, count = project_archive.import_project_archive(
            store, payload, preferred_id=f"{src.id}-copy"
        )
        store.update_settings(cloned.id, {"title": new_title})
        return store.get(cloned.id), count

    cloned, restored = await asyncio.to_thread(_clone)
    await auth.grant_owner(cloned.id, user)
    cases.ensure_case(cloned.dir)
    if user is not None:
        cases.claim_owner(cloned.dir, str(user.id), force=True)
    events.emit(
        "case.created",
        pid=cloned.id,
        actor=events.actor_of(user),
        data={"title": cloned.title, "via": "clone", "source_pid": pid},
    )
    return {
        "project": {
            "id": cloned.id,
            "title": cloned.title,
            "source_format": cloned.settings.get("source_format", "markdown"),
        },
        "restored_files": restored,
    }
