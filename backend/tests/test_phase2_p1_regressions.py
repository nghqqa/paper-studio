# -*- coding: utf-8 -*-
"""Phase 2（P1 核心科研工作流 + Phase 1 迁移加固）回归测试套件。"""
from __future__ import annotations

import asyncio
import io
import json
import os
import time
import zipfile
from types import SimpleNamespace

from docx import Document
from fastapi.testclient import TestClient

from app import config
from app.ai.client import AiClient
from app.ai.mock import MockProvider
from app.domain import (
    cases,
    citation_verify,
    gbt7714,
    glossary,
    latex_build,
    latex_preflight,
    latex_submission,
    latex_word,
    library,
    library_sources,
    paper_proposals,
    rebuttal,
    rebuttal_export,
    word_preflight,
    zotero_sources,
)
from app.domain.projects import ProjectStore
from app.routes import presence, project_figures


def _make_latex_proj(tmp_path, pid: str = "p2_tex", main_tex: str = "") -> SimpleNamespace:
    pdir = tmp_path / pid
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / ".studio").mkdir(exist_ok=True)
    (pdir / "main.tex").write_text(
        main_tex or "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
        encoding="utf-8",
    )
    return SimpleNamespace(
        id=pid,
        title="Phase2 Paper",
        dir=str(pdir),
        studio_dir=str(pdir / ".studio"),
        settings={"source_format": "latex", "document_type": "paper", "latex": {"main": "main.tex", "engine": "pdflatex"}},
    )


def _docx_bytes(paragraphs: list[str], *, creator: str = "", last_mod: str = "", company: str = "",
                comment_author: str = "", rev_author: str = "", styled_captions: list[str] | None = None) -> bytes:
    doc = Document()
    doc.core_properties.author = creator
    doc.core_properties.last_modified_by = last_mod
    for p in paragraphs:
        doc.add_paragraph(p)
    for cap in (styled_captions or []):
        p = doc.add_paragraph(cap)
        try:
            p.style = "Caption"
        except KeyError:
            pass
    buf = io.BytesIO()
    doc.save(buf)
    raw = buf.getvalue()
    if not (company or comment_author or rev_author):
        return raw
    src = zipfile.ZipFile(io.BytesIO(raw))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            data = src.read(info.filename)
            if info.filename == "docProps/app.xml" and company:
                xml_s = data.decode("utf-8", "replace")
                if "</Properties>" in xml_s:
                    xml_s = xml_s.replace("</Properties>", f"<Company>{company}</Company></Properties>")
                data = xml_s.encode("utf-8")
            elif info.filename == "word/document.xml" and rev_author:
                xml_s = data.decode("utf-8", "replace")
                ins = f'<w:p><w:ins w:id="1" w:author="{rev_author}"><w:r><w:t>edit</w:t></w:r></w:ins></w:p>'
                xml_s = xml_s.replace("</w:body>", ins + "</w:body>")
                data = xml_s.encode("utf-8")
            dst.writestr(info, data)
        if comment_author:
            dst.writestr(
                "word/comments.xml",
                '<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                f'<w:comment w:id="1" w:author="{comment_author}"><w:p><w:r><w:t>note</w:t></w:r></w:p></w:comment>'
                "</w:comments>",
            )
    return out.getvalue()


# ---------------- 0. Phase 1 遗留迁移加固 ----------------


def test_legacy_figure_migration_copies_referenced_png_and_moves_unreferenced(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    pid = "mig_proj"
    pdir = tmp_path / pid
    (pdir / "figures").mkdir(parents=True)
    (pdir / "main.tex").write_text(r"\includegraphics{figures/fig-100-abcdef.png}", encoding="utf-8")
    (pdir / "figures" / "fig-100-abcdef.png").write_bytes(b"PNG_REF")
    (pdir / "figures" / "fig-100-abcdef.excalidraw").write_text("{}", encoding="utf-8")
    (pdir / "figures" / "fig-200-123456.png").write_bytes(b"PNG_UNREF")
    (pdir / "figures" / "index.json").write_text(
        json.dumps([{"id": "fig-100-abcdef"}, {"id": "fig-200-123456"}]), encoding="utf-8"
    )

    project_figures._migrate_legacy_figures_if_needed(pid)

    assert (pdir / ".studio" / "figures" / "index.json").is_file()
    assert not (pdir / "figures" / "index.json").exists()
    assert not (pdir / "figures" / "fig-100-abcdef.excalidraw").exists()
    # 被 .tex 直接引用的旧 PNG 保留副本防断图
    assert (pdir / "figures" / "fig-100-abcdef.png").read_bytes() == b"PNG_REF"
    assert (pdir / ".studio" / "figures" / "fig-100-abcdef.png").read_bytes() == b"PNG_REF"
    # 未被引用的旧 PNG 直接移走
    assert not (pdir / "figures" / "fig-200-123456.png").exists()
    assert (pdir / ".studio" / "figures" / "fig-200-123456.png").read_bytes() == b"PNG_UNREF"


# ---------------- 1. 干净投稿打包 ----------------


def test_strip_tex_comments_urls_verb_magic_continuation_and_comment_env():
    src = (
        "%!TEX program = xelatex\n"
        "%!BIB program = biber\n"
        "% normal secret comment\n"
        "See \\url{https://example.com/a%20b} and \\href{https://x.io/c%25d}{link} % strip me\n"
        "Inline \\verb|100% raw| stays.\n"
        "\\begin{minipage}{0.5\\linewidth}%\n"
        "\\foo{bar}% secret inline\n"
        "\\begin{comment}\n"
        "PRIVATE REVIEWER DRAFT\n"
        "\\end{comment}\n"
        "Visible line.\n"
    )
    cleaned = latex_submission.strip_tex_comments(src)
    assert "%!TEX program = xelatex" in cleaned
    assert "%!BIB program = biber" in cleaned
    assert "normal secret comment" not in cleaned
    assert "\\url{https://example.com/a%20b}" in cleaned
    assert "\\href{https://x.io/c%25d}{link}" in cleaned
    assert "strip me" not in cleaned
    assert "\\verb|100% raw|" in cleaned
    assert "\\begin{minipage}{0.5\\linewidth}%\n" in cleaned
    assert "\\foo{bar}%\n" in cleaned
    assert "secret inline" not in cleaned
    assert "PRIVATE REVIEWER DRAFT" not in cleaned
    assert "\\begin{comment}" not in cleaned
    assert "Visible line." in cleaned


def test_submission_package_scans_cls_sty_includepdf_and_filters_build_temps(tmp_path):
    proj = _make_latex_proj(
        tmp_path,
        main_tex=(
            "\\documentclass{mycls}\n"
            "\\begin{document}\n"
            "\\includepdf{supp.pdf}\n"
            "\\pgfimage{chart.png}\n"
            "\\end{document}\n"
        ),
    )
    pdir = tmp_path / proj.id
    (pdir / "mycls.cls").write_text("\\includegraphics{logo.eps}\n", encoding="utf-8")
    (pdir / "supp.pdf").write_bytes(b"%PDF-1.4")
    (pdir / "chart.png").write_bytes(b"PNG")
    (pdir / "logo.eps").write_bytes(b"EPS")
    (pdir / "unused.png").write_bytes(b"UNUSED")
    (pdir / "main.aux").write_text("aux", encoding="utf-8")
    (pdir / "main.log").write_text("log", encoding="utf-8")
    (pdir / "main.synctex.gz").write_bytes(b"gz")

    res = latex_submission.build_submission_package(proj, prune_unused_media=True, include_bbl=False, create_zip=True)
    assert set(res["kept_media"]) == {"supp.pdf", "chart.png", "logo.eps"}
    assert res["pruned_media"] == ["unused.png"]
    assert "main.aux" not in res["included_files"]
    assert "main.log" not in res["included_files"]
    assert "main.synctex.gz" not in res["included_files"]


# ---------------- 2. 防旧 PDF 冒充新产物 ----------------


def test_run_build_rejects_stale_source_pdf_when_latexmk_produces_nothing(tmp_path, monkeypatch):
    store = ProjectStore(str(tmp_path))
    pdir = tmp_path / "stale_proj"
    pdir.mkdir()
    (pdir / "main.tex").write_text("\\documentclass{article}\\begin{document}Hi\\end{document}", encoding="utf-8")
    stale_pdf = pdir / "main.pdf"
    stale_pdf.write_bytes(b"%PDF-OLD")
    old_t = time.time() - 3600
    os.utime(stale_pdf, (old_t, old_t))
    (pdir / "studio.json").write_text(
        json.dumps({"source_format": "latex", "document_type": "paper", "latex": {"main": "main.tex", "engine": "pdflatex"}}),
        encoding="utf-8",
    )

    monkeypatch.setattr(latex_build.task_runner, "run_task", lambda *a, **kw: 0)
    res = latex_build.run_build(store, "stale_proj")
    assert res["status"] == "error"
    assert res["pdf_url"] is None


# ---------------- 3. 双盲体检加固（LaTeX + Word） ----------------


def test_latex_double_blind_hardening(tmp_path):
    tex = r"""
\documentclass{article}
\hypersetup{pdfauthor={Alice Smith}, pdftitle={Test}}
\pdfinfo{ /Author (Bob Lee) }
\author{
  Alice Smith \\
  \email{alice@mit.edu} \\
  \orcid{0000-0001-2345-6789}
}
\begin{document}
We acknowledge prior work in this field.
See https://github.com/alicesmith/my-repo for code.
\begin{comment}
\author{Hidden Commented Author}
\end{comment}
\section*{致谢}
感谢评审。
\end{document}
"""
    proj = _make_latex_proj(tmp_path, pid="db_dirty", main_tex=tex)
    rep = latex_preflight.run_latex_double_blind(proj)
    block = next(i for i in rep["items"] if i["rule_id"] == "blind-author-block")
    assert block["status"] == "warn"
    labels = {loc["label"] for loc in block.get("locations", [])}
    assert "\\author" in labels
    assert "\\email" in labels
    assert "\\orcid" in labels
    assert "pdfauthor" in labels
    assert "\\pdfinfo" in labels
    assert "github" in labels
    assert "Acknowledgments" in labels
    assert "Hidden Commented Author" not in block["evidence"]

    # 匿名占位 + 正文动词 acknowledge + 匿名仓库应全部 pass
    clean_tex = r"""
\documentclass{article}
\author{Anonymous Author(s)}
\hypersetup{pdfauthor={Anonymous}}
\begin{document}
We acknowledge prior studies and release code at https://github.com/anonymous-paper/repo.
\end{document}
"""
    proj_clean = _make_latex_proj(tmp_path, pid="db_clean", main_tex=clean_tex)
    rep_clean = latex_preflight.run_latex_double_blind(proj_clean)
    block_clean = next(i for i in rep_clean["items"] if i["rule_id"] == "blind-author-block")
    assert block_clean["status"] == "pass", block_clean["evidence"]


def test_word_double_blind_and_submission_readiness_hardening(tmp_path):
    # 非空 creator/Company/批注作者/修订作者即使不传 blind_terms 也要 warn
    dirty_docx = _docx_bytes(
        ["匿名正文内容。"],
        creator="Alice",
        company="Secret Lab",
        comment_author="Bob",
        rev_author="Carol",
    )
    rep = word_preflight.run_double_blind(dirty_docx, ())
    dp = next(i for i in rep["items"] if i["rule_id"] == "blind-docprops")
    assert dp["status"] == "warn"
    assert "creator" in dp["evidence"]
    assert "Secret Lab" in dp["evidence"]
    assert "Bob" in dp["evidence"]
    assert "Carol" in dp["evidence"]

    # 全空元数据应 pass
    clean_docx = _docx_bytes(["匿名正文内容。"])
    rep_clean = word_preflight.run_double_blind(clean_docx, ())
    dp_clean = next(i for i in rep_clean["items"] if i["rule_id"] == "blind-docprops")
    assert dp_clean["status"] == "pass"

    # 长题注（>120 且 <=400 字符）+ 正文有引用但无表题注必须 warn
    long_cap = "Figure 1. " + ("detailed experimental analysis " * 8)
    sub_docx = _docx_bytes(["As shown in Figure 1 and Table 2, accuracy improves.", long_cap])
    sub_rep = word_preflight.run_submission_readiness(sub_docx)
    xref = next(i for i in sub_rep["items"] if i["rule_id"] == "word-figure-table-crossref")
    assert xref["status"] == "warn"
    assert "表2" in xref["evidence"]
    assert "图1" not in xref["evidence"]


# ---------------- 4. 参考文献核验防假 DOI 与重音折叠 ----------------


def test_citation_verify_fake_doi_and_accent_folding(monkeypatch):
    # 重音折叠：LaTeX {\"u}/Sch\"olkopf 与 Unicode Müller/Schölkopf 等价
    assert citation_verify._first_surname([r"M{\"u}ller, Klaus"]) == citation_verify._first_surname(["Klaus Müller"])
    assert citation_verify._first_surname([r"Sch\"olkopf, Bernhard"]) == citation_verify._first_surname(["Bernhard Schölkopf"])

    # 假 DOI 查 404 后标题命中真论文：必须追加 doi diff 判为 mismatch
    async def fake_lookup_doi(_doi):
        raise library_sources.SourceError(404, "not found")

    async def fake_lookup_doi_oa(_doi):
        raise library_sources.SourceError(404, "not found")

    async def fake_search_oa(_title, limit=5):
        return [{
            "source": "openalex",
            "fields": {
                "title": "Attention Is All You Need",
                "year": "2017",
                "authors": ["Ashish Vaswani"],
                "doi": "10.5555/3295222.3295349",
            },
        }]

    monkeypatch.setattr(library_sources, "lookup_doi", fake_lookup_doi)
    monkeypatch.setattr(library_sources, "lookup_doi_openalex", fake_lookup_doi_oa)
    monkeypatch.setattr(library_sources, "search_openalex", fake_search_oa)

    ent = library.LibraryEntry(
        reference_id="ref_1234567890ab",
        citation_key="vaswani2017",
        title="Attention Is All You Need",
        authors=["Ashish Vaswani"],
        year="2017",
        doi="10.9999/fake.doi.1234",
    )
    cand, err = asyncio.run(citation_verify._find_authoritative(ent))
    assert err is None and cand is not None
    cmp = citation_verify._compare_entry(ent, cand)
    assert cmp["status"] == "mismatch"
    assert any(d["field"] == "doi" for d in cmp["diffs"])


# ---------------- 5. 文献库 6 项修复 ----------------


def test_library_chinese_keys_string_macros_braces_and_dedup(monkeypatch):
    # 中文 GB/T 7714 导入与 suggested_key 恒满足 ASCII KEY_RE
    gbt = library.parse_gbt7714_text("[1] 张三, 李四. 基于大语言模型的文本摘要研究[J]. 计算机学报, 2025, 48(1): 1-12.")
    assert len(gbt.entries) == 1
    assert library.KEY_RE.match(gbt.entries[0].citation_key)
    assert library.KEY_RE.match(library.suggested_key(gbt.entries[0]))

    # @string 宏：校验与 raw_bibtex 不含前置宏，且宏值正确展开
    bib_text = '@string{acl = "ACL"}\n@inproceedings{k1,\n  author = {Alice},\n  title = {{BERT} for {NLP}},\n  booktitle = acl,\n  year = {2024}\n}\n'
    parsed = library.parse_bibtex_text(bib_text)
    assert not parsed.errors and len(parsed.entries) == 1
    e = parsed.entries[0]
    assert e.venue == "ACL"
    assert "@string" not in e.raw_bibtex
    # 保护花括号不被破坏
    assert e.title == "{BERT} for {NLP}"
    assert "{BERT}" in gbt7714.format_gbt7714_entry(e, 1)

    # _set_field 支持 entry_type 修改并同步 journal/booktitle
    library._set_field(e, "entry_type", "article", source="user")
    assert e.entry_type == "article"
    assert e.fields.get("journal") == "ACL"
    assert "booktitle" not in e.fields

    # library_sources 去重保留中文且不折叠空标题
    async def fake_get(*_a, **_kw):
        return SimpleNamespace(json=lambda: {"message": {"items": []}})

    async def fake_oa(_q, _limit):
        return [
            {"source": "openalex", "fields": {"title": "大语言模型评测方法"}},
            {"source": "openalex", "fields": {"title": "神经网络压缩综述"}},
            {"source": "openalex", "fields": {"title": ""}},
            {"source": "openalex", "fields": {"title": ""}},
        ]

    library_sources._cache_clear("search:")
    monkeypatch.setattr(library_sources, "_get", fake_get)
    monkeypatch.setattr(library_sources, "search_openalex", fake_oa)
    res = asyncio.run(library_sources.search("中文测试", limit=10))
    assert len(res) == 4


def test_zotero_pagination_respects_total_results_header(monkeypatch):
    calls: list[str] = []

    async def fake_get(url, **_kw):
        calls.append(url)
        if "start=0" in url:
            return SimpleNamespace(
                text="@article{a1, title={One}, year={2024}}\n",
                headers={"Total-Results": "150", "Link": '<https://api.zotero.org/groups/1/items/top?start=50>; rel="next"'},
            )
        if "start=50" in url:
            return SimpleNamespace(
                text="@article{a2, title={Two}, year={2024}}\n",
                headers={"Total-Results": "150", "Link": '<https://api.zotero.org/groups/1/items/top?start=100>; rel="next"'},
            )
        return SimpleNamespace(
            text="@article{a3, title={Three}, year={2024}}\n",
            headers={"Total-Results": "150", "Link": ""},
        )

    monkeypatch.setattr(zotero_sources, "_get", fake_get)
    res = asyncio.run(zotero_sources.fetch_bibtex(1, max_items=200))
    assert len(calls) == 3
    assert "itemType=-attachment%20%7C%7C%20note" in calls[0]
    assert res["count"] == 3


# ---------------- 7. Rebuttal 导出与模拟审稿 ----------------


def test_rebuttal_export_english_math_and_simulate_review_heavy(tmp_path):
    items = [{
        "reviewer": "Reviewer 1",
        "category": "major",
        "text": "Please clarify equation $E=mc^2$.",
        "response": "We revised $E=mc^2$ and cited \\cite{einstein1905} in Section \\ref{sec:method}.",
        "edits_summary": "Updated Section 3.",
        "location": {"file": "main.tex", "line": 42},
    }]
    tex = rebuttal_export.export_letter({"title": "English Paper"}, {"round": 1, "items": items}, "tex").decode("utf-8")
    assert "(Major)" in tex and "重大" not in tex
    assert "$E=mc^2$" in tex
    assert "\\cite{einstein1905}" in tex
    assert "\\ref{sec:method}" in tex
    assert "\\par" in tex

    md = rebuttal_export.export_letter({"title": "English Paper"}, {"round": 1, "items": items}, "md").decode("utf-8")
    assert "### Comment 1 (Major)" in md and "重大" not in md
    assert "*Location: main.tex line 42*\n" in md

    docx_data = rebuttal_export.export_letter({"title": "English Paper"}, {"round": 1, "items": items}, "docx")
    doc = Document(io.BytesIO(docx_data))
    assert doc.styles["Normal"].font.name == "Times New Roman"

    # simulate_review 剥离导言区、走 heavy 与 mock fixture
    long_preamble = "% preamble\n" + ("\\newcommand{\\mycmd}{x}\n" * 400)
    body = (
        "\\begin{document}\n"
        "\\section{Introduction}\n" + ("Intro text. " * 200) + "\n"
        "\\section{Conclusion}\nFinal takeaway sentence.\n"
        "\\end{document}\n"
    )
    proj = _make_latex_proj(tmp_path, pid="sim_proj", main_tex=long_preamble + body)
    excerpt, _meta = rebuttal.extract_manuscript_excerpt(proj, max_chars=800)
    assert "\\newcommand" not in excerpt
    assert "Conclusion" in excerpt

    mock_p = MockProvider()
    ai_cli = AiClient(mock_p)
    fake_store = SimpleNamespace(get=lambda _pid: proj)
    sim = asyncio.run(rebuttal.simulate_review(fake_store, proj.id, ai_cli, venue="NeurIPS"))
    assert sim["simulated"] is True
    assert len(sim["weaknesses"]) >= 1
    assert mock_p.calls[-1]["kind"] == "rebuttal_simulate_review"
    assert mock_p.calls[-1]["model"] == "swe-2-max"


# ---------------- 8. 提案保护检测 ----------------


def test_paper_proposals_protection_flags_extended():
    orig = r"Gain is -1.5e-3 with \begin{align}a = b\end{align} and \cref*{fig:a,fig:b} plus \vref{tab:1}."
    same = r"Gain is -1.5e-3 with \begin{align}a=b\end{align} and \cref*{fig:a,fig:b} plus \vref{tab:1}."
    assert paper_proposals.analyze_changes(orig, same) == []

    changed = r"Gain is +1.5e-3 with \begin{align}a = c\end{align} and \cref*{fig:a} plus \vref{tab:2}."
    flags = set(paper_proposals.analyze_changes(orig, changed))
    assert {"numbers", "math", "refs"}.issubset(flags)


# ---------------- 9. Word 术语表提取与校验 ----------------


def test_word_glossary_extract_and_preflight(tmp_path):
    pdir = tmp_path / "w_gl"
    pdir.mkdir()
    (pdir / ".studio").mkdir()
    docx_bytes = _docx_bytes([
        "本文提出大语言模型（LLM）评测框架，旧称大模型在本节出现。",
    ])
    (pdir / "document.docx").write_bytes(docx_bytes)
    proj = SimpleNamespace(id="w_gl", dir=str(pdir), settings={"source_format": "docx"})

    extracted = glossary.extract_from_project(proj, commit=False)
    assert any(c["term"] == "LLM" and c["source_file"] == "document.docx" for c in extracted["candidates"])

    glossary.upsert_entry(str(pdir), {"term": "大语言模型", "category": "term", "aliases": ["大模型"], "enforce": True})
    rep_cn = word_preflight.run_cn_general(docx_bytes, project_dir=str(pdir))
    gl_item = next(i for i in rep_cn["items"] if i["rule_id"] == "word-glossary-consistency")
    assert gl_item["status"] == "warn"
    assert "大模型" in gl_item["evidence"]


# ---------------- 10 & 11 & 5(routes). 集成 API 回归 ----------------


def test_phase2_routes_mcp_deadlines_comments_zotero_bodylimit(tmp_path, monkeypatch):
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
        # 创建 LaTeX 与 Word 项目
        pid_tex = client.post("/api/projects/latex-demo", json={"template": "blank", "title": "P2Tex"}).json()["id"]
        pid_word = client.post("/api/projects/word/create", json={"title": "P2Word", "template": "blank"}).json()["id"]
        (tmp_path / "projects" / pid_word / "document.docx").write_bytes(_docx_bytes(["正文无异常。"]))

        # Item 5: Zotero 非法 user_id 返 422 而非 500
        rz = client.post(
            f"/api/projects/{pid_tex}/library/zotero/preview",
            json={"library_type": "user", "zotero_user_id": "not-digits"},
        )
        assert rz.status_code == 422

        # Item 5: confirm_entry 把 suggested[f] 真正写入 fields 且 ai_suggest 不重写 .bib
        bib_content = "@article{k1,\n  title={Test},\n  author={Alice},\n  year={2024}\n}\n"
        (tmp_path / "projects" / pid_tex / "refs.bib").write_text(bib_content, encoding="utf-8")
        lib_res = client.get(f"/api/projects/{pid_tex}/library").json()
        rid = lib_res["entries"][0]["reference_id"]
        idx = library.load_index(str(tmp_path / "projects" / pid_tex))
        idx.entries[0].suggested = {"pages": "10-20"}
        library.save_index(str(tmp_path / "projects" / pid_tex), idx)
        rc = client.post(f"/api/projects/{pid_tex}/library/entries/{rid}/confirm", json={"fields": ["pages"]})
        assert rc.status_code == 200
        assert rc.json()["entry"]["pages"] == "10-20"
        assert "pages" not in (rc.json()["entry"].get("suggested") or {})

        # Item 9: 请求体上限：/api/project-figures/ 允许 >8MB (<20MB)，普通路由拦截 413
        r_big_other = client.post(
            f"/api/projects/{pid_tex}/settings",
            headers={"content-type": "application/json", "content-length": str(9 * 1024 * 1024)},
            content=b"{}",
        )
        assert r_big_other.status_code == 413
        r_big_fig = client.post(
            f"/api/project-figures/{pid_tex}/diagrams",
            headers={"content-type": "application/json", "content-length": str(9 * 1024 * 1024)},
            content=b"{}",
        )
        assert r_big_fig.status_code != 413

        # Item 10: MCP 对齐
        r_list = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "paper_list_projects", "arguments": {}}})
        projs = r_list.json()["result"]["structuredContent"]["projects"]
        assert all("stage" in p and "submission" in p for p in projs)

        # MCP paper_run_preflight 兼容 Word 项目
        r_wpf = client.post(
            "/api/mcp",
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "paper_run_preflight", "arguments": {"pid": pid_word}}},
        )
        assert r_wpf.status_code == 200
        assert not r_wpf.json()["result"]["isError"]

        # MCP paper_create_proposal 自动定位 original_text 并拒绝未命中
        tex_r = client.get(f"/api/projects/{pid_tex}/latex/files/main.tex").json()
        target_line = next(ln for ln in tex_r["content"].splitlines() if ln.strip())
        r_ok_prop = client.post(
            "/api/mcp",
            json={
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": {
                    "name": "paper_create_proposal",
                    "arguments": {
                        "pid": pid_tex, "file": "main.tex", "action": "polish",
                        "original_text": target_line, "suggested_text": target_line + " % polished",
                        "model": "claude-code",
                    },
                },
            },
        )
        prop_res = r_ok_prop.json()["result"]
        assert not prop_res["isError"]
        prop = prop_res["structuredContent"]["proposal"]
        assert prop["project_id"] == pid_tex
        assert prop["model"] == "claude-code"
        assert isinstance(prop["anchor"]["offset"], int)

        r_miss_prop = client.post(
            "/api/mcp",
            json={
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": {
                    "name": "paper_create_proposal",
                    "arguments": {
                        "pid": pid_tex, "file": "main.tex", "action": "polish",
                        "original_text": "NONEXISTENT_TEXT_XYZ", "suggested_text": "foo",
                    },
                },
            },
        )
        assert r_miss_prop.json()["result"]["isError"] is True

        # MCP tools/call 内 404 转为 JSON-RPC isError=True
        r_404 = client.post(
            "/api/mcp",
            json={"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "paper_list_files", "arguments": {"pid": "no_such_proj"}}},
        )
        assert r_404.status_code == 200
        assert r_404.json()["result"]["isError"] is True

        # Item 11: Deadlines 跳过 accepted/published 逾期标红与提醒
        client.put(
            f"/api/projects/{pid_tex}/settings",
            json={"submission": {"venue": "ICML", "stage": "accepted", "deadline": "2020-01-01"}},
        )
        dl_res = client.get("/api/deadlines").json()
        item_dl = next(i for i in dl_res["items"] if i["pid"] == pid_tex)
        assert item_dl["status"] == "completed"
        rem_res = client.post("/api/deadlines/remind-check").json()
        assert all(i["pid"] != pid_tex for i in rem_res["due_soon"])

        # Item 11: LaTeX 批注创建自动捕获行 quote 并在文件上方插行后自动重锚定
        orig_main = "Line 1\nAnchor Target Line\nLine 3\n"
        r_put = client.put(f"/api/projects/{pid_tex}/latex/files/main.tex", json={"content": orig_main, "base": tex_r["sha"]})
        sha1 = r_put.json()["sha"]
        r_cmt = client.post(
            f"/api/projects/{pid_tex}/comments",
            json={"anchor": {"file": "main.tex", "line": 2, "line_start": 2, "line_end": 2, "sha": sha1}, "body": "Check this"},
        )
        assert r_cmt.status_code == 201
        assert r_cmt.json()["anchor"]["quote"] == "Anchor Target Line"
        # 在顶部插入 2 行，原第 2 行下移至第 4 行
        client.put(f"/api/projects/{pid_tex}/latex/files/main.tex", json={"content": "NewA\nNewB\n" + orig_main, "base": sha1})
        cmts = client.get(f"/api/projects/{pid_tex}/comments").json()
        assert cmts[0]["anchor"]["line"] == 4
        assert cmts[0]["anchor"]["stale"] is False


def test_cases_collaborators_uses_presence(monkeypatch):
    monkeypatch.setattr(config, "AUTH_ON", True)
    monkeypatch.setattr(presence, "online_user_ids", lambda pid: {"u1"} if pid == "p1" else set())
    res = cases.collaborators_of(
        "p1",
        [{"user_id": "u1", "email": "a@b.c", "display_name": "A", "role": "owner"},
         {"user_id": "u2", "email": "b@b.c", "display_name": "B", "role": "editor"}],
        {},
    )
    assert res[0]["online"] is True
    assert res[1]["online"] is False


# ---------------- 12. LaTeX→Word 多 .bib 发现 ----------------


def test_latex_word_discovers_multiple_bibs_in_declared_order_excluding_studio(tmp_path):
    proj = _make_latex_proj(
        tmp_path,
        pid="w_bibs",
        main_tex="\\documentclass{article}\n\\addbibresource{extra.bib}\n\\begin{document}\n\\bibliography{second,first}\n\\end{document}\n",
    )
    pdir = tmp_path / proj.id
    (pdir / "first.bib").write_text("@article{a, title={A}}", encoding="utf-8")
    (pdir / "second.bib").write_text("@article{b, title={B}}", encoding="utf-8")
    (pdir / "extra.bib").write_text("@article{c, title={C}}", encoding="utf-8")
    (pdir / ".studio" / "ignored.bib").write_text("@article{x, title={X}}", encoding="utf-8")

    bibs = latex_word._bib_rels(proj, str(pdir), "main.tex")
    assert ".studio/ignored.bib" not in bibs
    assert bibs == ["second.bib", "first.bib", "extra.bib"]
