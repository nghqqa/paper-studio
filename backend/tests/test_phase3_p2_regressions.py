# -*- coding: utf-8 -*-
"""Phase 3（P2 边界缺陷与体验加固）后端回归测试套件。"""
from __future__ import annotations

import asyncio
import io
import json
import os
import zipfile
from types import SimpleNamespace

import lxml.etree as ET
import pytest
from docx import Document
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import config
from app.ai.client import AiClient, Usage
from app.auth.invites import InviteIn
from app.auth.router import MemberIn
from app.domain import (
    ai_quota,
    gbt7714,
    latex_build,
    latex_collab,
    latex_files,
    latex_preflight,
    library,
    library_sources,
    public_share,
    word_citations,
)
from app.domain.docx_post import equations as docx_equations
from app.domain.docx_post import preprocess as docx_preprocess
from app.domain.projects import ProjectStore
from app.routes.charts import ChartIn
from app.routes.comments import CommentPatch

# ---------------- 1 & 2. SyncTeX cwd/env & 三级编译日志诊断 ----------------


def test_synctex_passes_cwd_and_extra_path(tmp_path, monkeypatch):
    seen: dict = {}

    def fake_run(cmd, **kw):
        seen["cmd"] = cmd
        seen["cwd"] = kw.get("cwd")
        seen["env"] = kw.get("env")
        return SimpleNamespace(stdout="SyncTeX result begin\nPage:1\nx:10\ny:20\n", stderr="")

    monkeypatch.setattr(config, "LATEX_EXTRA_PATH", "/custom/texbin")
    monkeypatch.setattr(latex_build.subprocess, "run", fake_run)
    out = latex_build._run_synctex(["view", "-i", "1:0:main.tex", "-o", "main.pdf"], cwd=str(tmp_path))
    assert "Page:1" in out
    assert seen["cwd"] == str(tmp_path)
    assert "/custom/texbin" in (seen["env"] or {}).get("PATH", "")


def test_parse_diagnostics_windows_path_bibtex_warnings_and_badbox(tmp_path):
    bdir = tmp_path / "build1"
    (bdir / "chapters").mkdir(parents=True)
    abs_chap = str(bdir / "chapters" / "intro.tex")
    log = (
        f"{abs_chap}:12: Undefined control sequence.\n"
        "I was expecting a `,' or a `}'---line 45 of file refs.bib\n"
        "ERROR - BibTeX subsystem: syntax error\n"
        "LaTeX Warning: Reference `fig:missing' on page 2 undefined on input line 33.\n"
        "Overfull \\hbox (14.2pt too wide) in paragraph at lines 50--55\n"
    )
    diags = latex_build.parse_diagnostics(log, build_dir=str(bdir), main="main.tex")
    assert any(d["file"] == "chapters/intro.tex" and d["line"] == 12 and d["severity"] == "error" for d in diags)
    assert any(d["file"] == "refs.bib" and d["line"] == 45 and d["severity"] == "error" and "BibTeX:" in d["message"] for d in diags)
    assert any("Biber:" in d["message"] and d["severity"] == "error" for d in diags)
    assert any(d["severity"] == "warning" and d["line"] == 33 for d in diags)
    assert any(d["severity"] == "badbox" and d["line"] == 50 for d in diags)


def test_run_build_keeps_warnings_when_status_ok(tmp_path, monkeypatch):
    store = ProjectStore(str(tmp_path))
    pdir = tmp_path / "warn_ok"
    pdir.mkdir()
    (pdir / "main.tex").write_text("\\documentclass{article}\\begin{document}Hi\\end{document}", encoding="utf-8")
    (pdir / "studio.json").write_text(
        json.dumps({"source_format": "latex", "document_type": "paper", "latex": {"main": "main.tex", "engine": "pdflatex"}}),
        encoding="utf-8",
    )

    def fake_run_task(_cmd, *, cwd, log_file, **_kw):
        (os.path.join(cwd, "main.pdf"))
        with open(os.path.join(cwd, "main.pdf"), "wb") as f:
            f.write(b"%PDF-1.4\n%%EOF")
        with open(os.path.join(cwd, "main.log"), "w", encoding="utf-8") as f:
            f.write("LaTeX Warning: Citation `foo' on page 1 undefined on input line 7.\n")
        with open(log_file, "w", encoding="utf-8") as f:
            f.write("ok\n")
        return 0

    monkeypatch.setattr(latex_build.task_runner, "run_task", fake_run_task)
    res = latex_build.run_build(store, "warn_ok")
    assert res["status"] == "ok"
    assert any(d.get("severity") == "warning" and d.get("line") == 7 for d in res["diagnostics"])


# ---------------- 3. merge_zip .studio 拦截 & 外部删文件驱逐房间 ----------------


def test_merge_zip_rejects_dot_studio_and_collab_evicts_deleted_file(tmp_path):
    pdir = tmp_path / "zip_p"
    pdir.mkdir()
    (pdir / ".studio").mkdir()
    proj = SimpleNamespace(
        id="zip_p",
        dir=str(pdir),
        studio_dir=str(pdir / ".studio"),
        settings={"source_format": "latex"},
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(".studio/glossary.json", "{}")
        zf.writestr("sections/sec1.tex", "Hello")
    res = latex_files.merge_zip(proj, buf.getvalue())
    assert ".studio/glossary.json" in res["skipped_rejected"]
    assert "sections/sec1.tex" in res["added"]

    # 活跃房间对应磁盘文件被外部删除时调度驱逐房间
    async def _run():
        mgr = latex_collab.CollabRoomManager()
        target = pdir / "deleted.tex"
        target.write_text("hi", encoding="utf-8")
        room = await mgr.get_or_create_room(proj, "deleted.tex")
        target.unlink()
        mgr.notify_project_external_write(proj)
        await asyncio.sleep(0.05)
        assert mgr.get_room(proj.id, "deleted.tex") is None
        assert room is not None

    asyncio.run(_run())


# ---------------- 5, 6, 7. Word 删条目清顺序 + 空格 preserve + GB/T 7714 ----------------


def test_word_citations_space_preserve_and_gbt7714_fixes():
    # GB/T 7714 无卷有期保留 (期) + 中文姓名逗号清理 + 西文合著者规范化
    ent = library.LibraryEntry(
        reference_id="ref_111111111111",
        citation_key="zhang2024",
        entry_type="article",
        title="中文测试论文",
        authors=["{张, 三}", "李, 四", "Ashish Vaswani"],
        year="2024",
        venue="计算机学报",
        volume=None,
        number="3",
        pages="1-10",
    )
    rendered = gbt7714.format_gbt7714_entry(ent, 1)
    assert "2024, (3): 1-10" in rendered
    assert "李四" in rendered
    assert "Vaswani A" in rendered

    # Word 重排跨 run 改写保留前导/尾随空格的 xml:space="preserve"
    doc = Document()
    p = doc.add_paragraph()
    p.add_run("See [")
    p.add_run("2]")
    p.add_run(" and [1]")
    buf = io.BytesIO()
    doc.save(buf)
    e1 = library.LibraryEntry(reference_id="ref_aaaaaaaaaaaa", citation_key="k1", title="One", authors=["A"], year="2020")
    e2 = library.LibraryEntry(reference_id="ref_bbbbbbbbbbbb", citation_key="k2", title="Two", authors=["B"], year="2021")
    res = word_citations.renumber_docx(
        buf.getvalue(),
        citation_order=["ref_aaaaaaaaaaaa", "ref_bbbbbbbbbbbb"],
        entries={"ref_aaaaaaaaaaaa": e1, "ref_bbbbbbbbbbbb": e2},
        style="ieee",
    )
    assert res["order"] == ["ref_bbbbbbbbbbbb", "ref_aaaaaaaaaaaa"]
    with zipfile.ZipFile(io.BytesIO(res["data"])) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert 'xml:space="preserve"' in xml_s or "space=\"preserve\"" in xml_s
    assert "[1]" in xml_s and "[2]" in xml_s


# ---------------- 8. docx_post preprocess & equations ----------------


def test_docx_post_preprocess_skips_comments_and_verbatim(tmp_path):
    tex = (
        "% \\begin{center}\n"
        "% \\clearpage\n"
        "\\begin{verbatim}\n"
        "\\begin{center} literal \\end{center}\n"
        "\\end{verbatim}\n"
        "\\begin{document}\n"
        "\\begin{center}\nReal Center\n\\end{center}\n"
        "\\end{document}\n"
    )
    f = tmp_path / "main.tex"
    f.write_text(tex, encoding="utf-8")
    docx_preprocess.preprocess_tex_for_pandoc(str(tmp_path), split_multiline=True, preserve_layout_markers=True)
    out = f.read_text(encoding="utf-8")
    assert "% \\begin{center}" in out
    assert "% \\clearpage" in out
    assert "\\begin{verbatim}\n\\begin{center} literal \\end{center}\n\\end{verbatim}" in out
    assert "__PS_CENTER_START__" in out


def test_docx_post_equations_multi_run_number_and_table_parent(tmp_path):
    # 构造包含表格内嵌套公式 + 拆分多 run 编号段 "(" "1" ")" 的 docx
    doc = Document()
    buf = io.BytesIO()
    doc.save(buf)
    p = tmp_path / "eq.docx"
    w_ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    m_ns = "http://schemas.openxmlformats.org/officeDocument/2006/math"
    body_xml = f"""
    <w:document xmlns:w="{w_ns}" xmlns:m="{m_ns}">
      <w:body>
        <w:tbl><w:tr><w:tc>
          <w:p><w:pPr><w:ind w:firstLine="420"/></w:pPr>
            <m:oMathPara><m:oMath><m:r><m:t>x=1</m:t></m:r></m:oMath></m:oMathPara>
            <w:r><w:t>(1)</w:t></w:r>
            <w:r><w:t>after text</w:t></w:r>
          </w:p>
        </w:tc></w:tr></w:tbl>
        <w:p><m:oMathPara><m:oMath><m:r><m:t>y=2</m:t></m:r></m:oMath></m:oMathPara></w:p>
        <w:p><w:r><w:t>(</w:t></w:r><w:r><w:t>2</w:t></w:r><w:r><w:t>)</w:t></w:r></w:p>
      </w:body>
    </w:document>
    """
    with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as zin, zipfile.ZipFile(p, "w") as zout:
        for info in zin.infolist():
            if info.filename == "word/document.xml":
                zout.writestr(info, body_xml.encode("utf-8"))
            else:
                zout.writestr(info, zin.read(info.filename))

    cnt = docx_equations.apply_eq_layout(str(p), mode="tab")
    assert cnt == 2
    with zipfile.ZipFile(p) as zf:
        root = ET.fromstring(zf.read("word/document.xml"))
    all_t = "".join(el.text or "" for el in root.iter(f"{{{w_ns}}}t"))
    assert "(2)" in all_t
    # 拆分后的正文段落保留原始 firstLine="420" 缩进，未继承公式段的 firstLine="0"
    after_p = next(el for el in root.iter(f"{{{w_ns}}}p") if "after text" in "".join(t.text or "" for t in el.iter(f"{{{w_ns}}}t")))
    ind = after_p.find(f"{{{w_ns}}}pPr/{{{w_ns}}}ind")
    assert ind is not None and ind.get(f"{{{w_ns}}}firstLine") == "420"


# ---------------- 9. 文献圆括号条目 & arXiv 折叠空白 ----------------


def test_split_bib_blocks_paren_delimited_with_inner_braces():
    bib = "@article(mykey,\n  title = {Attention {Is} All},\n  year = {2024}\n)\n"
    blocks = library.split_bib_blocks(bib)
    assert len(blocks) == 1
    parsed = library.parse_bibtex_text(bib)
    assert not parsed.errors and len(parsed.entries) == 1
    assert parsed.entries[0].citation_key == "mykey"


def test_arxiv_title_collapses_multiline_whitespace(monkeypatch):
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<feed xmlns="http://www.w3.org/2005/Atom">'
        '<entry><title>Deep\n    Learning   for\n  Graphs</title>'
        '<author><name>Alice</name></author><published>2024-01-01T00:00:00Z</published></entry>'
        '</feed>'
    )

    async def fake_get(*_a, **_kw):
        return SimpleNamespace(text=xml)

    library_sources._cache_clear("arxiv:")
    monkeypatch.setattr(library_sources, "_get", fake_get)
    res = asyncio.run(library_sources.lookup_arxiv("2401.12345"))
    assert res["fields"]["title"] == "Deep Learning for Graphs"


# ---------------- 10. LaTeX Preflight 多行 cite / @string / vref / section ----------------


def test_latex_preflight_multiline_cite_vref_and_uppercase_section(tmp_path):
    pdir = tmp_path / "pf_p3"
    pdir.mkdir()
    (pdir / ".studio").mkdir()
    (pdir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\n"
        "\\section{EXPERIMENTS}\n\\textbf{RESULTS} and \\texttt{CONFIG}.\n"
        "See \\cite{k1,\n k2} and \\vref*{fig:one}.\n"
        "\\begin{figure}\\label{fig:one}\\end{figure}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (pdir / "refs.bib").write_text(
        '@string{j = "J"}\n@article{k1, title={A}, year={2024}}\n@article{k2, title={B}, year={2024}}\n',
        encoding="utf-8",
    )
    proj = SimpleNamespace(
        id="pf_p3",
        dir=str(pdir),
        studio_dir=str(pdir / ".studio"),
        settings={"source_format": "latex", "latex": {"main": "main.tex"}},
    )
    rep = latex_preflight.run_latex_general(proj)
    st = {i["rule_id"]: i for i in rep["items"]}
    assert st["latex-undefined-refs"]["status"] == "pass", st["latex-undefined-refs"]
    assert st["latex-unused-figures"]["status"] == "pass", st["latex-unused-figures"]
    assert st["latex-acronym-consistency"]["status"] == "pass", st["latex-acronym-consistency"]


# ---------------- 11. AI 流式取消记账 & org/project 配额并发预留 ----------------


def test_ai_stream_cancel_records_partial_usage(tmp_path):
    class SlowStreamProvider:
        name = "fake"
        key = "sk-test"

        async def stream(self, model, messages, *, timeout, max_tokens=None, temperature=0.0):
            yield "hello world "
            yield "more tokens "
            await asyncio.sleep(5)
            yield Usage(10, 10, 20)

    recorded: list[dict] = []
    client = AiClient(SlowStreamProvider())
    client.on_record = recorded.append

    async def _run():
        stream = await client.chat([{"role": "user", "content": "hi there"}], "interactive", stream=True, project_dir=str(tmp_path))
        chunks = []
        try:
            async for ch in stream:
                chunks.append(ch)
                if len(chunks) == 2:
                    raise asyncio.CancelledError()
        finally:
            await stream.aclose()

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(_run())
    assert len(recorded) == 1
    assert recorded[0]["error"] == "cancelled"
    assert recorded[0]["usage"].total_tokens > 0


def test_ai_quota_org_and_project_inflight_reservation_blocks_toctou(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    pdir = tmp_path / "proj_q"
    pdir.mkdir()
    (pdir / "studio.json").write_text(json.dumps({"ai_daily_tokens": 1000}), encoding="utf-8")
    monkeypatch.setattr(ai_quota, "limit", lambda: 0)
    monkeypatch.setattr(ai_quota, "org_limit", lambda: 1500)

    g1 = ai_quota.reserve("u1", est=1000, project_dir=str(pdir))
    assert g1 == 1000
    # 同项目并发第二请求必须被在途预留拦截（消除 TOCTOU）
    with pytest.raises(HTTPException) as exc:
        ai_quota.reserve("u2", est=1000, project_dir=str(pdir))
    assert exc.value.status_code == 429
    # 结算释放后可再次预留
    ai_quota.settle("u1", 0, g1, project_dir=str(pdir))
    g2 = ai_quota.reserve("u2", est=1000, project_dir=str(pdir))
    assert g2 == 1000


# ---------------- 12. Charts / PublicShare / Validation ----------------


def test_charts_boxplot_violin_allow_variable_lengths_and_validation_models():
    chart = ChartIn(
        type="boxplot",
        categories=["Group A", "Group B"],
        series=[
            {"name": "S1", "values": [1.0, 2.0, 3.0, 4.0, 5.0]},
            {"name": "S2", "values": [2.0, 4.0, 6.0]},
        ],
    )
    assert len(chart.series[0].values) == 5

    # Grant allow_comment=False 不得静默禁用 confirm
    row = SimpleNamespace(token="t", project_id="p1", scope="confirm", baseline="original", allow_download=True, expires_at=None)
    g = public_share.Grant(row, {"allow_comment": False, "allow_download": True, "allow_copy": True})
    assert g.allow_comment is False
    assert g.allow_confirm is True

    # InviteIn / MemberIn / CommentPatch 非空校验
    with pytest.raises(ValueError):
        InviteIn(email="   ", role="viewer")
    with pytest.raises(ValueError):
        MemberIn(email="invalid-email", role="editor")
    with pytest.raises(ValueError):
        CommentPatch(body="   ")


def test_phase3_routes_word_delete_cleans_citation_order_and_commit_returns_bib_sha(tmp_path, monkeypatch):
    from app import main as main_mod
    from app.main import app

    proj_dir = str(tmp_path / "projects")
    os.makedirs(proj_dir, exist_ok=True)
    monkeypatch.setattr(config, "AUTH_ON", False)
    monkeypatch.setattr(config, "WORD_EDITOR_ON", True)
    monkeypatch.setattr(config, "ONLYOFFICE_URL", "http://localhost:9980")
    monkeypatch.setattr(config, "ONLYOFFICE_JWT_SECRET", "word-test-secret")
    monkeypatch.setattr(config, "ONLYOFFICE_PUBLIC_URL", "http://studio:8000")
    monkeypatch.setattr(config, "PROJECTS_DIR", proj_dir)
    isolated_store = ProjectStore(proj_dir)
    monkeypatch.setattr(main_mod, "store", isolated_store)
    monkeypatch.setattr(app.state, "store", isolated_store)

    with TestClient(app) as client:
        # commit_entries 返回真实 bib_sha
        pid_tex = client.post("/api/projects/latex-demo", json={"template": "blank", "title": "P3Tex"}).json()["id"]
        (tmp_path / "projects" / pid_tex / "refs.bib").write_text("", encoding="utf-8")
        rc = client.post(
            f"/api/projects/{pid_tex}/library/commit",
            json={
                "entries": [{"citation_key": "k2025", "title": "Paper", "authors": ["Alice"], "year": "2025"}],
                "target_bib": "refs.bib",
            },
        )
        assert rc.status_code == 200
        assert isinstance(rc.json()["bib_sha"], str) and len(rc.json()["bib_sha"]) == 64

        # Word 删除条目时同步清理 citation_order
        pid_w = client.post("/api/projects/word/create", json={"title": "P3Word", "template": "blank"}).json()["id"]
        r_add = client.post(
            f"/api/projects/{pid_w}/library/commit",
            json={"entries": [{"citation_key": "w2025", "title": "WordRef", "authors": ["Bob"], "year": "2025"}]},
        )
        rid = r_add.json()["reference_ids"][0]
        idx = library.load_index(str(tmp_path / "projects" / pid_w))
        idx.citation_order = [rid]
        library.save_index(str(tmp_path / "projects" / pid_w), idx)
        r_del = client.request("DELETE", f"/api/projects/{pid_w}/library/entries/{rid}", json={})
        assert r_del.status_code == 200
        idx_after = library.load_index(str(tmp_path / "projects" / pid_w))
        assert rid not in idx_after.citation_order
