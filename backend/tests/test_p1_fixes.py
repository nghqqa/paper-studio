# -*- coding: utf-8 -*-
"""Regression tests for P1 engineering fixes & capability closures."""

from __future__ import annotations

import json
import os
import sqlite3
import time
import zipfile
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import config
from app.domain import (
    ai_quota,
    cases,
    data_health,
    history,
    latex_history,
    mail,
    notifications,
    org,
    public_share,
    user_ai,
)
from app.domain.docx_post.ooxml import _safe_xml_parser
from app.routes import public as public_routes
from app.routes import rebuttal as rebuttal_routes


def _make_latex_project(tmp_path, pid="tex1"):
    pdir = tmp_path / pid
    pdir.mkdir(parents=True)
    (pdir / "studio.json").write_text(
        json.dumps({"id": pid, "title": "Test LaTeX", "source_format": "latex", "document_type": "paper"}),
        encoding="utf-8",
    )
    (pdir / "main.tex").write_text("\\documentclass{article}\\begin{document}Hi\\end{document}\n", encoding="utf-8")
    return pdir


def test_rebuttal_disposition_sanitizes_quotes_and_controls():
    out = rebuttal_routes._disposition('rebuttal"\r\n\\evil.docx')
    assert "\r" not in out and "\n" not in out
    assert '\\"' not in out
    assert 'filename="' in out
    assert "filename*=UTF-8''" in out


def test_public_client_ip_respects_trusted_proxies(monkeypatch):
    req = SimpleNamespace(
        client=SimpleNamespace(host="10.0.0.5"),
        headers={"x-forwarded-for": "203.0.113.9, 10.0.0.5", "user-agent": "pytest"},
    )
    monkeypatch.setattr(config, "TRUSTED_PROXIES", frozenset())
    assert public_routes._client(req)[0] == "10.0.0.5"

    monkeypatch.setattr(config, "TRUSTED_PROXIES", frozenset({"10.0.0.5"}))
    assert public_routes._client(req)[0] == "203.0.113.9"


def test_public_access_log_rotates(tmp_path, monkeypatch):
    monkeypatch.setattr(public_share, "ACCESS_LOG_MAX_BYTES", 80)
    pdir = tmp_path / "proj"
    pdir.mkdir()
    public_share.record_access(str(pdir), "tok1", "/api/public/tok1/meta", "127.0.0.1", "ua")
    log_path = public_share.access_log_path(str(pdir))
    assert os.path.isfile(log_path)
    # Second write exceeds threshold -> rotates to .1
    public_share.record_access(str(pdir), "tok1", "/api/public/tok1/meta", "127.0.0.1", "ua")
    assert os.path.isfile(log_path + ".1")


def test_history_commit_case_skips_latex_project(tmp_path):
    pdir = _make_latex_project(tmp_path)
    (pdir / "case.json").write_text('{"status":"draft"}', encoding="utf-8")
    assert history.commit_case(str(pdir), "case: update") is None
    assert not (pdir / ".studio" / "history").exists()


def test_cases_sqlite_connect_uses_wal(tmp_path):
    db_file = tmp_path / "cases.db"
    con = cases._connect(str(db_file))
    try:
        mode = con.execute("PRAGMA journal_mode").fetchone()[0].lower()
        assert mode == "wal"
        timeout = con.execute("PRAGMA busy_timeout").fetchone()[0]
        assert timeout >= 5000
    finally:
        con.close()


def test_safe_xml_parser_disables_entities_and_network():
    parser = _safe_xml_parser()
    assert parser is not None
    # Verify DTD/external entity is not expanded
    xml = b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "http://example.com/secret">]><root>&xxe;</root>'
    import lxml.etree as ET

    root = ET.fromstring(xml, parser=parser)
    assert root.text in (None, "")


def test_backup_zip_file_streams_and_cleans(tmp_path, monkeypatch):
    root = tmp_path / "projects"
    root.mkdir()
    db_file = tmp_path / "studio.db"
    conn = sqlite3.connect(str(db_file))
    conn.execute("CREATE TABLE t (x INT)")
    conn.execute("INSERT INTO t VALUES (42)")
    conn.commit()
    conn.close()

    monkeypatch.setattr(config, "PROJECTS_DIR", str(root))
    monkeypatch.setattr(config, "DB_PATH", str(db_file))
    store = SimpleNamespace(root=str(root), list_ids=lambda: [], get=lambda pid: None)
    zip_path = data_health.build_platform_backup_zip_file(store, include_projects=False)
    try:
        assert os.path.isfile(zip_path)
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = set(zf.namelist())
            assert "studio.db" in names
            assert "backup-manifest.json" in names
    finally:
        os.remove(zip_path)


def test_ai_quota_enforces_org_and_project_daily_budgets(tmp_path, monkeypatch):
    projects = tmp_path / "projects"
    pdir = projects / "p1"
    (pdir / ".studio").mkdir(parents=True)
    (pdir / "studio.json").write_text(
        json.dumps({"id": "p1", "title": "Paper 1", "ai_daily_tokens": 100}),
        encoding="utf-8",
    )
    usage_line = json.dumps({"ts": time.time(), "ok": True, "source": "org", "total_tokens": 120}) + "\n"
    (pdir / ".studio" / "ai-usage.jsonl").write_text(usage_line, encoding="utf-8")

    monkeypatch.setattr(config, "PROJECTS_DIR", str(projects))
    monkeypatch.setattr(
        ai_quota,
        "load_org",
        lambda: org.Org(ai_daily_tokens=500, ai_user_daily_tokens=0),
    )

    with pytest.raises(HTTPException) as exc:
        ai_quota.reserve("u1", project_dir=str(pdir))
    assert exc.value.status_code == 429
    assert exc.value.detail["kind"] == "budget"
    assert exc.value.detail["detail"]["scope"] == "project"

    # Org cap hit even without project_dir
    monkeypatch.setattr(
        ai_quota,
        "load_org",
        lambda: org.Org(ai_daily_tokens=100, ai_user_daily_tokens=0),
    )
    with pytest.raises(HTTPException) as exc2:
        ai_quota.reserve("u1")
    assert exc2.value.status_code == 429
    assert exc2.value.detail["detail"]["scope"] == "org"


def test_user_ai_resolve_provider_falls_back_to_env_key(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROJECTS_DIR", str(tmp_path))
    monkeypatch.setattr(config, "AI_KEY", "sk-env-fallback-123")
    monkeypatch.setattr(user_ai, "load_org", lambda: org.Org(ai_provider=None))
    prov, source = user_ai.resolve_provider("u1")
    assert source == "org"
    assert prov is not None and prov.api_key == "sk-env-fallback-123"


def test_plugin_static_blocks_tests_directory():
    from app.main import app

    client = TestClient(app)
    r = client.get("/api/office-plugin/tests/native.test.cjs")
    assert r.status_code == 404


def test_ai_status_requires_login_when_auth_on(monkeypatch):
    import importlib

    from app import auth, main

    monkeypatch.setenv("PAPER_STUDIO_AUTH", "on")
    monkeypatch.setenv("PAPER_STUDIO_SECRET", "test-secret-not-for-production-32bytes+")
    try:
        importlib.reload(config)
        importlib.reload(auth)
        importlib.reload(main)
        client = TestClient(main.app)
        r = client.get("/api/ai/status?probe=true")
        assert r.status_code == 401
    finally:
        monkeypatch.delenv("PAPER_STUDIO_AUTH", raising=False)
        monkeypatch.delenv("PAPER_STUDIO_SECRET", raising=False)
        importlib.reload(config)
        importlib.reload(auth)
        importlib.reload(main)


def test_notifications_dispatch_mail_noop_when_unconfigured(monkeypatch):
    sent: list[tuple[str, str, str]] = []
    monkeypatch.setattr(mail, "configured", lambda: False)

    async def fake_send(to, subject, body):
        sent.append((to, subject, body))
        return True

    monkeypatch.setattr(mail, "send", fake_send)
    notifications._dispatch_mail([], "title", "body")
    assert sent == []


def test_latex_history_restore_skips_protected_files(tmp_path):
    if latex_history._git_bin() is None:
        pytest.skip("git unavailable")
    pdir = _make_latex_project(tmp_path)
    sha = latex_history.commit(str(pdir), "init", force=True)
    assert sha is not None
    # Create a second commit so restoring sha produces a real diff
    (pdir / "main.tex").write_text("changed\n", encoding="utf-8")
    sha2 = latex_history.commit(str(pdir), "second", force=True)
    assert sha2 is not None and sha2 != sha
    # Tamper with studio.json outside git history
    (pdir / "studio.json").write_text(json.dumps({"id": "tex1", "title": "Updated", "source_format": "latex"}), encoding="utf-8")
    res = latex_history.restore(str(pdir), sha)
    assert res["changed"] is True
    assert json.loads((pdir / "studio.json").read_text(encoding="utf-8"))["title"] == "Updated"
    assert "Hi" in (pdir / "main.tex").read_text(encoding="utf-8")
