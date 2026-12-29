# -*- coding: utf-8 -*-
r"""Phase 4B 回归与功能测试：
1. project_archive 排除 .studio/library/staged/
2. Excalidraw 矢量 SVG 净化/保存/导出/发布 + charts.py 期刊栏宽预设
3. LaTeX 媒体文件引用扫描、重命名联动更新 \includegraphics 与删除
4. Rebuttal 快照 Diff 提取与起草上下文注入
5. 公开审阅页水印 Diff PDF (/api/public/{token}/diff-pdf)
6. 多里程碑截稿日历 + AoE 时区 + .ics 多事件导出
7. Word 重排 prune_uncited 清理未引用文献
8. 一键克隆项目 POST /api/projects/{pid}/clone 与权限/清洗边界
9. shared_assets 导入 .bib 同步触发协同通知与 Git 提交
"""
from __future__ import annotations

import base64
import io
import json
import os
import zipfile
from types import SimpleNamespace

from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from pypdf import PdfWriter

from app import atomic, auth, config
from app.domain import (
    cases,
    latex_build,
    latex_diff,
    latex_history,
    project_archive,
    public_share,
    word_citations,
)
from app.domain import rebuttal as rb
from app.domain.library import LibraryEntry
from app.domain.projects import ProjectStore
from app.routes import archive as archive_route
from app.routes import charts as charts_route
from app.routes import deadlines as deadlines_route
from app.routes import latex as latex_route
from app.routes import project_figures as pf_route
from app.routes import public as public_route
from app.routes import shared_assets as shared_route


def _mini_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), color=(12, 34, 56)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _mini_pdf_bytes() -> bytes:
    w = PdfWriter()
    w.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def _make_latex_project(store: ProjectStore, pid: str = "p4b-tex", title: str = "Demo Paper"):
    proj = store.create(pid, title)
    proj.settings["document_type"] = "paper"
    proj.settings["source_format"] = "latex"
    proj.settings["latex"] = {"main": "main.tex", "engine": "xelatex"}
    store.save_settings(proj.id, proj.settings)
    root = latex_build.source_root(proj)
    os.makedirs(os.path.join(root, "figures"), exist_ok=True)
    atomic.write_text(
        os.path.join(root, "main.tex"),
        "\\documentclass{article}\n\\begin{document}\n"
        "\\includegraphics[width=0.8\\linewidth]{figures/arch.png}\n"
        "% \\includegraphics{figures/arch.png}\n"
        "\\end{document}\n",
    )
    atomic.write_bytes(os.path.join(root, "figures", "arch.png"), b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
    return store.get(pid)


def test_archive_excludes_staged_pdfs_and_clone_sanitizes(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AUTH_ON", False)
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-clone-src", "Original Paper")
    staged_pdf = os.path.join(proj.dir, ".studio", "library", "staged", "temp.pdf")
    os.makedirs(os.path.dirname(staged_pdf), exist_ok=True)
    atomic.write_bytes(staged_pdf, b"%PDF-1.4 temp")
    c = cases.ensure_case(proj.dir)
    cases.save_case(
        proj.dir,
        c.model_copy(update={"owner_user_id": "u-old", "related": [cases.RelatedCase(pid="p-other", relation="other")]}),
    )

    zip_bytes, _ = project_archive.export_project_archive(proj)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        names = set(zf.namelist())
        assert ".studio/library/staged/temp.pdf" not in names
        assert "main.tex" in names

    app = FastAPI()
    app.state.store = store
    app.include_router(archive_route.router)
    client = TestClient(app)
    res = client.post(f"/api/projects/{proj.id}/clone", json={"title": "Cloned Paper"})
    assert res.status_code == 200, res.text
    cloned_pid = res.json()["project"]["id"]
    assert cloned_pid != proj.id
    cloned = store.get(cloned_pid)
    assert cloned.title == "Cloned Paper"
    assert not os.path.exists(os.path.join(cloned.dir, ".studio", "library", "staged", "temp.pdf"))
    cloned_case = cases.load_case(cloned.dir)
    assert cloned_case.owner_user_id is None
    assert cloned_case.related == []
    assert auth.ROUTE_ROLE.get("/api/projects/{pid}/clone") == "viewer"


def test_diagram_vector_svg_sanitize_export_publish_and_chart_preset(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AUTH_ON", False)
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-fig", "Figure Paper")

    app = FastAPI()
    app.state.store = store
    app.include_router(pf_route.router)
    client = TestClient(app)

    dirty_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60" onclick="alert(1)">'
        '<script>evil()</script><rect width="80" height="40" fill="none" /></svg>'
    )
    scene = json.dumps({"type": "excalidraw", "version": 2, "elements": [{"id": "e1", "type": "rectangle"}]})
    r_create = client.post(
        f"/api/project-figures/{proj.id}",
        json={
            "kind": "diagram",
            "name": "System Arch",
            "scene": scene,
            "png_data_url": _mini_png_data_url(),
            "svg": dirty_svg,
        },
    )
    assert r_create.status_code == 200, r_create.text
    fig = r_create.json()["figure"]
    assert fig["has_svg"] is True

    r_exp = client.get(f"/api/project-figures/{proj.id}/{fig['id']}/export?format=svg")
    assert r_exp.status_code == 200
    assert b"<script" not in r_exp.content
    assert b"onclick" not in r_exp.content
    assert b"<svg" in r_exp.content

    r_pub = client.post(
        f"/api/project-figures/{proj.id}/{fig['id']}/publish-latex",
        json={"stem": "sys-arch", "overwrite": True, "format": "svg"},
    )
    assert r_pub.status_code == 200, r_pub.text
    body = r_pub.json()
    assert body["path"] == "figures/sys-arch.svg"
    assert "\\includesvg" in body["snippet"]
    assert os.path.isfile(os.path.join(latex_build.source_root(proj), "figures", "sys-arch.svg"))

    # 期刊栏宽预设：single_col 渲染宽度明显小于 wide
    single_png = charts_route.render_png(
        charts_route.ChartIn(
            type="bar",
            categories=["Model A", "Model B", "Model C", "Model D"],
            series=[charts_route.SeriesIn(name="Acc", values=[81.0, 84.5, 88.2, 91.0])],
            layout_preset="single_col",
            dpi=100,
        )
    )
    wide_png = charts_route.render_png(
        charts_route.ChartIn(
            type="bar",
            categories=["Model A", "Model B", "Model C", "Model D"],
            series=[charts_route.SeriesIn(name="Acc", values=[81.0, 84.5, 88.2, 91.0])],
            layout_preset="wide",
            dpi=100,
        )
    )
    w_single, _ = charts_route._png_ihdr_size(single_png)
    w_wide, _ = charts_route._png_ihdr_size(wide_png)
    assert w_single < w_wide


def test_latex_media_references_rename_rewrite_and_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AUTH_ON", False)
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-media", "Media Paper")

    app = FastAPI()
    app.state.store = store
    app.include_router(latex_route.router)
    client = TestClient(app)

    r_refs = client.get(f"/api/projects/{proj.id}/latex/files/figures/arch.png/references")
    assert r_refs.status_code == 200, r_refs.text
    refs = r_refs.json()["references"]
    assert len(refs) == 1
    assert refs[0]["file"] == "main.tex"
    assert refs[0]["line"] == 3  # 忽略了第 4 行的注释引用

    r_ren = client.post(
        f"/api/projects/{proj.id}/latex/files/figures/arch.png/rename",
        json={"new_path": "figures/pipeline.png", "update_references": True},
    )
    assert r_ren.status_code == 200, r_ren.text
    assert r_ren.json()["updated_references"] == ["main.tex"]
    tex = latex_build.read_source_file(proj, "main.tex")
    assert "figures/pipeline.png" in tex
    assert "% \\includegraphics{figures/arch.png}" in tex  # 注释行保持不动

    r_del = client.delete(f"/api/projects/{proj.id}/latex/files/figures/pipeline.png")
    assert r_del.status_code == 200, r_del.text
    assert len(r_del.json()["affected_references"]) == 1
    assert not os.path.exists(os.path.join(latex_build.source_root(proj), "figures", "pipeline.png"))
    assert auth.ROUTE_ROLE.get("/api/projects/{pid}/latex/files/{rel:path}/references") == "viewer"


def test_rebuttal_snapshot_diff_context_injected(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-rb", "Rebuttal Paper")
    sha1 = latex_history.commit(proj.dir, "initial", force=True)
    assert sha1
    atomic.write_text(
        os.path.join(latex_build.source_root(proj), "main.tex"),
        "\\documentclass{article}\n\\begin{document}\nAdded ablation experiment Table 2.\n\\end{document}\n",
    )

    items, warns = rb.parse_review_comments("Reviewer 1:\n1. Please add ablation study.")
    st = rb.import_comments(proj.dir, items, warns, "replace")
    item_id = st["items"][0]["id"]
    rb.update_item(
        proj.dir,
        item_id,
        {"location": {"file": "main.tex"}, "snapshot": {"type": "latex-history", "sha": sha1, "file": "main.tex"}},
    )
    _, messages, _ = rb.prepare_draft_context_with_round(store, proj.id, item_id, None, include_snapshot_diff=True)
    user_msg = messages[-1]["content"]
    assert "Added ablation experiment Table 2." in user_msg
    assert "```diff" in user_msg


def test_public_diff_pdf_and_multi_milestone_deadlines(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AUTH_ON", False)
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-pub", "NeurIPS Paper")
    proj.settings["submission"] = {
        "venue": "NeurIPS 2026",
        "stage": "drafting",
        "deadline": "2026-05-15",
        "abstract_deadline": "2026-05-08",
        "rebuttal_deadline": "2026-08-05",
        "camera_ready_deadline": "2026-10-20",
        "aoe": True,
        "url": "https://openreview.net/group?id=NeurIPS.cc/2026",
        "notes": "9 pages limit",
    }
    store.save_settings(proj.id, proj.settings)

    # 准备一条成功的 latexdiff 产物
    diff_id = "20260101-120000-123456789"
    ddir = os.path.join(latex_diff.diffs_dir(proj), diff_id)
    os.makedirs(ddir, exist_ok=True)
    atomic.write_bytes(os.path.join(ddir, "diff.pdf"), _mini_pdf_bytes())
    atomic.write_json(
        os.path.join(ddir, "manifest.json"),
        {
            "diff_id": diff_id,
            "status": "ok",
            "base_sha": "aaa1111",
            "target_sha": "work",
            "base_label": "v1",
            "target_label": "work",
            "created_at": 1700000000,
        },
    )

    async def _fake_resolve(token, **_kw):
        row = SimpleNamespace(
            token=token,
            project_id=proj.id,
            scope="comment",
            allow_download=True,
            baseline="current",
            expires_at=None,
        )
        return public_share.Grant(row, {"allow_comment": True, "allow_download": True, "allow_copy": True})

    monkeypatch.setattr(public_share, "resolve", _fake_resolve)
    app = FastAPI()
    app.state.store = store
    app.include_router(public_route.router)
    app.include_router(deadlines_route.router)
    client = TestClient(app)

    r_diff = client.get("/api/public/tok-123/diff-pdf")
    assert r_diff.status_code == 200, r_diff.text
    assert r_diff.headers["content-type"] == "application/pdf"
    assert r_diff.content.startswith(b"%PDF")
    assert r_diff.headers.get("x-diff-id") == diff_id

    r_dl = client.get("/api/deadlines")
    assert r_dl.status_code == 200, r_dl.text
    row = r_dl.json()["items"][0]
    assert row["aoe"] is True
    assert row["abstract_deadline"] == "2026-05-08"
    assert row["rebuttal_deadline"] == "2026-08-05"
    assert row["camera_ready_deadline"] == "2026-10-20"
    assert len(row["milestones"]) == 4

    r_ics = client.get("/api/deadlines/calendar.ics")
    assert r_ics.status_code == 200
    ics_text = r_ics.text
    assert "UID:deadline-p4b-pub-abstract@paper-studio.local" in ics_text
    assert "UID:deadline-p4b-pub-rebuttal@paper-studio.local" in ics_text
    assert "UID:deadline-p4b-pub-camera_ready@paper-studio.local" in ics_text
    assert "(AoE)" in ics_text


def test_word_renumber_prune_uncited_and_shared_assets_sync(tmp_path, monkeypatch):
    # 1) Word 重排 prune_uncited=True 清理文末未引用条目
    doc = Document()
    doc.add_paragraph("Method builds on prior work [2].")
    doc.add_paragraph(word_citations.HEAD_MARKER)
    doc.add_paragraph("[1] Uncited Ref. 2020.")
    doc.add_paragraph("[2] Cited Ref. 2024.")
    doc.add_paragraph(word_citations.TAIL_MARKER)
    buf = io.BytesIO()
    doc.save(buf)

    entries = {
        "r1": LibraryEntry(reference_id="r1", citation_key="uncited2020", entry_type="article", title="Uncited Ref", authors=["Alice"], year="2020"),
        "r2": LibraryEntry(reference_id="r2", citation_key="cited2024", entry_type="article", title="Cited Ref", authors=["Bob"], year="2024"),
    }
    res = word_citations.renumber_docx(
        buf.getvalue(),
        citation_order=["r1", "r2"],
        entries=entries,
        style="gb-t-7714-2015",
        prune_uncited=True,
    )
    assert res["order"] == ["r2"]
    assert res["mapping"] == {"2": "1"}
    assert any("未引用" in w for w in res["warnings"])
    out_doc = Document(io.BytesIO(res["data"]))
    texts = [p.text for p in out_doc.paragraphs]
    assert "[1]" in texts[0]
    bib_lines = [t for t in texts if t.startswith("[1] ")]
    assert len(bib_lines) == 1
    assert "Cited Ref" in bib_lines[0]
    assert not any("Uncited Ref" in t for t in texts)

    # 2) shared_assets 导入 .bib 后触发协同通知与 Git 提交
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AUTH_ON", False)
    store = ProjectStore(str(tmp_path))
    proj = _make_latex_project(store, "p4b-shared", "Shared Bib Paper")
    notified: list[str] = []
    committed: list[str] = []

    from app.domain import latex_collab

    def _fake_notify(project_obj) -> int:
        notified.append(project_obj.id)
        return 1

    monkeypatch.setattr(latex_collab, "notify_project_external_write", _fake_notify)
    monkeypatch.setattr(
        latex_history,
        "commit",
        lambda d, msg, *_a, **_kw: committed.append(msg) or "abc1234",
    )

    app = FastAPI()
    app.state.store = store
    app.include_router(shared_route.router)
    client = TestClient(app)

    r_add = client.post(
        "/api/shared/library",
        json={"bibtex": "@article{vaswani2017, title={Attention Is All You Need}, author={Vaswani, Ashish}, year={2017}}"},
    )
    assert r_add.status_code == 200, r_add.text
    item_id = r_add.json()["items"][0]["id"]

    r_imp = client.post(f"/api/projects/{proj.id}/library/import-from-shared", json={"item_ids": [item_id]})
    assert r_imp.status_code == 200, r_imp.text
    assert r_imp.json()["imported"] == 1
    assert notified == [proj.id]
    assert any("refs.bib" in m for m in committed)
