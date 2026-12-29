# -*- coding: utf-8 -*-
"""POST /api/projects/{pid}/critic（修订标记）+ /comments CRUD/replies/resolve/reopen（07 §4.2，W5 R-REV-02）。

author 来自 auth.current_user：off ⇒ {id:null, name:"本机"}；on ⇒ {id:str(user.id), name:display_name|email}。
GET /comments 在返回前按当前 AST 重锚（结构不成立时原样返回）；筛选参数 author / status / source / mention。
正文含 `@名字` ⇒ 解析 mentions；AUTH=on 时对成员 display_name / email / user_id 匹配，命中 ⇒ emit comment.mention
（events.py 的枚举名；规格 R-REV-03 写作 comment.mentioned）；off 时无成员表，只记 mentions 不发事件。
"""

import asyncio
import logging
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from app import auth, config
from app.auth import CurrentUser, forbidden, my_role, role_at_least
from app.domain import comments as store_mod
from app.domain import events, latex_build, latex_issues
from app.domain import rebuttal as rebuttal_mod
from app.domain.comments import Anchor, Author, Comment
from app.errors import error_detail

router = APIRouter(prefix="/api/projects/{pid}", tags=["review"])
log = logging.getLogger("paper_studio.review")


class AnchorIn(BaseModel):
    """{block_id, line, quote} | {book, block_id, line_start, line_end?, quote?} | {file}。"""

    block_id: str = ""
    line: int | None = None
    quote: str = ""
    book: Literal["abstract", "claims", "description"] | None = None
    line_start: int | None = None
    line_end: int | None = None
    file: str | None = None
    # LaTeX 文件锚点：创建时的服务器文件 sha；服务端据此做版本校验（不匹配 409）
    sha: str | None = None

    def to_anchor(self) -> Anchor:
        if self.file is None and not self.block_id:
            raise HTTPException(422, "锚点需要 block_id 或 file")
        return store_mod.anchor_from_dict(self.model_dump(exclude_none=True))


class CommentIn(BaseModel):
    anchor: AnchorIn
    # 与 schemas.PublicCommentIn/NoteIn 同口径（4000）：站内批注此前无上限，客户端批注早就有
    body: str = Field(min_length=1, max_length=4000)
    source: Literal["human", "ai"] = "human"


class CommentPatch(BaseModel):
    body: str | None = Field(default=None, max_length=4000)
    anchor: AnchorIn | None = None

    @field_validator("body")
    @classmethod
    def _body_non_empty(cls, v: str | None) -> str | None:
        if v is not None and not v.strip():
            raise ValueError("批注正文不能为空")
        return v


class ReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    source: Literal["human", "ai"] = "human"


class ResolveIn(BaseModel):
    resolved: bool = True


def _author(user) -> Author:
    if user is None:
        return store_mod.LOCAL_AUTHOR
    return Author(id=str(user.id), name=user.display_name or user.email)


def _project_dir(request: Request, pid: str) -> str:
    return request.app.state.store.get(pid).dir


def _validate_latex_anchor(request: Request, pid: str, anchor: AnchorIn) -> None:
    """LaTeX 文件锚点（带 sha）创建校验（w21）：
    项目须为 latex 档案；file 必须是工程内可编辑文本文件；行号界内；
    客户端 sha 与当前服务器 sha 不一致 ⇒ 409（提示刷新定位）。不匹配即拒绝，绝不静默落锚。"""
    if anchor.sha is None:
        return  # 非 LaTeX 锚点（patent/file 旧形状）走原有路径
    store = request.app.state.store
    project = store.get(pid)
    if project.settings.get("source_format") != "latex":
        raise HTTPException(422, "带 sha 的文件锚点仅适用于 LaTeX 工程")
    if not anchor.file:
        raise HTTPException(422, "LaTeX 锚点必须带文件路径")
    latex_build._require_latex_project(store, pid)
    text = latex_build.read_source_file(project, anchor.file)  # 路径/扩展名/存在性校验
    line_count = text.count(chr(10)) + 1
    lo = anchor.line_start if anchor.line_start is not None else anchor.line
    hi = anchor.line_end if anchor.line_end is not None else lo
    if lo is None or lo < 1 or hi is None or hi < lo or hi > line_count:
        raise HTTPException(422, f"行号越界：文件共 {line_count} 行")
    current = latex_build.source_file_sha(project, anchor.file)
    if current != anchor.sha:
        raise HTTPException(
            409,
            {"kind": "stale", "message": "文件已在批注创建后被修改（版本不一致）。请刷新文件后重新定位创建。"},
        )
    if not (anchor.quote or "").strip():
        src_lines = text.splitlines()
        if 1 <= lo <= len(src_lines):
            anchor.quote = src_lines[lo - 1].strip()[:200]


def _load(request: Request, pid: str) -> tuple[str, list[Comment]]:
    d = _project_dir(request, pid)
    return d, store_mod.load(d)


def _get(comments: list[Comment], cid: str) -> Comment:
    c = store_mod.find(comments, cid)
    if c is None:
        raise HTTPException(404, "批注不存在")
    return c


async def _comment_perm(pid: str, user, c: Comment, need: str) -> None:
    """批注写操作权属：作者本人，或本案 need 及以上角色；客户批注（author.id=None）只能角色管。
    AUTH off / 匿名 ⇒ 本机单人态放行；成员身份已由 project_access 兜过底。"""
    if not config.AUTH_ON or user is None or user.is_superuser:
        return
    if c.author.id is not None and c.author.id == str(user.id):
        return
    if not role_at_least(await my_role(pid, user), need):
        raise forbidden(need)


async def mentioned_user_ids(pid: str, mentions: list[str]) -> list[str]:
    """成员表里 display_name / email / user_id / email 本地段与 @名字 相同者；off 或无匹配 ⇒ []。
    @名字 命中多个不同成员（重名 / 本地段撞名）⇒ 该条跳过，不盲发。"""
    if not mentions or not config.AUTH_ON:
        return []
    from app.auth import acl

    candidates = {
        m["user_id"]: {m["display_name"], m["email"], m["user_id"], m["email"].split("@", 1)[0]}
        for m in await acl.list_members(pid)
    }
    out: list[str] = []
    for name in mentions:
        hits = [uid for uid, tokens in candidates.items() if name in tokens]
        if len(hits) == 1 and hits[0] not in out:
            out.append(hits[0])
    return out


def emit_mentions_for(pid: str, user, data: dict) -> None:
    events.emit("comment.mention", pid=pid, actor=events.actor_of(user), data=data)


async def emit_mentions(
    pid: str,
    user,
    c: Comment,
    body_mentions: list[str],
    reply_id: str | None = None,
    snippet: str = "",
) -> list[str]:
    ids = await mentioned_user_ids(pid, body_mentions)
    if ids:
        # cid 是 notify 契约键（notify docstring comment.mention {cid,...}）；comment_id 保留做台账/调试可读
        emit_mentions_for(
            pid,
            user,
            {
                "cid": c.id,
                "comment_id": c.id,
                "reply_id": reply_id,
                "mentions": body_mentions,
                "user_ids": ids,
                "block_id": c.anchor.block_id,
                "file": c.anchor.file,
                "snippet": (snippet or c.body or "")[:120],
            },
        )
    return ids


def _reanchor_latex_line(lines: list[str], quote: str, orig_line: int) -> int | None:
    """在更新后的 LaTeX 源码中按 quote 寻找最靠近原行号的新行号（1-based）；未命中返回 None。"""
    q = quote.strip()
    if not q:
        return None
    exact = [i for i, ln in enumerate(lines, 1) if ln.strip() == q]
    cands = exact or [i for i, ln in enumerate(lines, 1) if q in ln]
    if not cands:
        return None
    return min(cands, key=lambda ln: (abs(ln - orig_line), ln))


def load_reanchored(store, pid: str) -> list[Comment]:
    project = store.get(pid)
    comments = store_mod.load(project.dir)
    if project.settings.get("source_format") == "latex":
        sha_cache: dict[str, str | None] = {}
        lines_cache: dict[str, list[str] | None] = {}
        for c in comments:
            a = c.anchor
            if a.sha is not None and a.file:
                if a.file not in sha_cache:
                    sha_cache[a.file] = latex_build.source_file_sha(project, a.file)
                cur = sha_cache[a.file]
                if cur == a.sha:
                    a.stale = False
                else:
                    if a.file not in lines_cache:
                        try:
                            lines_cache[a.file] = latex_build.read_source_file(project, a.file).splitlines()
                        except Exception:  # noqa: BLE001
                            lines_cache[a.file] = None
                    src_lines = lines_cache[a.file]
                    orig_line = a.line_start or a.line or 1
                    new_line = _reanchor_latex_line(src_lines, a.quote, orig_line) if src_lines is not None else None
                    if new_line is not None:
                        delta = new_line - orig_line
                        a.line = new_line
                        if a.line_start is not None:
                            a.line_start = new_line
                        if a.line_end is not None:
                            a.line_end = max(new_line, a.line_end + delta)
                        a.stale = False
                    else:
                        a.stale = True
    return comments


@router.get("/comments")
async def list_comments(
    pid: str,
    request: Request,
    author: str | None = None,
    status: Literal["open", "resolved", "all"] = "all",
    source: Literal["human", "ai", "client"] | None = None,
    mention: str | None = None,
):
    comments = await asyncio.to_thread(load_reanchored, request.app.state.store, pid)
    return [
        c.to_dict() for c in store_mod.select(comments, author=author, status=status, source=source, mention=mention)
    ]


@router.post("/comments", status_code=201)
async def create_comment(pid: str, body: CommentIn, request: Request, user: CurrentUser):
    await auth.check_comment_allowed(pid, user, request=request)
    await asyncio.to_thread(_validate_latex_anchor, request, pid, body.anchor)
    d = _project_dir(request, pid)

    def _write() -> Comment:
        with store_mod.file_lock(d):  # R92：跨进程（stdio MCP）同写 comments.json——锁内重读+改写
            comments = store_mod.load(d)
            c = store_mod.create(body.anchor.to_anchor(), body.body, _author(user), source=body.source)
            comments.append(c)
            store_mod.save(d, comments)
            return c

    async with store_mod.ledger_lock(d):
        c = await asyncio.to_thread(_write)
    mentioned = await emit_mentions(pid, user, c, c.mentions, snippet=body.body)
    events.emit(
        "comment.created",
        pid=pid,
        actor=events.actor_of(user),
        data={"cid": c.id, "reply_id": None, "is_reply": False, "snippet": body.body[:120], "mentioned_ids": mentioned},
    )
    return c.to_dict()


@router.patch("/comments/{cid}")
async def update_comment(pid: str, cid: str, body: CommentPatch, request: Request, user: CurrentUser):
    if body.anchor is not None:
        await asyncio.to_thread(_validate_latex_anchor, request, pid, body.anchor)
    d = _project_dir(request, pid)
    async with store_mod.ledger_lock(d):
        comments = await asyncio.to_thread(store_mod.load, d)
        c = _get(comments, cid)
        await _comment_perm(pid, user, c, "editor")
        before = set(c.mentions)

        def _write() -> Comment:
            with store_mod.file_lock(d):  # R92：perm 检查过后锁内重读——他进程删/改不丢
                rows = store_mod.load(d)
                item = _get(rows, cid)
                store_mod.update(item, body.body, body.anchor.to_anchor() if body.anchor else None)
                store_mod.save(d, rows)
                return item

        c = await asyncio.to_thread(_write)
    await emit_mentions(pid, user, c, [m for m in c.mentions if m not in before], snippet=body.body)
    return c.to_dict()


@router.delete("/comments/{cid}", status_code=204)
async def delete_comment(pid: str, cid: str, request: Request, user: CurrentUser):
    d = _project_dir(request, pid)
    async with store_mod.ledger_lock(d):
        comments = await asyncio.to_thread(store_mod.load, d)
        c = _get(comments, cid)
        await _comment_perm(pid, user, c, "editor")

        def _write() -> None:
            with store_mod.file_lock(d):
                rows = store_mod.load(d)
                _get(rows, cid)  # 锁外窗内他进程已删 → 404
                store_mod.save(d, [x for x in rows if x.id != cid])

        await asyncio.to_thread(_write)
    return None


@router.post("/comments/{cid}/replies")
async def reply_comment(pid: str, cid: str, body: ReplyIn, request: Request, user: CurrentUser):
    await auth.check_comment_allowed(pid, user, request=request)
    d = _project_dir(request, pid)

    def _write() -> Comment:
        with store_mod.file_lock(d):
            rows = store_mod.load(d)
            item = store_mod.reply(_get(rows, cid), body.body, _author(user), source=body.source)
            store_mod.save(d, rows)
            return item

    async with store_mod.ledger_lock(d):
        c = await asyncio.to_thread(_write)
    r = c.replies[-1]
    mentioned = await emit_mentions(pid, user, c, r.mentions, reply_id=r.id, snippet=body.body)
    events.emit(
        "comment.created",
        pid=pid,
        actor=events.actor_of(user),
        data={
            "cid": c.id,
            "reply_id": r.id,
            "is_reply": True,
            "parent_author_id": c.author.id,
            "snippet": body.body[:120],
            "mentioned_ids": mentioned,
        },
    )
    return c.to_dict()


@router.post("/comments/{cid}/resolve")
async def resolve_comment(pid: str, cid: str, body: ResolveIn, request: Request, user: CurrentUser):
    d = _project_dir(request, pid)
    async with store_mod.ledger_lock(d):
        comments = await asyncio.to_thread(store_mod.load, d)
        c = _get(comments, cid)
        await _comment_perm(pid, user, c, "reviewer")

        def _write() -> Comment:
            with store_mod.file_lock(d):
                rows = store_mod.load(d)
                item = _get(rows, cid)
                store_mod.resolve(item, body.resolved, by=_author(user))
                store_mod.save(d, rows)
                return item

        c = await asyncio.to_thread(_write)
    return c.to_dict()


@router.post("/comments/{cid}/reopen")
async def reopen_comment(pid: str, cid: str, request: Request, user: CurrentUser):
    d = _project_dir(request, pid)
    async with store_mod.ledger_lock(d):
        comments = await asyncio.to_thread(store_mod.load, d)
        c = _get(comments, cid)
        await _comment_perm(pid, user, c, "reviewer")

        def _write() -> Comment:
            with store_mod.file_lock(d):
                rows = store_mod.load(d)
                item = _get(rows, cid)
                store_mod.resolve(item, False, by=_author(user))
                store_mod.save(d, rows)
                return item

        c = await asyncio.to_thread(_write)
    return c.to_dict()


@router.post("/comments/{cid}/promote-to-issue")
async def promote_comment_to_issue(pid: str, cid: str, request: Request, user: CurrentUser):
    await auth.check_access(request, user, pid, "editor")
    project = request.app.state.store.get(pid)
    if project.settings.get("source_format") != "latex":
        raise HTTPException(400, error_detail("project", "仅 LaTeX 工程支持将批注转为编译 Issue"))
    d = project.dir
    def _promote_issue() -> dict:
        with store_mod.file_lock(d):
            comments = store_mod.load(d)
            c = _get(comments, cid)
            if c.linked_issue_id:
                return {"comment": c.to_dict(), "issue_id": c.linked_issue_id, "already_linked": True}
            msg = f"[{c.author.name}] {c.body}".strip()[:400]
            line = c.anchor.line_start or c.anchor.line
            issue = latex_issues.add_issue(project, msg, file=c.anchor.file, line=line)
            c.linked_issue_id = issue["id"]
            c.updated_at = time.time()
            store_mod.save(d, comments)
            return {"comment": c.to_dict(), "issue": issue, "issue_id": issue["id"], "already_linked": False}

    async with store_mod.ledger_lock(d):
        return await asyncio.to_thread(_promote_issue)


@router.post("/comments/{cid}/promote-to-rebuttal")
async def promote_comment_to_rebuttal(pid: str, cid: str, request: Request, user: CurrentUser):
    await auth.check_access(request, user, pid, "editor")
    project = request.app.state.store.get(pid)
    if project.settings.get("document_type") != "paper":
        raise HTTPException(400, error_detail("project", "审稿回复信仅支持论文（paper）项目"))
    d = project.dir

    def _promote_rebuttal() -> dict:
        with store_mod.file_lock(d):
            comments = store_mod.load(d)
            c = _get(comments, cid)
            if c.linked_rebuttal_id:
                return {"comment": c.to_dict(), "item_id": c.linked_rebuttal_id, "already_linked": True}
            line = c.anchor.line_start or c.anchor.line
            loc = None
            if c.anchor.file:
                loc = {"file": c.anchor.file}
                if isinstance(line, int) and 0 < line <= 10**6:
                    loc["line"] = line
            elif c.anchor.block_id.startswith("pdf:page-") and isinstance(c.anchor.line, int) and c.anchor.line > 0:
                loc = {"label": f"PDF 第 {c.anchor.line} 页"}
            reviewer = f"外部导师·{c.author.name}" if c.source == "client" else (c.author.name or "审阅批注")
            try:
                item = rebuttal_mod.append_single_item(
                    d,
                    reviewer=reviewer,
                    category="major",
                    text=c.body,
                    location=loc,
                    comment_ids=[c.id],
                )
            except rebuttal_mod.RebuttalError as e:
                raise HTTPException(e.status, error_detail(e.kind, str(e))) from e
            c.linked_rebuttal_id = item["id"]
            c.updated_at = time.time()
            store_mod.save(d, comments)
            return {"comment": c.to_dict(), "item": item, "item_id": item["id"], "already_linked": False}

    async with store_mod.ledger_lock(d):
        return await asyncio.to_thread(_promote_rebuttal)
