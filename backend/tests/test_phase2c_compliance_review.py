# -*- coding: utf-8 -*-
"""Phase 2C 回归：出版级 Preflight 规则、7 大出版商 AI 披露模板与 AI Card JSON、模拟同行评审。"""

from __future__ import annotations

import importlib
import io
import json
import os
import sys
from datetime import UTC, datetime

import pytest
from docx import Document
from fastapi.testclient import TestClient

from app.ai.client import ChatResult
from app.domain import paper_proposals as pp


@pytest.fixture(scope="module")
def env(tmp_path_factory):
    base = tmp_path_factory.mktemp("phase2c")
    projects = base / "projects"
    projects.mkdir()
    vars_ = {
        "PATENT_STUDIO_AUTH": "on",
        "PATENT_STUDIO_SECRET": "phase2c-tests-secret-at-least-32-bytes",
        "PATENT_PROJECTS_DIR": str(projects),
        "PATENT_STUDIO_LEGACY_DATABASE_URL": f"sqlite:///{base}/studio.db",
        "PATENT_STUDIO_WORD_EDITOR": "on",
        "PATENT_STUDIO_ONLYOFFICE_JWT_SECRET": "word-test-secret",
        "PATENT_STUDIO_ONLYOFFICE_URL": "http://localhost:9980",
        "PATENT_STUDIO_ONLYOFFICE_INTERNAL_URL": "http://onlyoffice:80",
        "PATENT_STUDIO_PUBLIC_ORIGIN": "",
        "PATENT_STUDIO_ONLYOFFICE_PUBLIC_URL": "http://studio:8000",
        "PATENT_STUDIO_AI_PROVIDER": "mock",
    }
    previous = {k: os.environ.get(k) for k in vars_}
    os.environ.update(vars_)
    try:
        for name in ("app.config", "app.auth.db", "app.auth.users", "app.auth.acl", "app.auth.router", "app.main"):
            if name in sys.modules:
                importlib.reload(sys.modules[name])
            else:
                importlib.import_module(name)
        from app.main import app

        def register(email: str):
            c = TestClient(app)
            r = c.post("/api/auth/register", json={"email": email, "password": "Phase2c-pw!"})
            assert r.status_code == 201, r.text
            r = c.post("/api/auth/cookie/login", data={"username": email, "password": "Phase2c-pw!"})
            assert r.status_code == 204, r.text
            return c

        register("bootstrap@p2c.example.com")
        owner = register("owner@p2c.example.com")
        editor = register("editor@p2c.example.com")
        viewer = register("viewer@p2c.example.com")
        r = owner.post("/api/projects/latex-demo", json={"template": "blank"})
        assert r.status_code == 200, r.text
        lpid = r.json()["id"]
        assert owner.put(f"/api/projects/{lpid}/members", json={"email": "editor@p2c.example.com", "role": "editor"}).status_code in (200, 201)
        assert owner.put(f"/api/projects/{lpid}/members", json={"email": "viewer@p2c.example.com", "role": "viewer"}).status_code in (200, 201)

        rw = owner.post("/api/projects/word/create", json={"title": "Phase2C Word", "template": "blank"})
        assert rw.status_code == 200, rw.text
        wpid = rw.json()["id"]

        return {
            "app": app,
            "root": projects,
            "owner": owner,
            "editor": editor,
            "viewer": viewer,
            "lpid": lpid,
            "wpid": wpid,
        }
    finally:
        for k, v in previous.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _put_tex(env, rel: str, content: str):
    r = env["owner"].put(f"/api/projects/{env['lpid']}/latex/files/{rel}", json={"content": content})
    assert r.status_code == 200, r.text


def _status_map(report: dict) -> dict[str, str]:
    return {it["rule_id"]: it["status"] for it in report["items"]}


def _item(report: dict, rid: str) -> dict:
    return next(it for it in report["items"] if it["rule_id"] == rid)


def _docx_bytes(paragraphs: list[str]) -> bytes:
    d = Document()
    for p in paragraphs:
        d.add_paragraph(p)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def test_latex_submission_readiness_desk_reject_rules(env):
    owner, lpid = env["owner"], env["lpid"]
    cur_year = datetime.now(tz=UTC).year

    # 1. 脏稿：缺 COI/基金/数据可用性/作者贡献 + 临床无伦理审批 + 孤立图 + 悬空表 + 摘要含 \cite + 关键词过少
    dirty_tex = r"""\documentclass{article}
\begin{document}
\begin{abstract}
This short abstract cites \cite{old1} directly with clinical trial patients.
\end{abstract}
\keywords{NLP, AI}
\section{Method}
See Table~\ref{tab:ghost}.
\begin{figure}\caption{Orphan}\label{fig:orphan}\end{figure}
\bibliography{refs}
\end{document}
"""
    old_bib = "\n".join(
        f"@article{{old{i}, author={{Smith, John}}, title={{Old Paper {i}}}, year={{2010}}}}"
        for i in range(1, 6)
    )
    _put_tex(env, "main.tex", dirty_tex)
    env["owner"].post(f"/api/projects/{lpid}/latex/files/refs.bib", json={"content": old_bib})

    r = owner.post(f"/api/projects/{lpid}/latex/preflight", json={"ruleset": "submission-readiness"})
    assert r.status_code == 200, r.text
    rep = r.json()["report"]
    st = _status_map(rep)

    assert st["sub-ethics-statements"] == "warn"
    ethics_ev = _item(rep, "sub-ethics-statements")["evidence"]
    assert "利益冲突" in ethics_ev and "基金" in ethics_ev and "数据/代码可用性" in ethics_ev and "作者贡献" in ethics_ev
    assert "伦理审批" in ethics_ev
    assert _item(rep, "sub-ethics-statements")["fix_hint"]["action"] == "writing"

    assert st["sub-figure-table-crossref"] == "warn"
    cross_ev = _item(rep, "sub-figure-table-crossref")["evidence"]
    assert "fig:orphan" in cross_ev and "tab:ghost" in cross_ev
    assert _item(rep, "sub-figure-table-crossref")["fix_hint"]["file"] == "main.tex"

    assert st["sub-abstract-keywords"] == "warn"
    abs_ev = _item(rep, "sub-abstract-keywords")["evidence"]
    assert "引用" in abs_ev and "关键词" in abs_ev

    assert st["sub-reference-health"] == "warn"
    ref_ev = _item(rep, "sub-reference-health")["evidence"]
    assert "近 5 年文献占比偏低" in ref_ev and "单一第一作者" in ref_ev

    # 2. settings.preflight.disabled 禁用单条规则
    assert owner.put(
        f"/api/projects/{lpid}/settings",
        json={"preflight": {"disabled": ["sub-ethics-statements"]}},
    ).status_code == 200
    rep_dis = owner.post(f"/api/projects/{lpid}/latex/preflight", json={"ruleset": "submission-readiness"}).json()["report"]
    assert "sub-ethics-statements" not in _status_map(rep_dis)
    assert owner.put(f"/api/projects/{lpid}/settings", json={"preflight": {"disabled": []}}).status_code == 200

    # 3. 合规稿全项 pass
    clean_abs = " ".join(["method"] * 95)
    clean_tex = (
        r"""\documentclass{article}
\begin{document}
\begin{abstract}
"""
        + clean_abs
        + r"""
\end{abstract}
\keywords{NLP; Transformers; Compliance; Evaluation}
\section{Method}
As shown in Figure~\ref{fig:ok} and Table~\ref{tab:ok}, we evaluate prior works~\cite{r1,r2,r3,r4,r5}.
\begin{figure}\caption{OK}\label{fig:ok}\end{figure}
\begin{table}\caption{OK}\label{tab:ok}\end{table}
\section*{Acknowledgments and Funding}
Funded by Grant No. 2026-001.
\section*{Conflict of Interest}
No conflict of interest.
\section*{Data and Code Availability}
Code available at https://github.com/example/repo.
\section*{Author Contributions}
All authors contributed equally.
\bibliography{refs}
\end{document}
"""
    )
    clean_bib = "\n".join(
        f"@article{{r{i}, author={{Author{i}, A}}, title={{Recent {i}}}, year={{{cur_year - (i % 3)}}}}}"
        for i in range(1, 6)
    )
    _put_tex(env, "main.tex", clean_tex)
    _put_tex(env, "refs.bib", clean_bib)
    rep_ok = owner.post(f"/api/projects/{lpid}/latex/preflight", json={"ruleset": "submission-readiness"}).json()["report"]
    st_ok = _status_map(rep_ok)
    assert st_ok["sub-ethics-statements"] == "pass"
    assert st_ok["sub-figure-table-crossref"] == "pass"
    assert st_ok["sub-abstract-keywords"] == "pass"
    assert st_ok["sub-reference-health"] == "pass"


def test_word_submission_readiness_rules(env):
    owner, wpid = env["owner"], env["wpid"]
    doc_file = env["root"] / wpid / "document.docx"

    # 缺声明 + 孤立图 + 摘要含裸引用 + 关键词不足
    doc_file.write_bytes(_docx_bytes([
        "摘要：这是一个包含裸引用[1]的中文摘要。",
        "关键词：机器学习；nlp",
        "图 1 孤立实验图",
        "正文未提及图1。",
    ]))
    # Note: above contains 图1 so test explicit orphan 图 2
    doc_file.write_bytes(_docx_bytes([
        "摘要：这是一个包含裸引用[1]的中文摘要。",
        "关键词：机器学习；nlp",
        "图 2 孤立实验图",
        "正文只有普通段落。",
    ]))
    rep = owner.post(f"/api/projects/{wpid}/word/preflight", json={"ruleset": "submission-readiness"}).json()["report"]
    st = _status_map(rep)
    assert st["word-ethics-statements"] == "warn"
    assert st["word-figure-table-crossref"] == "warn"
    assert st["word-abstract-keywords"] == "warn"
    assert _item(rep, "word-ethics-statements")["fix_hint"]["file"] == "document.docx"


def test_disclosure_templates_and_ai_card_json(env):
    owner, lpid = env["owner"], env["lpid"]
    pdir = str(env["root"] / lpid)
    # 清理旧台账确保空台账起始
    pp_file = pp.path(pdir, lpid)
    if os.path.exists(pp_file):
        os.remove(pp_file)

    templates = ("generic", "ieee", "acm", "elsevier", "springer", "neurips", "cn_thesis")
    # 1. 空台账：7 种模板 + ai_card_json 均不得编造任何模型或已采纳记录
    for tpl in templates:
        r = owner.get(f"/api/projects/{lpid}/paper-proposals/disclosure?template={tpl}&lang=en&format=markdown")
        assert r.status_code == 200, (tpl, r.text)
        data = r.json()
        assert data["summary"]["used_ai"] is False
        assert data["summary"]["models"] == []
        assert data["summary"]["applied_count"] == 0
        assert "gpt-" not in data["content"].lower()

    r_empty_card = owner.get(f"/api/projects/{lpid}/paper-proposals/disclosure?format=ai_card_json&template=ieee")
    assert r_empty_card.status_code == 200
    card_empty = json.loads(r_empty_card.json()["content"])
    assert card_empty["schema"] == "paper-studio/ai-usage-card@1"
    assert card_empty["used_ai"] is False
    assert card_empty["models"] == []
    assert card_empty["proposals"]["accepted"] == 0
    assert card_empty["actions"] == {}

    # 2. 写入真实提案：1 条 applied(model-alpha, polish)、1 条 rejected(model-beta-unused, writing)
    anc = pp.Anchor(file="main.tex", base_sha="a" * 64, original_text="old text")
    p_acc = pp.Proposal(
        proposal_id=pp.new_id(),
        project_id=lpid,
        mode="latex",
        action="polish",
        anchor=anc,
        suggested_text="new text",
        model="model-alpha-real",
        created_by="owner@p2c.example.com",
        status="applied",
        applied_by="owner@p2c.example.com",
        applied_text="new text edited",
        protection_flags=["numbers"],
    )
    p_rej = pp.Proposal(
        proposal_id=pp.new_id(),
        project_id=lpid,
        mode="latex",
        action="writing",
        anchor=anc,
        suggested_text="draft text",
        model="model-beta-rejected",
        created_by="owner@p2c.example.com",
        status="rejected",
    )
    pp.append(pdir, lpid, p_acc, by="owner@p2c.example.com")
    pp.append(pdir, lpid, p_rej, by="owner@p2c.example.com")

    for tpl in templates:
        r = owner.get(f"/api/projects/{lpid}/paper-proposals/disclosure?template={tpl}&lang=zh&format=latex")
        assert r.status_code == 200, (tpl, r.text)
        txt = r.json()["content"]
        assert "model-alpha-real" in txt
        assert "model-beta-rejected" not in txt
        assert "owner@p2c.example.com" not in txt

    rc = owner.get(f"/api/projects/{lpid}/paper-proposals/disclosure?format=ai_card_json&template=neurips")
    assert rc.status_code == 200
    card = json.loads(rc.json()["content"])
    assert card["schema"] == "paper-studio/ai-usage-card@1"
    assert card["used_ai"] is True
    assert card["models"] == ["model-alpha-real"]
    assert "model-beta-rejected" not in card["models"]
    assert card["actions"]["polish"] == {"accepted": 1, "total": 1}
    assert card["actions"]["writing"] == {"accepted": 0, "total": 1}
    assert card["protection_audit"]["zero_silent_overwrite"] is True
    assert card["protection_audit"]["protected_accepted_count"] == 1
    assert "owner@p2c.example.com" not in rc.json()["content"]

    assert owner.get(f"/api/projects/{lpid}/paper-proposals/disclosure?template=unknown_pub").status_code == 422


def test_simulate_review_permissions_truncation_and_json_parse(env, monkeypatch):
    from app.domain import user_ai

    lpid = env["lpid"]
    captured: dict = {}

    class FakeAi:
        async def chat(self, messages, *_args, **_kwargs):
            captured["messages"] = messages
            payload = {
                "summary": "Overall a promising draft with minor gaps.",
                "strengths": ["Clear formulation"],
                "weaknesses": [
                    {
                        "severity": "major",
                        "section": "Experiments",
                        "comment": "Missing recent baseline comparisons.",
                        "actionable_fix": "Add comparisons against 2025 SOTA methods.",
                    },
                    {
                        "severity": "minor",
                        "section": "Writing",
                        "comment": "Figure 1 caption is too brief.",
                        "actionable_fix": "Expand caption with key takeaway.",
                    },
                ],
                "questions": ["How sensitive is the method to hyperparameter lambda?"],
                "overall_readiness": "minor_revision",
            }
            return ChatResult(
                text=json.dumps(payload, ensure_ascii=False),
                model="sim-mock-model",
                usage={},
                ms=1,
                fallback=False,
            )

    monkeypatch.setattr(user_ai, "resolve_ai_client", lambda _user=None: (FakeAi(), object()))

    # 1. viewer 权限 403
    rv = env["viewer"].post(
        f"/api/projects/{lpid}/rebuttal/simulate-review",
        json={"venue": "NeurIPS 2026", "focus": ["实验评估"]},
    )
    assert rv.status_code == 403

    # 2. 写入超长源码验证截断边界
    long_tex = "\\documentclass{article}\n\\begin{document}\n" + ("A" * 20000) + "\n\\end{document}\n"
    _put_tex(env, "main.tex", long_tex)

    re_ = env["editor"].post(
        f"/api/projects/{lpid}/rebuttal/simulate-review",
        json={"venue": "NeurIPS 2026", "focus": ["实验评估", "创新性"], "max_chars": 99999},
    )
    assert re_.status_code == 200, re_.text
    body = re_.json()
    assert body["simulated"] is True
    assert body["overall_readiness"] == "minor_revision"
    assert len(body["weaknesses"]) == 2
    assert body["weaknesses"][0]["severity"] == "major"
    assert body["meta"]["truncated"] is True
    assert body["meta"]["excerpt_chars"] == 16000
    assert body["meta"]["max_chars"] == 16000
    assert "NeurIPS 2026" in captured["messages"][0]["content"]
