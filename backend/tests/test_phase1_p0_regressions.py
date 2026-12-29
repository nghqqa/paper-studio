# -*- coding: utf-8 -*-
"""Phase 1 (P0) 阻断级修复回归测试。"""

from __future__ import annotations

import asyncio
import io
import json
import os
import zipfile

from app import auth, config
from app.domain import (
    cases,
    docx_export,
    latex_collab,
    latex_preflight,
    library_ops,
    project_archive,
    rebuttal,
    word_citations,
)
from app.domain.library import LibraryEntry
from app.routes import library_entries


def test_p0_1_pdf_entry_from_fields_preserves_full_bibtex_metadata():
    ent = library_entries._entry_from_fields(
        {
            "entry_type": "article",
            "title": "Attention Is All You Need",
            "authors": ["Vaswani, Ashish", "Shazeer, Noam"],
            "year": "2017",
            "venue": "NeurIPS",
            "volume": "30",
            "number": "1",
            "pages": "5998--6008",
            "publisher": "Curran Associates",
            "abstract": "The dominant sequence transduction models...",
        },
        fallback_doi="10.5555/3295222.3295349",
        fallback_arxiv="1706.03762",
    )
    assert ent.fields["journal"] == "NeurIPS"
    assert ent.fields["volume"] == "30"
    assert ent.fields["number"] == "1"
    assert ent.fields["pages"] == "5998--6008"
    assert ent.fields["doi"] == "10.5555/3295222.3295349"
    assert ent.fields["eprint"] == "1706.03762"
    assert ent.fields["abstract"].startswith("The dominant")
    assert "journal = {NeurIPS}" in ent.raw_bibtex
    assert "volume = {30}" in ent.raw_bibtex
    assert "doi = {10.5555/3295222.3295349}" in ent.raw_bibtex
    assert "eprint = {1706.03762}" in ent.raw_bibtex
    assert "abstract = {" in ent.raw_bibtex


def test_p0_2_acm_preserves_citation_order_and_lncs_label_regex():
    entries = [
        LibraryEntry(
            reference_id="r_z",
            citation_key="zhang2024",
            entry_type="article",
            title="Zebra Study",
            authors=["Zhang, Wei"],
            year="2024",
            venue="TOIS",
            fields={"title": "Zebra Study", "author": "Zhang, Wei", "year": "2024", "journal": "TOIS"},
        ),
        LibraryEntry(
            reference_id="r_a",
            citation_key="adams2020",
            entry_type="article",
            title="Alpha Study",
            authors=["Adams, Bob"],
            year="2020",
            venue="TOIS",
            fields={"title": "Alpha Study", "author": "Adams, Bob", "year": "2020", "journal": "TOIS"},
        ),
    ]
    acm_file = os.path.join(config.BACKEND_DIR, "app", "csl", "acm.csl")
    res = library_ops.render_csl_bibliography(entries, "acm", acm_file)
    assert "Zebra Study" in res["bibliography"][0]
    assert "Alpha Study" in res["bibliography"][1]

    rendered = word_citations._render_entries(["r_z", "r_a"], {e.reference_id: e for e in entries}, "acm")
    assert rendered[0].startswith("[1] ") and "Zebra Study" in rendered[0]
    assert rendered[1].startswith("[2] ") and "Alpha Study" in rendered[1]

    assert word_citations._ENTRY_LABEL_RE.match("1. Zhang, W.: Zebra Study.")
    assert word_citations._ENTRY_LABEL_RE.match("[1] Zhang, W.")
    assert word_citations._ENTRY_LABEL_RE.match("  2) Adams, B.")


def test_p0_3_docx_export_verify_numbering_supports_strings_english_and_chapters(tmp_path):
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        '<w:p><w:pPr><w:pStyle w:val="ImageCaption"/></w:pPr><w:r><w:t>Figure 1-1. Overview</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:pStyle w:val="TableCaption"/></w:pPr><w:r><w:t>Table 1-1. Metrics</w:t></w:r></w:p>'
        '<w:bookmarkStart w:id="1" w:name="eq:loss"/>'
        "<w:p><w:r><w:t>E = mc^2 (1-1)</w:t></w:r></w:p>"
        '<w:bookmarkEnd w:id="1"/>'
        "</w:body></w:document>"
    )
    docx_file = tmp_path / "sample.docx"
    with zipfile.ZipFile(docx_file, "w") as zf:
        zf.writestr("word/document.xml", doc_xml)
    numbering = {
        "figures": [{"id": "fig:ov", "n": "1-1"}],
        "tables": [{"id": "tab:m", "n": "1-1"}],
        "equations": [{"label": "eq:loss", "n": "1-1"}],
    }
    issues = docx_export._verify_numbering(str(docx_file), numbering)
    assert issues == []


def test_p0_5_latex_preflight_glossary_fingerprint_matches_report(tmp_path):
    from types import SimpleNamespace

    pdir = tmp_path / "proj"
    (pdir / ".studio").mkdir(parents=True)
    (pdir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nHello world.\n\\end{document}\n",
        encoding="utf-8",
    )
    (pdir / ".studio" / "glossary.json").write_text(
        json.dumps([{"id": "g1", "term": "LLM", "aliases": ["large lm"], "enforce": True}]),
        encoding="utf-8",
    )
    proj = SimpleNamespace(
        id="p1",
        dir=str(pdir),
        studio_dir=str(pdir / ".studio"),
        settings={"source_format": "latex", "latex": {"main": "main.tex", "engine": "pdflatex"}},
    )
    for rid in ("latex-general", "submission-readiness"):
        rep = latex_preflight.run_checks(proj, rid)
        fp = latex_preflight.current_fingerprint(proj, rid)
        assert rep["digest_sha"] == fp
        assert ".studio/glossary.json" in rep["digest"]

    # 修改术语表后指纹随之改变（真正过期）
    old_fp = latex_preflight.current_fingerprint(proj, "latex-general")
    (pdir / ".studio" / "glossary.json").write_text(
        json.dumps([{"id": "g1", "term": "LLM", "aliases": ["L.L.M."], "enforce": True}]),
        encoding="utf-8",
    )
    assert latex_preflight.current_fingerprint(proj, "latex-general") != old_fp


def test_p0_6_rebuttal_retains_reviewer_lead_paragraph_as_general():
    text = (
        "Reviewer 1:\n"
        "This paper addresses an important problem with clear presentation, though experiments need strengthening.\n"
        "1. Missing ablation study on component B.\n"
        "2. Typo in Figure 3 caption.\n"
    )
    items, _warnings = rebuttal.parse_review_comments(text)
    assert len(items) == 3
    assert items[0]["reviewer"] == "Reviewer 1"
    assert items[0]["category"] == "general"
    assert "addresses an important problem" in items[0]["text"]
    assert "ablation study" in items[1]["text"]
    assert "Figure 3" in items[2]["text"]


def test_p0_4_collab_room_has_flush_lock_and_serializes_external_write(tmp_path):
    pdir = tmp_path / "proj"
    pdir.mkdir()
    tex = pdir / "main.tex"
    tex.write_text("v1", encoding="utf-8")

    async def _run():
        loop = asyncio.get_running_loop()
        room = latex_collab.CollabRoom("p1", "main.tex", str(pdir), str(tex), "latex-file-main", loop)
        room.load_from_disk_sync()
        assert isinstance(room._flush_lock, asyncio.Lock)
        with room.ydoc.transaction():
            room.ytext.insert(len(str(room.ytext)), " edit")
        room.dirty = True
        flushed = await room.flush_to_disk()
        assert flushed is True
        assert tex.read_text(encoding="utf-8") == "v1 edit"
        changed = await room.apply_external_write("v2 external")
        assert changed is True
        assert room.get_text() == "v2 external"
        assert room.dirty is False

    asyncio.run(_run())


def test_p0_9_synctex_route_roles_and_archive_case_sanitization(tmp_path):
    assert auth.required_role("POST", "/api/projects/{pid}/latex/builds/{build_id}/synctex/view") == "viewer"
    assert auth.required_role("POST", "/api/projects/{pid}/latex/builds/{build_id}/synctex/edit") == "viewer"

    from app.domain import paper_templates
    from app.domain.projects import ProjectStore

    store = ProjectStore(str(tmp_path / "projects"))
    seed = paper_templates.get("latex", "blank")["seed"]
    proj = store.create_latex_demo("src-proj", seed_dir=seed, title="Archive Clean Test")
    c = cases.load_case(proj.dir).model_copy(
        update={
            "owner_user_id": "old-owner-123",
            "confirmations": [{"id": "c1", "kind": "filing", "by": "old", "at": 1}],
            "related": [{"pid": "other-proj", "kind": "parent", "note": "secret"}],
        }
    )
    cases.save_case(proj.dir, c)
    zip_bytes, _name = project_archive.export_project_archive(proj)

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        exported_case = json.loads(zf.read("case.json").decode("utf-8"))
        assert exported_case["owner_user_id"] is None
        assert exported_case["confirmations"] == []
        assert exported_case["related"] == []

    imported, _count = project_archive.import_project_archive(store, zip_bytes)
    imp_case = cases.load_case(imported.dir)
    assert imp_case.owner_user_id is None
    assert imp_case.confirmations == []
    assert imp_case.related == []
    claimed = cases.claim_owner(imported.dir, "new-owner-999", force=True)
    assert claimed.owner_user_id == "new-owner-999"


def test_p0_8_project_figures_migrates_legacy_and_isolates_published_copy(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from PIL import Image

    from app.domain import paper_templates
    from app.domain.projects import ProjectStore
    from app.main import app

    projects_root = tmp_path / "projects"
    projects_root.mkdir()
    monkeypatch.setattr(config, "PROJECTS_DIR", str(projects_root))
    monkeypatch.setattr(config, "AUTH_ON", False)
    old_store = app.state.store
    store = ProjectStore(str(projects_root))
    app.state.store = store
    try:
        seed = paper_templates.get("latex", "blank")["seed"]
        proj = store.create_latex_demo("fig-iso", seed_dir=seed, title="Fig Isolation")
        legacy_dir = projects_root / proj.id / "figures"
        legacy_dir.mkdir(parents=True, exist_ok=True)
        fid = "fig-1700000000-abcdef"
        buf = io.BytesIO()
        Image.new("RGB", (8, 8), color=(1, 2, 3)).save(buf, format="PNG")
        png_bytes = buf.getvalue()
        (legacy_dir / f"{fid}.png").write_bytes(png_bytes)
        (legacy_dir / "user_manual.png").write_bytes(png_bytes)
        (legacy_dir / "index.json").write_text(
            json.dumps([{"id": fid, "name": "中文图名", "bytes": len(png_bytes), "created_at": 1.0}]),
            encoding="utf-8",
        )

        client = TestClient(app)
        listed = client.get(f"/api/project-figures/{proj.id}")
        assert listed.status_code == 200
        assert len(listed.json()["figures"]) == 1
        # 内部文件已迁入 .studio/figures/，用户自有图片留在 figures/
        assert (projects_root / proj.id / ".studio" / "figures" / "index.json").is_file()
        assert (projects_root / proj.id / ".studio" / "figures" / f"{fid}.png").is_file()
        assert not (legacy_dir / "index.json").exists()
        assert (legacy_dir / "user_manual.png").is_file()

        # publish-latex 写入独立副本 figures/<fid>.png，删除图表库条目不破坏已发布文件
        pub = client.post(f"/api/project-figures/{proj.id}/{fid}/publish-latex", json={})
        assert pub.status_code == 200, pub.text
        published = projects_root / proj.id / "figures" / f"{fid}.png"
        assert published.is_file()
        assert client.delete(f"/api/project-figures/{proj.id}/{fid}").status_code == 200
        assert published.is_file()
    finally:
        app.state.store = old_store


def test_p0_9_allow_download_and_bulk_list_state_editor(tmp_path):
    import importlib
    import sys

    from fastapi.testclient import TestClient

    projects = tmp_path / "projects"
    projects.mkdir()
    env = {
        "PATENT_STUDIO_AUTH": "on",
        "PATENT_STUDIO_SECRET": "p0-acl-regression-secret-key-32-chars-minimum",
        "PATENT_PROJECTS_DIR": str(projects),
        "PATENT_STUDIO_LEGACY_DATABASE_URL": f"sqlite:///{tmp_path}/studio.db",
    }
    prev = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    try:
        for name in ("app.config", "app.auth.db", "app.auth.users", "app.auth.acl", "app.auth.router", "app.main"):
            if name in sys.modules:
                importlib.reload(sys.modules[name])
            else:
                importlib.import_module(name)
        from app.main import app

        def reg(tag):
            c = TestClient(app)
            em = f"{tag}@p0acl.example.com"
            assert c.post("/api/auth/register", json={"email": em, "password": "StrongPassword123!"}).status_code == 201
            assert c.post("/api/auth/cookie/login", data={"username": em, "password": "StrongPassword123!"}).status_code == 204
            return c, em

        reg("boot")
        owner, _ = reg("owner")
        editor, editor_email = reg("editor")
        viewer, viewer_email = reg("viewer")

        proj = owner.post("/api/projects/latex-demo", json={"template": "blank"}).json()
        pid = proj["id"]
        assert owner.put(f"/api/projects/{pid}/members", json={"email": editor_email, "role": "editor"}).status_code == 200
        assert owner.put(f"/api/projects/{pid}/members", json={"email": viewer_email, "role": "viewer"}).status_code == 200

        # 1. editor 批量 list_state 应成功（不再 403）
        bulk = editor.post("/api/projects/bulk", json={"pids": [pid], "action": "list_state", "state": "trashed"})
        assert bulk.status_code == 200, bulk.text
        assert bulk.json()["results"][0]["ok"] is True
        assert editor.post("/api/projects/bulk", json={"pids": [pid], "action": "list_state", "state": "active"}).status_code == 200

        # 2. allow_download=False 阻止非 owner 下载 export-submission / export-revision-kit / raw?dl=1 / builds / word-exports / diffs
        assert owner.put(f"/api/projects/{pid}/collab-settings", json={"allow_download": False}).status_code == 200
        # 放一张测试图片验证 raw 预览 vs dl=1 下载
        png_buf = io.BytesIO()
        from PIL import Image
        Image.new("RGB", (4, 4)).save(png_buf, format="PNG")
        (projects / pid / "pic.png").write_bytes(png_buf.getvalue())

        assert viewer.get(f"/api/projects/{pid}/latex/raw/pic.png").status_code == 200
        assert viewer.get(f"/api/projects/{pid}/latex/raw/pic.png?dl=1").status_code == 403
        assert viewer.post(f"/api/projects/{pid}/latex/export-submission", json={}).status_code == 403
        assert viewer.post(f"/api/projects/{pid}/latex/export-revision-kit", json={}).status_code == 403
        assert viewer.get(f"/api/projects/{pid}/latex/builds/b1/artifacts/out.pdf").status_code == 403
        assert viewer.get(f"/api/projects/{pid}/latex/word-exports/e1/artifacts/paper.docx").status_code == 403
        assert viewer.get(f"/api/projects/{pid}/latex/diffs/d1/pdf").status_code == 403
        # owner 豁免
        assert owner.get(f"/api/projects/{pid}/latex/raw/pic.png?dl=1").status_code == 200
    finally:
        for k, v in prev.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        for name in ("app.config", "app.auth.db", "app.auth.users", "app.auth.acl", "app.auth.router", "app.main"):
            if name in sys.modules:
                importlib.reload(sys.modules[name])

