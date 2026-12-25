# -*- coding: utf-8 -*-
"""Phase 0 后端安全 P0 热修回归测试。

覆盖：
1. latexmk 选项注入（P0-B1）：拒绝 `-` 开头/危险字符路径，且 argv 主文件前必含 `--`。
2. LaTeX / LuaLaTeX / latexdiff / Pandoc 沙箱（P0-B2）：env 限制、lualatex 开关、静态越界包含扫描、docx_export 环境隔离。
3. Docker Pandoc shell 注入（P0-B3）：含 `;id` / `$(whoami)` 的文件名走 `--entrypoint pandoc` 无 `sh -c`。
4. SSRF 与凭据泄露（P0-B4）：user_ai / latex_git 拦截私有地址、上游错误脱敏、_run_git 白名单环境与禁重定向、同域换仓不复用 PAT。
5. Demo 隔离与首用户超管锁死（P0-B5）：Demo 后首个真实注册用户获超管；Demo 调高危接口均 403；项目配额上限。
6. Multipart OOM 与 ZIP 炸弹：超大流式上传 413；伪造头部 `file_size` 的 ZIP 炸弹按真实解压字节拦截。
"""
from __future__ import annotations

import asyncio
import importlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import zipfile
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient


def _boot_app(tmp_path, monkeypatch, request, *, auth_on: bool = False, demo_mode: bool = False):
    proj = tmp_path / "projects"
    proj.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("PAPER_STUDIO_PROJECTS_DIR", str(proj))
    monkeypatch.setenv("PAPER_STUDIO_AUTH", "on" if auth_on else "off")
    monkeypatch.setenv("PAPER_STUDIO_DEMO_MODE", "on" if demo_mode else "off")
    monkeypatch.setenv("PAPER_STUDIO_SECRET", "p0-hardening-test-secret-padding-0123456789abcdef")
    monkeypatch.setenv("PAPER_STUDIO_LEGACY_DATABASE_URL", f"sqlite:///{tmp_path}/studio.db")
    monkeypatch.setenv("PAPER_STUDIO_DOCX_EXPORT", "on")
    monkeypatch.setenv("PAPER_STUDIO_DOCX_EXPORT_RUNTIME", "local")

    saved = {k: m for k, m in sys.modules.items() if k == "app" or k.startswith("app.")}

    def _restore():
        for k in [k for k in sys.modules if k == "app" or k.startswith("app.")]:
            del sys.modules[k]
        sys.modules.update(saved)

    request.addfinalizer(_restore)
    for name in list(sys.modules):
        if name == "app" or name.startswith("app."):
            del sys.modules[name]
    import app.main as main_mod

    importlib.reload(main_mod)
    return main_mod.app, main_mod.store, proj


def _seed_latex_dir(
    projects_dir, pid: str = "sec-paper", main: str = "main.tex", engine: str = "xelatex", tex: str | None = None
):
    pdir = projects_dir / pid
    pdir.mkdir(parents=True, exist_ok=True)
    main_path = pdir / main
    main_path.parent.mkdir(parents=True, exist_ok=True)
    main_path.write_text(
        tex or "\\documentclass{article}\n\\begin{document}\nhello\n\\end{document}\n",
        encoding="utf-8",
    )
    (pdir / "refs.bib").write_text("@misc{k, title={t}}\n", encoding="utf-8")
    (pdir / "studio.json").write_text(
        json.dumps(
            {
                "document_type": "paper",
                "source_format": "latex",
                "title": "安全测试论文",
                "latex": {"main": main, "engine": engine},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return pdir


# ---------------- 1. P0-B1: latexmk option injection ----------------


@pytest.mark.parametrize(
    "bad_path",
    [
        "-pdflatex=id.tex",
        "sub/-evil.tex",
        "bad;id.tex",
        "bad$(whoami).tex",
        "bad`id`.tex",
        "bad|cat.tex",
        "bad&id.tex",
        "bad\nevil.tex",
    ],
)
def test_p0_b1_rejects_option_and_shell_chars(bad_path):
    from app.domain import latex_build, paper_templates, projects

    with pytest.raises(projects.ProjectError) as e1:
        latex_build._safe_rel(bad_path)
    assert e1.value.status == 400

    with pytest.raises(ValueError):
        projects._normalize_latex_cfg({"main": bad_path, "engine": "xelatex"})

    with pytest.raises(projects.ProjectError) as e3:
        paper_templates._safe_path(bad_path)
    assert e3.value.status == 422


def test_p0_b1_latexmk_argv_has_double_dash(tmp_path, monkeypatch, request):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=False)
    from app.domain import latex_build, latex_diff, latex_history, task_runner

    pdir = _seed_latex_dir(proj, "dd-proj")
    latex_history.commit(str(pdir), "init", force=True)
    sha1 = latex_history.head(str(pdir))
    (pdir / "main.tex").write_text("\\documentclass{article}\n\\begin{document}\nv2\n\\end{document}\n", encoding="utf-8")

    cmds: list[list[str]] = []

    def fake_task(cmd, cwd, timeout_s, log_file=None, env=None, on_proc=None):
        cmds.append(list(cmd))
        with open(os.path.join(cwd, "main.pdf"), "wb") as f:
            f.write(b"%PDF-1.4 stub")
        return 0

    monkeypatch.setattr(task_runner, "run_task", fake_task)
    monkeypatch.setattr(latex_diff, "_latexdiff_bin", lambda: "latexdiff")
    real_run = subprocess.run

    def fake_sub(cmd, *args, stdout=None, **kw):
        if cmd and cmd[0] == "latexdiff":
            assert "--" in cmd
            stdout.write(b"\\documentclass{article}\\begin{document}diff\\end{document}\n")
            return subprocess.CompletedProcess(cmd, 0)
        return real_run(cmd, *args, stdout=stdout, **kw)

    monkeypatch.setattr(subprocess, "run", fake_sub)

    res = latex_build.run_build(store, "dd-proj", engine="xelatex")
    assert res["status"] == "ok"
    assert "--" not in cmds[-1]
    assert cmds[-1][-1] == "./main.tex"

    diff_res = latex_diff.generate_diff_pdf(store, "dd-proj", sha1)
    assert diff_res["status"] == "ok"
    assert "--" not in cmds[-1]
    assert cmds[-1][-1] == "./main.tex"


# ---------------- 2. P0-B2: TeX / LuaLaTeX / Pandoc sandbox ----------------


def test_p0_b2_env_lualatex_and_unsafe_includes(tmp_path, monkeypatch, request):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=True)
    from app import config
    from app.domain import docx_export, latex_build, latex_diff, latex_history, latex_word, task_runner
    from app.domain.projects import ProjectError

    monkeypatch.setenv("PAPER_STUDIO_SECRET", "top-secret-must-not-leak")
    env = latex_build._build_env(str(tmp_path))
    assert env["openin_any"] == "p"
    assert env["openout_any"] == "p"
    assert env["shell_escape"] == "f"
    assert env["shell_escape_commands"] == ""
    assert "PAPER_STUDIO_SECRET" not in env

    # AUTH_ON=True 默认关闭 lualatex
    assert config.ALLOW_LUALATEX is False
    pdir = _seed_latex_dir(proj, "lua-proj", engine="lualatex")
    latex_history.commit(str(pdir), "init", force=True)
    sha1 = latex_history.head(str(pdir))
    monkeypatch.setattr(latex_diff, "_latexdiff_bin", lambda: "latexdiff")

    with pytest.raises(ProjectError) as e_build:
        latex_build.run_build(store, "lua-proj")
    assert e_build.value.status == 422 and "lualatex" in str(e_build.value)

    with pytest.raises(ProjectError) as e_diff:
        latex_diff.generate_diff_pdf(store, "lua-proj", sha1)
    assert e_diff.value.status == 422 and "lualatex" in str(e_diff.value)

    real_which = shutil.which
    monkeypatch.setattr(
        docx_export.shutil,
        "which",
        lambda n: "/usr/bin/pandoc" if n == "pandoc" else real_which(n),
    )

    # 静态越界包含扫描拦截（编译 / diff / docx_export / latex_word）
    for snippet in (r"\input{/etc/passwd}", r"\verbatiminput{../../studio.db}", r"\openin\f=/etc/passwd"):
        bdir = _seed_latex_dir(
            proj,
            "inc-proj",
            engine="xelatex",
            tex=f"\\documentclass{{article}}\n\\begin{{document}}\n{snippet}\n\\end{{document}}\n",
        )
        latex_history.commit(str(bdir), f"s-{len(snippet)}", force=True)
        with pytest.raises(ProjectError) as ei:
            latex_build.run_build(store, "inc-proj", engine="xelatex")
        assert ei.value.status == 422

        with pytest.raises(ProjectError) as ed:
            latex_word.export_word(store, "inc-proj")
        assert ed.value.status == 422

        with pytest.raises(ProjectError) as ex:
            docx_export.export_docx(store, "inc-proj")
        assert ex.value.status == 422

    # 注释行里的示例不得误伤；docx_export 本地模式不得泄露 PAPER_STUDIO_SECRET 且支持子目录主文件
    _seed_latex_dir(
        proj,
        "sub-proj",
        main="sub/paper.tex",
        engine="xelatex",
        tex="\\documentclass{article}\n% \\input{/etc/passwd}\n\\begin{document}\nok\n\\end{document}\n",
    )
    seen_env: dict[str, str] = {}
    seen_cmd: list[str] = []

    def fake_pandoc(cmd, cwd, timeout_s, log_file=None, env=None, on_proc=None):
        seen_env.update(env or {})
        seen_cmd.extend(cmd)
        return 1

    monkeypatch.setattr(task_runner, "run_task", fake_pandoc)
    docx_export.export_docx(store, "sub-proj")
    assert "PAPER_STUDIO_SECRET" not in seen_env
    assert "--resource-path" in seen_cmd
    assert seen_cmd[-2:] == ["--", "sub/paper.tex"]


# ---------------- 3. P0-B3: Docker pandoc shell injection ----------------


def test_p0_b3_docker_pandoc_no_shell_for_evil_names(tmp_path, monkeypatch, request):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=False)
    from app import config
    from app.domain import docx_export, latex_word

    monkeypatch.setattr(config, "DOCX_EXPORT_RUNTIME", "docker")
    monkeypatch.setattr(docx_export.shutil, "which", lambda _n: "/usr/bin/docker")
    monkeypatch.setattr(latex_word.shutil, "which", lambda _n: "/usr/bin/docker")

    # 即使绕过 settings.latex.main 校验（例如直接篡改磁盘或恶意 .bib 文件名），Docker 层也绝不经 sh -c
    evil_name = "paper;id$(whoami).tex"
    pdir = _seed_latex_dir(proj, "docker-sec", main="main.tex")
    (pdir / evil_name).write_text("\\documentclass{article}\n\\begin{document}\nhello\n\\end{document}\n", encoding="utf-8")
    (pdir / "refs$(id).bib").write_text("@misc{k, title={t}}\n", encoding="utf-8")
    orig_get = store.get

    def spoof_get(pid):
        p = orig_get(pid)
        if pid == "docker-sec":
            p.settings = {**p.settings, "latex": {"main": evil_name, "engine": "xelatex"}}
        return p

    monkeypatch.setattr(store, "get", spoof_get)

    captured: list[list[str]] = []

    def fake_run(cmd, **kw):
        captured.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 1, "", "mocked")

    monkeypatch.setattr(subprocess, "run", fake_run)

    docx_export.export_docx(store, "docker-sec")
    latex_word.export_word(store, "docker-sec")
    assert len(captured) == 2
    for cmd in captured:
        assert "--entrypoint" in cmd
        ep_idx = cmd.index("--entrypoint")
        assert cmd[ep_idx + 1] == "pandoc"
        assert "sh" not in cmd
        assert "-c" not in cmd
        assert any(evil_name in part for part in cmd)


# ---------------- 4. P0-B4: SSRF + Git env/redirects/PAT ----------------


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1/v1",
        "http://169.254.169.254/latest/meta-data",
        "https://10.0.0.1/api",
        "https://192.168.1.1/v1",
        "http://localhost:11434/v1",
        "http://onlyoffice/v1",
        "http://[::1]:8000/v1",
    ],
)
def test_p0_b4_ssrf_blocked_in_ai_and_git(tmp_path, monkeypatch, request, bad_url):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=False)
    monkeypatch.delenv("PAPER_STUDIO_ALLOW_PRIVATE_EGRESS", raising=False)
    from app.domain import latex_git, user_ai
    from app.domain.projects import ProjectError

    # user_ai BYOK
    with pytest.raises(HTTPException) as ea:
        user_ai.save_user_provider(
            "u1",
            SimpleNamespace(
                model_dump=lambda: {
                    "base_url": bad_url,
                    "api_key": "sk-test-1234",
                    "model_interactive": "m1",
                    "model_heavy": "",
                    "model_fallback": "",
                }
            ),
        )
    assert ea.value.status_code == 422

    # latex_git
    _seed_latex_dir(proj, "git-ssrf")
    project = store.get("git-ssrf")
    with pytest.raises(ProjectError) as eg:
        latex_git.save_remote(project, bad_url.replace("http://", "https://"), "main", "tok")
    assert eg.value.status == 422


def test_p0_b4_git_env_redirects_pat_and_ai_error_sanitize(tmp_path, monkeypatch, request):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=False)
    import socket

    from app.ai.client import _http_error
    from app.domain import latex_git
    from app.domain.projects import ProjectError

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("140.82.121.3", port or 443))],
    )
    monkeypatch.setenv("PAPER_STUDIO_SECRET", "super-secret-env-value")
    captured: dict = {}

    def fake_run(cmd, **kw):
        captured["cmd"] = list(cmd)
        captured["env"] = dict(kw.get("env") or {})
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(latex_git.shutil, "which", lambda _n: "git")
    monkeypatch.setattr(latex_git.subprocess, "run", fake_run)

    latex_git._run_git(str(tmp_path), "status")
    assert "PAPER_STUDIO_SECRET" not in captured["env"]
    assert "http.followRedirects=false" in captured["cmd"]

    # 同域切换仓库路径不复用旧 PAT
    _seed_latex_dir(proj, "git-pat")
    project = store.get("git-pat")
    latex_git.save_remote(project, "https://github.com/org/repo-a.git", "main", "pat-secret-a")
    row = latex_git.save_remote(project, "https://github.com/org/repo-b.git", "main", "")
    assert row["token"] == ""

    # _audit_remote_tree 拦截大小写无关内部路径与 - 开头路径段
    def bad_tree(_dir, *args, **kw):
        out = "100644 blob x\tStudio.JSON\x00100644 blob y\t-evil.tex\x00"
        return subprocess.CompletedProcess(args, 0, out, "")

    monkeypatch.setattr(latex_git, "_run_git", bad_tree)
    with pytest.raises(ProjectError) as et:
        latex_git._audit_remote_tree(str(tmp_path), "refs/remotes/origin/main", {"token": ""})
    assert et.value.status == 422

    # 上游 HTML 错误响应体脱敏
    req = httpx.Request("POST", "https://api.example.com/v1/chat/completions")
    resp = httpx.Response(
        500, headers={"content-type": "text/html"}, text="<html>SECRET_INTERNAL_STACK</html>", request=req
    )
    err = _http_error(httpx.HTTPStatusError("err", request=req, response=resp))
    assert "SECRET_INTERNAL_STACK" not in str(err)
    assert "500" in str(err)


# ---------------- 5. P0-B5: Demo isolation & first-user superuser ----------------


def test_p0_b5_demo_isolation_and_first_real_user_superuser(tmp_path, monkeypatch, request):
    app, _store, _proj = _boot_app(tmp_path, monkeypatch, request, auth_on=True, demo_mode=True)
    demo_c = TestClient(app)

    # 先发生 demo-login，Demo 永不为超管
    r_demo = demo_c.post("/api/auth/demo-login")
    assert r_demo.status_code in (200, 204), r_demo.text
    demo_me = demo_c.get("/api/users/me").json()
    assert demo_me["is_superuser"] is False
    demo_projects = demo_c.get("/api/projects").json()
    pid = demo_projects[0]["id"]

    # 随后注册的第一个真实用户必须正确获得 is_superuser=True
    real_c = TestClient(app)
    r_reg = real_c.post("/api/auth/register", json={"email": "first-admin@example.com", "password": "StrongPassword!1"})
    assert r_reg.status_code in (200, 201), r_reg.text
    assert r_reg.json()["is_superuser"] is True

    # 第二个真实用户不得成为超管
    second_c = TestClient(app)
    r_reg2 = second_c.post("/api/auth/register", json={"email": "member@example.com", "password": "StrongPassword!2"})
    assert r_reg2.status_code in (200, 201), r_reg2.text
    assert r_reg2.json()["is_superuser"] is False

    # Demo 账号高危操作全部 403
    assert demo_c.post("/api/tokens", json={"name": "t"}).status_code == 403
    assert demo_c.get("/api/tokens").status_code == 403
    assert demo_c.put(
        "/api/ai/my-provider",
        json={"base_url": "https://api.example.com/v1", "api_key": "sk-demo", "model_interactive": "m"},
    ).status_code == 403
    assert demo_c.put("/api/zotero/credentials", json={"api_key": "z", "zotero_user_id": "1"}).status_code == 403
    assert demo_c.put(
        f"/api/projects/{pid}/latex/git/remote",
        json={"url": "https://github.com/u/r.git", "branch": "main", "token": "t"},
    ).status_code == 403
    assert demo_c.put("/api/users/me", json={"display_name": "hacked"}).status_code == 403
    assert demo_c.put(
        f"/api/projects/{pid}/members",
        json={"email": "first-admin@example.com", "role": "viewer"},
    ).status_code == 403
    assert demo_c.post(
        f"/api/projects/{pid}/invites",
        json={"email": "someone@example.com", "role": "viewer"},
    ).status_code == 403
    assert demo_c.post(f"/api/projects/{pid}/public-links", json={"scope": "read"}).status_code == 403

    # Demo 项目配额上限（默认已有 1 个，再建 2 个成功，第 4 个 403）
    assert demo_c.post("/api/projects", json={"id": "d-p2", "title": "p2"}).status_code == 201
    assert demo_c.post("/api/projects", json={"id": "d-p3", "title": "p3"}).status_code == 201
    assert demo_c.post("/api/projects", json={"id": "d-p4", "title": "p4"}).status_code == 403


# ---------------- 6. Bounded streaming multipart & ZIP bomb ----------------


def _make_spoofed_zip_bomb(member_name: str, real_size: int) -> bytes:
    """构造 ZIP：本地与中央目录均伪造 file_size=1，但真实解压大小 = real_size。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr(member_name, b"A" * real_size)
    raw = bytearray(buf.getvalue())
    # Local file header: signature PK\x03\x04, uncompressed size at offset 22 (4 bytes LE)
    lfh = raw.find(b"PK\x03\x04")
    assert lfh >= 0
    struct.pack_into("<I", raw, lfh + 22, 1)
    # Central directory header: signature PK\x01\x02, uncompressed size at offset 24 (4 bytes LE)
    cdh = raw.find(b"PK\x01\x02")
    assert cdh >= 0
    struct.pack_into("<I", raw, cdh + 24, 1)
    return bytes(raw)


def test_p0_6_bounded_multipart_and_zip_bomb(tmp_path, monkeypatch, request):
    _app, store, proj = _boot_app(tmp_path, monkeypatch, request, auth_on=False)
    from app import config
    from app.domain import latex_files, latex_import, latex_import_docx, paper_templates
    from app.domain.projects import ProjectError
    from app.routes import read_bounded

    class FakeUpload:
        filename = "huge.bin"

        def __init__(self, total: int):
            self._left = total

        async def read(self, n: int = -1) -> bytes:
            if self._left <= 0:
                return b""
            take = self._left if n < 0 else min(self._left, n)
            self._left -= take
            return b"x" * take

    with pytest.raises(HTTPException) as eh:
        asyncio.run(read_bounded(FakeUpload(2048), "content", 1024, chunk_size=256))
    assert eh.value.status_code == 413

    # 1) 真实伪造头部 file_size=1 的 2MB ZIP：绝不通过（Python 3.13 ZipExtFile 提前报 Bad CRC -> 422）
    bomb_tex_spoof = _make_spoofed_zip_bomb("main.tex", 2 * 1024 * 1024)
    with pytest.raises(latex_import.ImportRejected) as e_spoof:
        latex_import.stage_zip("spoof.zip", bomb_tex_spoof)
    assert e_spoof.value.status in (413, 422)

    # 2) 绕过头部预检（模拟流式解压超限）：即使头部声明极小，真实解压超过 1MB 必抛 413
    monkeypatch.setattr(config, "IMPORT_MAX_FILE_MB", 1)
    monkeypatch.setattr(config, "IMPORT_MAX_TOTAL_MB", 1)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("main.tex", b"A" * (2 * 1024 * 1024))
    bomb_tex = buf.getvalue()

    real_zip_file = zipfile.ZipFile

    import copy as _copy

    class LyingInfoZipFile(real_zip_file):
        def infolist(self):
            out = []
            for info in super().infolist():
                fake = _copy.copy(info)
                fake.file_size = 1
                out.append(fake)
            return out

        def getinfo(self, name):
            fake = _copy.copy(super().getinfo(name))
            fake.file_size = 1
            return fake

        def open(self, name, mode="r", pwd=None, force_zip64=False):
            if isinstance(name, zipfile.ZipInfo):
                real_info = super().getinfo(name.filename)
                return super().open(real_info, mode=mode, pwd=pwd, force_zip64=force_zip64)
            return super().open(name, mode=mode, pwd=pwd, force_zip64=force_zip64)

    monkeypatch.setattr(zipfile, "ZipFile", LyingInfoZipFile)

    with pytest.raises(latex_import.ImportRejected) as e_imp:
        latex_import.stage_zip("bomb.zip", bomb_tex)
    assert e_imp.value.status == 413

    with pytest.raises(ProjectError) as e_tpl:
        paper_templates._latex_files(bomb_tex, "main.tex")
    assert e_tpl.value.status == 413

    _seed_latex_dir(proj, "zip-bomb-proj")
    project = store.get("zip-bomb-proj")
    monkeypatch.setattr(latex_files, "UPLOAD_MAX_BYTES", 1024 * 1024)
    monkeypatch.setattr(latex_files, "ZIP_MERGE_MAX_TOTAL", 1024 * 1024)
    with pytest.raises(ProjectError) as e_merge:
        latex_files.merge_zip(project, bomb_tex)
    assert e_merge.value.status == 413

    buf_d = io.BytesIO()
    with real_zip_file(buf_d, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("word/document.xml", b"A" * (2 * 1024 * 1024))
    bomb_docx = buf_d.getvalue()
    monkeypatch.setattr(config, "WORD_MAX_BYTES", 1024 * 1024)
    with pytest.raises(latex_import.ImportRejected) as e_docx:
        latex_import_docx._cjk_sniff(bomb_docx)
    assert e_docx.value.status == 413
