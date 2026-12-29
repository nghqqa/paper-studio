# -*- coding: utf-8 -*-
"""Phase 4A 科研高价值功能回归测试：
1. 双盲 PDF 元数据实检（blind-pdf-metadata）
2. 投稿就绪度顶会预设（正文页数上限/必备声明）+ 编译日志/核验缓存联动
3. 防幻觉引文门禁（unknown_citations）
4. 参考文献核验并发限流 + Crossref 回退 + arXiv 正式版升级提示
5. BibTeX 安全转义与全大写缩写保护
6. PDF 暂存并在 commit 时自动归档附件
7. 文献库外 tags/notes 持久化、Citation Key 改名与 cite_counts 统计
"""

from __future__ import annotations

import asyncio
import io
import os
import time
from types import SimpleNamespace

from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app import atomic, config
from app.domain import citation_verify, latex_build, latex_preflight, library, library_pdf, library_sources
from app.domain import paper_proposals as pp


def _make_pdf_bytes(pages_text: list[str], metadata: dict[str, str] | None = None) -> bytes:
    """用 pypdf + 极简内容流构造合法多页 PDF（支持 extract_text 与 metadata 检查）。"""
    writer = PdfWriter()
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    for txt in pages_text:
        page = writer.add_blank_page(width=595, height=842)
        if txt:
            font = DictionaryObject({
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            })
            font_ref = writer._add_object(font)
            resources = DictionaryObject({
                NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref}),
            })
            page[NameObject("/Resources")] = resources
            safe_lines = [ln.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for ln in txt.splitlines()]
            ops = ["BT", "/F1 12 Tf", "72 720 Td"]
            for i, ln in enumerate(safe_lines):
                if i > 0:
                    ops.append("0 -18 Td")
                ops.append(f"({ln}) Tj")
            ops.append("ET")
            stream = DecodedStreamObject()
            stream.set_data("\n".join(ops).encode("latin-1", errors="ignore"))
            stream_ref = writer._add_object(stream)
            page[NameObject("/Contents")] = stream_ref
    if metadata:
        writer.add_metadata(metadata)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _make_latex_project(tmp_path, main_tex: str, bib_text: str = "", settings: dict | None = None):
    pdir = tmp_path / "proj"
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "main.tex").write_text(main_tex, encoding="utf-8")
    if bib_text:
        (pdir / "refs.bib").write_text(bib_text, encoding="utf-8")
    s = {"source_format": "latex", "latex": {"main": "main.tex"}}
    if settings:
        s.update(settings)
    return SimpleNamespace(id="p4a", dir=str(pdir), studio_dir=str(pdir / ".studio"), settings=s)


def _attach_fake_build(project, pdf_bytes: bytes, log_text: str = "") -> str:
    bid = "b_20260101_000001"
    bdir = os.path.join(latex_build.builds_dir(project), bid)
    os.makedirs(bdir, exist_ok=True)
    atomic.write_bytes(os.path.join(bdir, "out.pdf"), pdf_bytes)
    if log_text:
        atomic.write_text(os.path.join(bdir, "main.log"), log_text)
    manifest = {
        "build_id": bid,
        "pid": project.id,
        "engine": "xelatex",
        "main": "main.tex",
        "status": "ok",
        "error": None,
        "started_at": "2026-01-01T00:00:00Z",
        "duration_ms": 120,
        "digest": latex_build.digest_source(project),
    }
    atomic.write_json(os.path.join(bdir, "manifest.json"), manifest)
    return bid


def test_blind_pdf_metadata_detects_author_and_terms(tmp_path):
    tex = r"""\documentclass{article}
\begin{document}
\section{Intro}
Anonymous draft text.
\end{document}
"""
    proj = _make_latex_project(tmp_path, tex)
    # 1) 无构建时 unknown
    rep0 = latex_preflight.run_latex_double_blind(proj)
    st0 = {it["rule_id"]: it for it in rep0["items"]}
    assert st0["blind-pdf-metadata"]["status"] == "unknown"

    # 2) 含 /Author 与屏蔽词的 PDF → warn 并提示 \hypersetup{pdfauthor={}}
    dirty_pdf = _make_pdf_bytes(["Hello"], {"/Author": "Alice Wang", "/Creator": "LabX-Tool"})
    _attach_fake_build(proj, dirty_pdf)
    rep1 = latex_preflight.run_latex_double_blind(proj, blind_terms=("LabX",))
    st1 = {it["rule_id"]: it for it in rep1["items"]}
    assert st1["blind-pdf-metadata"]["status"] == "warn"
    assert "Alice Wang" in st1["blind-pdf-metadata"]["evidence"]
    assert "pdfauthor" in st1["blind-pdf-metadata"]["evidence"]

    # 3) 干净 PDF → pass
    clean_pdf = _make_pdf_bytes(["Hello"], {"/Author": "Anonymous", "/Creator": "TeX"})
    _attach_fake_build(proj, clean_pdf)
    rep2 = latex_preflight.run_latex_double_blind(proj, blind_terms=("LabX",))
    st2 = {it["rule_id"]: it for it in rep2["items"]}
    assert st2["blind-pdf-metadata"]["status"] == "pass"


def test_submission_readiness_venue_preset_pages_log_and_verify(tmp_path):
    tex = r"""\documentclass{article}
\begin{document}
\begin{abstract}
This paper studies efficient alignment for large models across diverse benchmarks with rigorous evaluation and reproducibility checks across multiple settings and ablations.
\end{abstract}
\keywords{alignment, scaling, evaluation, benchmark}
\section{Introduction}
We cite \cite{smith2024}.
\end{document}
"""
    bib = "@article{smith2024, title={Alpha}, author={Smith, A.}, year={2024}, journal={ICLR}}\n"
    proj = _make_latex_project(tmp_path, tex, bib, settings={"submission": {"venue": "NeurIPS 2026"}})
    # 10 页 PDF：前 9 页正文 + 第 10 页页首 References
    pages = [f"Body page {i}" for i in range(1, 10)] + ["References\n[1] Smith 2024"]
    pdf_bytes = _make_pdf_bytes(pages)
    log_text = (
        "Overfull \\hbox (18.4pt too wide) in paragraph at lines 10--12\n"
        "LaTeX Warning: Label `fig:arch' multiply defined.\n"
    )
    _attach_fake_build(proj, pdf_bytes, log_text=log_text)
    library.rebuild_from_bib(proj)
    # 写入 citation-verify 缓存（含 unverified + published_upgrade）
    os.makedirs(os.path.join(proj.dir, ".studio"), exist_ok=True)
    atomic.write_json(
        os.path.join(proj.dir, citation_verify.CACHE_FILE),
        {
            "checked_at": time.time(),
            "total": 2,
            "counts": {"verified": 1, "unverified": 1, "mismatch": 0, "retracted": 0, "error": 0},
            "items": [
                {"reference_id": "r1", "citation_key": "ghost2024", "status": "unverified"},
                {
                    "reference_id": "r2",
                    "citation_key": "pre2024",
                    "status": "verified",
                    "published_upgrade": {"venue": "NeurIPS", "doi": "10.1000/nips"},
                },
            ],
        },
    )

    # 1) 自动匹配 NeurIPS（9 页上限）：正文估算 9 页 → 页数 pass，但缺 Limitations/Checklist → warn
    rep_auto = latex_preflight.run_submission_readiness(proj)
    assert rep_auto["venue_preset"] == "neurips"
    st = {it["rule_id"]: it for it in rep_auto["items"]}
    assert st["sub-pdf-pages"]["status"] == "pass"
    assert "9 页" in st["sub-pdf-pages"]["evidence"]
    assert st["sub-venue-requirements"]["status"] == "warn"
    assert st["sub-build-log-health"]["status"] == "warn"
    assert "18.4pt" in st["sub-build-log-health"]["evidence"]
    assert "fig:arch" in st["sub-build-log-health"]["evidence"]
    assert st["sub-citation-verify"]["status"] == "warn"
    assert "未检出" in st["sub-citation-verify"]["evidence"]
    assert "正式发表版本" in st["sub-citation-verify"]["evidence"]

    # 2) 显式选择 CVPR（8 页上限）：9 页正文超限 → sub-pdf-pages warn
    rep_cvpr = latex_preflight.run_submission_readiness(proj, venue_preset="cvpr")
    assert rep_cvpr["venue_preset"] == "cvpr"
    st_cvpr = {it["rule_id"]: it for it in rep_cvpr["items"]}
    assert st_cvpr["sub-pdf-pages"]["status"] == "warn"
    assert "超出" in st_cvpr["sub-pdf-pages"]["evidence"]


def test_unknown_citations_hallucination_gate(tmp_path):
    tex = r"\documentclass{article}\begin{document}See \cite{known2024}.\end{document}"
    bib = "@article{known2024, title={Known}, author={Doe, J.}, year={2024}}\n"
    proj = _make_latex_project(tmp_path, tex, bib)
    unknown = pp.find_unknown_citations(proj, r"As shown by \cite{known2024,ghost2029} and \citep[p.2]{fake2099}.")
    assert unknown == ["ghost2029", "fake2099"]
    assert pp.find_unknown_citations(proj, r"Only \cite{known2024} here.") == []


def test_citation_verify_concurrency_crossref_fallback_and_arxiv_upgrade(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LIBRARY_SOURCES_ON", True)

    active = 0
    max_active = 0

    async def fake_lookup_doi(doi: str):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        try:
            await asyncio.sleep(0.03)
            return {
                "source": "crossref",
                "fields": {"title": f"Paper for {doi}", "year": "2024", "authors": ["Alice Smith"], "doi": doi},
                "retraction": {"status": "unknown"},
            }
        finally:
            active -= 1

    async def fake_lookup_arxiv(aid: str):
        return {
            "source": "arxiv",
            "fields": {"title": "Preprint Paper Title", "year": "2023", "authors": ["Bob Lee"], "arxiv_id": aid},
            "retraction": {"status": "unknown"},
        }

    async def fake_search_openalex(query: str, limit: int = 5):
        return []  # OpenAlex 故意未命中，触发 Crossref query.bibliographic 兜底

    async def fake_search_crossref(query: str, limit: int = 5):
        if "Preprint Paper Title" in query:
            return [{
                "source": "crossref",
                "fields": {
                    "title": "Preprint Paper Title",
                    "year": "2024",
                    "authors": ["Bob Lee"],
                    "venue": "ICML 2024",
                    "doi": "10.1000/icml2024",
                    "entry_type": "inproceedings",
                },
                "retraction": {"status": "unknown"},
            }]
        return [{
            "source": "crossref",
            "fields": {
                "title": "Fallback Only Crossref Title",
                "year": "2024",
                "authors": ["Carol Wu"],
                "doi": "10.1000/fb2024",
            },
            "retraction": {"status": "unknown"},
        }]

    monkeypatch.setattr(library_sources, "lookup_doi", fake_lookup_doi)
    monkeypatch.setattr(library_sources, "lookup_arxiv", fake_lookup_arxiv)
    monkeypatch.setattr(library_sources, "search_openalex", fake_search_openalex)
    monkeypatch.setattr(library_sources, "search_crossref", fake_search_crossref)

    entries = [
        library.LibraryEntry(
            reference_id=f"ref_{i:012x}",
            citation_key=f"k{i}",
            title=f"Paper for 10.1000/d{i}",
            authors=["Alice Smith"],
            year="2024",
            doi=f"10.1000/d{i}",
        )
        for i in range(6)
    ]
    entries.append(
        library.LibraryEntry(
            reference_id="ref_aaaaaaaaaaaa",
            citation_key="pre2023",
            title="Preprint Paper Title",
            authors=["Bob Lee"],
            year="2023",
            arxiv_id="2301.12345",
        )
    )
    entries.append(
        library.LibraryEntry(
            reference_id="ref_bbbbbbbbbbbb",
            citation_key="fb2024",
            title="Fallback Only Crossref Title",
            authors=["Carol Wu"],
            year="2024",
        )
    )

    rep = asyncio.run(citation_verify.verify_entries(str(tmp_path), entries))
    assert max_active >= 2 and max_active <= citation_verify.VERIFY_CONCURRENCY
    by_key = {it["citation_key"]: it for it in rep["items"]}
    assert by_key["fb2024"]["status"] == "verified"
    assert by_key["fb2024"]["source"] == "crossref"
    assert by_key["pre2023"]["status"] == "verified"
    assert by_key["pre2023"]["published_upgrade"]["doi"] == "10.1000/icml2024"
    assert by_key["pre2023"]["published_upgrade"]["venue"] == "ICML 2024"


def test_bibtex_safe_escape_and_acronym_protection():
    raw = r"R&D: 50% LLM_v2 #1 $x_i$ price $9 and \& {CNN} BERT"
    escaped = library.escape_bibtex_text(raw, protect_acronyms=True)
    assert r"R\&D" in escaped
    assert r"50\%" in escaped
    assert r"\_v2" in escaped
    assert r"\#1" in escaped
    assert r"$x_i$" in escaped  # 数学段保持原样
    assert r"\$9" in escaped  # 未配对 $ 被转义
    assert r"\&" in escaped and r"\\&" not in escaped
    assert "{LLM}" in escaped
    assert "{BERT}" in escaped
    assert "{CNN}" in escaped and "{{CNN}}" not in escaped

    fields = library._entry_fields_from_candidate({
        "entry_type": "article",
        "title": "A & B for LLM Evaluation",
        "venue": "IEEE Trans. on AI & ML",
        "url": "https://example.org/a_b?x=1%202",
        "doi": "10.1000/a_b",
    })
    assert fields["title"] == r"A \& B for {LLM} Evaluation"
    assert fields["journal"] == r"{IEEE} Trans. on {AI} \& {ML}"
    assert fields["url"] == "https://example.org/a_b?x=1%202"
    assert fields["doi"] == "10.1000/a_b"


def test_pdf_staging_commit_tags_notes_and_key_rename_api(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(config, "AUTH_ON", False)
    from fastapi import FastAPI

    from app.domain.projects import ProjectStore
    from app.routes import latex, library_entries
    from app.routes import library as library_route

    store = ProjectStore(str(tmp_path / "projects"))
    proj = store.create("p4a-lib", "P4A Lib")
    proj.settings["source_format"] = "latex"
    proj.settings["latex"] = {"main": "main.tex"}
    store.save_settings(proj.id, proj.settings)
    pid = proj.id
    mini_app = FastAPI()
    mini_app.state.store = store
    mini_app.include_router(latex.router)
    mini_app.include_router(library_route.router)
    mini_app.include_router(library_entries.router)

    with TestClient(mini_app) as client:
        # 写入一个引用 \cite{oldkey} 的 main.tex 与空 p4a.bib
        atomic.write_text(
            os.path.join(latex_build.source_root(proj), "main.tex"),
            r"\documentclass{article}\begin{document}See \cite{oldkey}.\end{document}",
        )
        r_bib = client.post(f"/api/projects/{pid}/library/bib-file", json={"name": "p4a.bib"})
        assert r_bib.status_code == 200, r_bib.text

        # 1) 暂存 PDF 并在 commit 时自动归档附件
        pdf_raw = _make_pdf_bytes(["Attention Is All You Need\n10.1000/demo"])
        token = library_pdf.stage_pdf(proj.dir, pdf_raw, "demo.pdf")
        bib_read = client.get(f"/api/projects/{pid}/latex/files/p4a.bib").json()
        commit_r = client.post(
            f"/api/projects/{pid}/library/commit",
            json={
                "entries": [{
                    "citation_key": "oldkey",
                    "entry_type": "article",
                    "title": "Demo Paper",
                    "authors": ["Alice"],
                    "year": "2024",
                    "staged_pdf_token": token,
                }],
                "target_bib": "p4a.bib",
                "base_sha": bib_read["sha"],
            },
        )
        assert commit_r.status_code == 200, commit_r.text
        body = commit_r.json()
        assert body["attached_pdfs"] == 1
        rid = body["reference_ids"][0]
        assert rid in library_pdf.attached_map(proj.dir)

        # 2) tags / notes 库外元数据保存且不修改 .bib
        bib_before = client.get(f"/api/projects/{pid}/latex/files/p4a.bib").json()["content"]
        meta_r = client.patch(
            f"/api/projects/{pid}/library/entries/{rid}/meta",
            json={"tags": ["baseline", "LLM", "llm"], "notes": "核心基线论文"},
        )
        assert meta_r.status_code == 200, meta_r.text
        assert meta_r.json()["entry"]["tags"] == ["baseline", "LLM"]
        assert meta_r.json()["entry"]["notes"] == "核心基线论文"
        bib_after = client.get(f"/api/projects/{pid}/latex/files/p4a.bib").json()["content"]
        assert bib_after == bib_before

        # 3) cite_counts 返回真实引用次数
        lib_r = client.get(f"/api/projects/{pid}/library").json()
        assert lib_r["cite_counts"]["oldkey"] == 1
        ent_row = next(e for e in lib_r["entries"] if e["reference_id"] == rid)
        assert ent_row["tags"] == ["baseline", "LLM"]

        # 4) 修改 Citation Key 并验证 tags/notes 保留且 .bib 更新
        bib_sha = client.get(f"/api/projects/{pid}/latex/files/p4a.bib").json()["sha"]
        ren_r = client.patch(
            f"/api/projects/{pid}/library/entries/{rid}",
            json={"fields": {"citation_key": "newkey2025"}, "base_sha": bib_sha},
        )
        assert ren_r.status_code == 200, ren_r.text
        assert ren_r.json()["entry"]["citation_key"] == "newkey2025"
        assert ren_r.json()["entry"]["tags"] == ["baseline", "LLM"]
        assert ren_r.json()["entry"]["notes"] == "核心基线论文"
        bib_final = client.get(f"/api/projects/{pid}/latex/files/p4a.bib").json()["content"]
        assert "@article{newkey2025," in bib_final
