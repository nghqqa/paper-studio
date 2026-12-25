# -*- coding: utf-8 -*-
"""论文 AI 修改提案测试（v0.4）：生成（模型打桩）/ 状态机 / 幂等 / 项目隔离 / 权限 / 保护分析 / 定位。

模型调用全部打桩（不联网）；真实模型验证记录在 docs/v04-acceptance.md。
"""
import importlib
import os
import sys

import pytest
from fastapi.testclient import TestClient

PW = "pp-pw!"


def _fresh(name):
    mod = sys.modules.get(name)
    return importlib.reload(mod) if mod is not None else importlib.import_module(name)


@pytest.fixture(scope="module")
def env(tmp_path_factory):
    base = tmp_path_factory.mktemp("pp")
    env = {
        "PATENT_STUDIO_AUTH": "on",
        "PATENT_STUDIO_SECRET": "pp-secret-tests-only-secret-padding-0123456789abcdef",
        "PATENT_PROJECTS_DIR": str(base / "projects"),
        "PATENT_STUDIO_LEGACY_DATABASE_URL": f"sqlite:///{base}/studio.db",
    }
    old = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    (base / "projects").mkdir()
    try:
        for name in ("app.config", "app.auth.db", "app.auth.users", "app.auth.acl", "app.auth.router", "app.main"):
            _fresh(name)
        from app.main import app

        def register(email):
            cc = TestClient(app)
            st = cc.post("/api/auth/register", json={"email": email, "password": PW})
            assert st.status_code in (200, 201), st.text
            st = cc.post("/api/auth/cookie/login", data={"username": email, "password": PW},
                         headers={"Content-Type": "application/x-www-form-urlencoded"})
            assert st.status_code == 204, st.status_code
            return cc

        admin = register("admin@pp.example.com")
        yield {"app": app, "admin": admin, "register": register}
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _setup(env, email="pp@pp.example.com", provider=True):
    c = env["register"](email)
    r = c.post("/api/projects/latex-demo", json={"template": "blank"})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    if provider:
        # 机构 AI 配置仅超管可写（org 级，全局共享）
        r = env["admin"].put("/api/admin/settings", json={"ai_provider": {
            "base_url": "https://api.fake.example/v1", "api_key": "sk-test",
            "model_interactive": "m1", "model_heavy": "m2", "model_fallback": "m1"}})
        assert r.status_code == 200, r.text
    return c, pid


def _read_main(c, pid):
    r = c.get(f"/api/projects/{pid}/latex/files/main.tex")
    return r.json()


def _mock_chat(monkeypatch, text='{"text": "改后的句子。", "rationale": "更流畅。"}', model="m1", capture=None):
    # v0.4.2 起 AiClient 构造统一在 app.domain.user_ai.resolve_ai_client（用户自建 > 机构）
    import app.domain.user_ai as UA

    class FakeResult:
        def __init__(self):
            self.text = text
            self.model = model

    class FakeClient:
        def __init__(self, provider, models=None):
            pass

        async def chat(self, messages, purpose, **kw):
            if capture is not None:
                capture.append(messages)
            return FakeResult()

    monkeypatch.setattr(UA, "AiClient", FakeClient)
    monkeypatch.setattr(UA, "OpenAICompatProvider", lambda key, base_url=None: type(
        "P", (), {"key": key, "base_url": base_url or ""})())


def test_generate_requires_provider(env, monkeypatch):
    c, pid = _setup(env, "noprov@pp.example.com", provider=False)
    main = _read_main(c, pid)
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    assert r.status_code == 400 and "未配置" in r.json()["detail"]["message"]
    assert anon_check(env) is True


def anon_check(env):
    anon = TestClient(env["app"])
    assert anon.get("/api/projects/x/paper-proposals").status_code in (401, 404)
    return True


def _gen_pending(env, monkeypatch, email, original, suggested_json=None):
    """独立账号生成一条 pending 提案（供各测试复用；邮箱必须全局唯一）。"""
    c, pid = _setup(env, email)
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, suggested_json or '{"text": "改后的句子。", "rationale": "润色"}')
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": original, "action": "polish",
        "context_before": "前文语境。", "context_after": ""})
    assert r.status_code == 200, r.text
    return c, pid, r.json()["proposal"]


def test_generate_pending_with_protection_flags(env, monkeypatch):
    c, pid, prop = _gen_pending(
        env, monkeypatch, "gen@pp.example.com",
        "实验中精度达到 92.3%，如 \\cite{vaswani} 所示。该方法效果很好。",
        '{"text": "实验中精度达到 95.7%，如 \\\\cite{other} 所示。该方法效果显著。", "rationale": "润色"}')
    assert prop["status"] == "pending"
    assert set(prop["protection_flags"]) >= {"numbers", "citations"}
    assert prop["model"] == "m1" and prop["rationale"]


def test_generate_plain_text_output(env, monkeypatch):
    c, pid = _setup(env, "plain@pp.example.com")
    main = _read_main(c, pid)
    # 模型没给 JSON，整段当建议文本
    _mock_chat(monkeypatch, "这是直接的润色结果，没有 JSON 包装。")
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    prop = r.json()["proposal"]
    assert prop["suggested_text"].startswith("这是直接的润色结果")
    assert "在此开始撰写。" in _read_main(c, pid)["content"]  # 正文未被改动（服务端不落盘）


def test_generate_empty_model_output_is_failure(env, monkeypatch):
    c, pid = _setup(env, "empty@pp.example.com")
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, '{"text": "  ", "rationale": ""}')
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    assert r.status_code == 502
    # 失败记录持久化（刷新可查）
    props = c.get(f"/api/projects/{pid}/paper-proposals").json()["proposals"]
    assert any(p["status"] == "failed" for p in props)


def test_generate_sends_only_selection_scope(env, monkeypatch):
    c, pid = _setup(env, "scope@pp.example.com")
    main = _read_main(c, pid)
    msgs = []
    _mock_chat(monkeypatch, '{"text": "改。", "rationale": ""}', capture=msgs)
    c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "context_before": "AB" * 10, "context_after": "",
        "action": "polish"})
    joined = "".join(m["content"] for m in msgs[-1] if m["role"] != "system")
    full_doc = _read_main(c, pid)["content"]
    # 不外发整篇文档
    assert "\\end{document}" not in joined
    assert "在此开始撰写。" in joined  # 选区在内
    assert len(joined) < len(full_doc) + 200


def test_status_transitions_idempotent_and_invalid(env, monkeypatch):
    c, pid, prop = _gen_pending(env, monkeypatch, "trans@pp.example.com", "在此开始撰写。")
    ppid = prop["proposal_id"]
    # pending → applied（幂等重放）
    r1 = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status", json={"status": "applied"})
    assert r1.status_code == 200 and r1.json()["proposal"]["status"] == "applied"
    r2 = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status", json={"status": "applied"})
    assert r2.status_code == 200 and r2.json()["proposal"]["proposal_id"] == ppid
    # applied → rejected 非法 409
    r3 = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status", json={"status": "rejected"})
    assert r3.status_code == 409
    # applied → undone → applied
    r4 = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status", json={"status": "undone"})
    assert r4.status_code == 200 and r4.json()["proposal"]["status"] == "undone"
    r5 = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status", json={"status": "applied"})
    assert r5.status_code == 200
    # pending → stale 可（另建一条）
    _mock_chat(monkeypatch)
    main = _read_main(c, pid)
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "另一句待改。", "action": "condense"})
    p2 = r.json()["proposal"]["proposal_id"]
    r = c.post(f"/api/projects/{pid}/paper-proposals/{p2}/status", json={"status": "stale"})
    assert r.status_code == 200
    # stale 是终态
    r = c.post(f"/api/projects/{pid}/paper-proposals/{p2}/status", json={"status": "applied"})
    assert r.status_code == 409
    # 非法状态名 422
    r = c.post(f"/api/projects/{pid}/paper-proposals/{p2}/status", json={"status": "bogus"})
    assert r.status_code == 422


def test_apply_records_edited_text(env, monkeypatch):
    c, pid = _setup(env, "edited@pp.example.com")
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, '{"text": "模型原建议。", "rationale": ""}')
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    ppid = r.json()["proposal"]["proposal_id"]
    # 用户编辑建议后采纳：applied_text ≠ suggested_text
    r = c.post(f"/api/projects/{pid}/paper-proposals/{ppid}/status",
               json={"status": "applied", "applied_text": "用户改过的建议。"})
    assert r.status_code == 200
    got = r.json()["proposal"]
    assert got["applied_text"] == "用户改过的建议。" and got["suggested_text"] == "模型原建议。"


def test_cross_project_isolation(env, monkeypatch):
    c, pid1 = _setup(env, "iso1@pp.example.com")
    r = c.post("/api/projects/latex-demo", json={"template": "blank"})
    pid2 = r.json()["id"]
    main = _read_main(c, pid1)
    _mock_chat(monkeypatch)
    r = c.post(f"/api/projects/{pid1}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "项目一的句子。", "action": "polish"})
    p1 = r.json()["proposal"]["proposal_id"]
    # pid2 看不到 pid1 的提案
    props2 = c.get(f"/api/projects/{pid2}/paper-proposals").json()["proposals"]
    assert all(p["proposal_id"] != p1 for p in props2)
    # pid2 上操作 pid1 的提案 → not_found
    r = c.post(f"/api/projects/{pid2}/paper-proposals/{p1}/status", json={"status": "applied"})
    assert r.status_code == 404
    # pid1 能看到并操作
    props1 = c.get(f"/api/projects/{pid1}/paper-proposals").json()["proposals"]
    assert any(p["proposal_id"] == p1 for p in props1)


def test_permissions(env, monkeypatch):
    owner, pid = _setup(env, "perm-owner@pp.example.com")
    viewer = env["register"]("perm-viewer@pp.example.com")
    reviewer = env["register"]("perm-reviewer@pp.example.com")
    anon = TestClient(env["app"])
    for email, role in (("perm-viewer@pp.example.com", "viewer"), ("perm-reviewer@pp.example.com", "reviewer")):
        r = owner.post(f"/api/projects/{pid}/invites", json={"email": email, "role": role})
        assert r.status_code in (200, 201), r.text
    main = _read_main(owner, pid)
    # 匿名 401；非成员 404
    assert anon.get(f"/api/projects/{pid}/paper-proposals").status_code == 401
    outsider = env["register"]("perm-out@pp.example.com")
    assert outsider.get(f"/api/projects/{pid}/paper-proposals").status_code in (403, 404)
    # viewer 可列表（无提案）
    assert viewer.get(f"/api/projects/{pid}/paper-proposals").status_code == 200
    # viewer/reviewer 不得发起 AI 提案生成（消耗额度，ROUTE_ROLE=editor）
    _mock_chat(monkeypatch)
    for cc in (viewer, reviewer):
        r = cc.post(f"/api/projects/{pid}/paper-proposals/generate", json={
            "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
            "original_text": "在此开始撰写。", "action": "polish"})
        assert r.status_code == 403, r.text
    # owner 可发起生成；状态流转收紧至 editor+（viewer/reviewer 均 403）
    r_owner = owner.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    assert r_owner.status_code == 200, r_owner.text
    target = r_owner.json()["proposal"]["proposal_id"]
    assert viewer.post(f"/api/projects/{pid}/paper-proposals/{target}/status", json={"status": "applied"}).status_code == 403
    assert reviewer.post(f"/api/projects/{pid}/paper-proposals/{target}/status", json={"status": "applied"}).status_code == 403
    assert owner.post(f"/api/projects/{pid}/paper-proposals/{target}/status", json={"status": "applied"}).status_code == 200


def test_validation_bounds(env, monkeypatch):
    c, pid = _setup(env, "val@pp.example.com")
    main = _read_main(c, pid)
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "structured", "file": "content.json", "base_sha": main["sha"],
        "original_text": "结构化模式拒绝", "action": "polish"})
    assert r.status_code == 422
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "x", "action": "custom"})
    assert r.status_code == 422  # custom 无指令
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "短", "action": "nope"})
    assert r.status_code == 422


def test_proposal_id_validation(env):
    c, pid = _setup(env, "pidval@pp.example.com")
    r = c.get(f"/api/projects/{pid}/paper-proposals/../../escape")
    assert r.status_code in (404, 422)
    r = c.post(f"/api/projects/{pid}/paper-proposals/not-valid-id/status", json={"status": "applied"})
    assert r.status_code == 422


def test_writing_action_insert_proposal(env, monkeypatch):
    """写作（插入型）：original_text 允许为空；落地=光标处插入（前端事务/Word Paste）。"""
    c, pid = _setup(env, "writing@pp.example.com")
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, '{"text": "近年来，深度学习方法在该领域得到广泛应用。", "rationale": "补充背景段。"}')
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "writing",
        "instruction": "写一段约两句话的研究背景，承上启下"})
    assert r.status_code == 200, r.text
    prop = r.json()["proposal"]
    assert prop["anchor"]["insert"] is True
    assert "深度学习" in prop["suggested_text"]
    # 空指令写作 422
    r2 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "writing"})
    assert r2.status_code == 422
    # 非写作动作空原文 422（校验"请先选中"）
    r3 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "polish"})
    assert r3.status_code == 422


def test_deai_action_and_read_endpoint(env, monkeypatch):
    """去AI味 action + 精读端点：deai 走提案流；read 只读返回分析不产生提案。"""

    c, pid = _setup(env, "deai@pp.example.com")
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, '{"text": "本段以更自然的口吻重述。", "rationale": "去除模板句式"}')
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "值得注意的是，本文提出了一种方法。", "action": "deai"})
    assert r.status_code == 200, r.text
    assert r.json()["proposal"]["action"] == "deai"
    # 精读：只读，不产生提案
    before = len(c.get(f"/api/projects/{pid}/paper-proposals").json()["proposals"])
    r2 = c.post(f"/api/projects/{pid}/paper-assistant/read", json={
        "mode": "latex", "file": "main.tex", "text": "这是需要精读的一段论文正文。"})
    assert r2.status_code == 200, r2.text
    assert "分析" in r2.json()["answer"] or r2.json()["answer"]
    after = c.get(f"/api/projects/{pid}/paper-proposals").json()["proposals"]
    assert len(after) == before


def test_domain_locate_and_analysis():
    from app.domain import paper_proposals as pp

    a = pp.Anchor(file="m.tex", base_sha="0" * 64, original_text="目标句", context_before="前。", context_after="后。")
    ok = pp.locate("前。目标句后。", a)
    assert ok["ok"] and ok["start"] == 2
    amb = pp.locate("前。目标句后。前。目标句后。", a)  # 两处上下文完全相同 ⇒ 歧义
    assert amb["ok"] is False and amb["reason"] == "ambiguous"
    # 多处出现但仅一处上下文匹配 ⇒ 消歧成功
    dis = pp.locate("目标句前。目标句后。目标句", a)
    assert dis["ok"] and dis["start"] == 5 and dis["reason"] == "context"
    miss = pp.locate("完全不同的文本。", a)
    assert miss["ok"] is False and miss["reason"] == "not_found"
    # 数学/引用/数值保护
    assert "math" in pp.analyze_changes("见式 $x=1$。", "见式 $x=2$。")
    assert "refs" in pp.analyze_changes("如图 \\ref{fig1}。", "如图 \\ref{fig2}。")
    assert pp.analyze_changes("纯文字润色前后。", "纯文字润色之后。") == []
    # 状态机
    assert "applied" in pp.TRANSITIONS["pending"] and "undone" in pp.TRANSITIONS["applied"]
    assert not pp.TRANSITIONS["rejected"]


def test_ai_usage_disclosure_report_and_permissions(env, monkeypatch):
    """AI 使用披露声明：空台账如实声明未用 AI；采纳/人工改写/保护项/撤销精确统计；中英×MD/LaTeX 与权限矩阵。"""
    c, pid = _setup(env, "disc-owner@pp.example.com")
    # 1. 空台账：如实声明未采纳 AI 提案
    r0 = c.get(f"/api/projects/{pid}/paper-proposals/disclosure")
    assert r0.status_code == 200, r0.text
    d0 = r0.json()
    assert d0["summary"]["used_ai"] is False
    assert d0["summary"]["applied_count"] == 0
    assert "未采纳任何 AI" in d0["content"]
    assert d0["filename"] == "ai-disclosure-zh.md"

    # 2. 生成 3 条提案：1 条采纳（人工二次编辑 + 数值保护触发）、1 条采纳后撤销、1 条拒绝
    main = _read_main(c, pid)
    _mock_chat(monkeypatch, '{"text": "精度达到 98.5% 且延迟更低。", "rationale": "提升清晰度"}')
    p1 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "精度达到 95.0% 且延迟较低。", "action": "polish"}).json()["proposal"]["proposal_id"]
    c.post(f"/api/projects/{pid}/paper-proposals/{p1}/status", json={
        "status": "applied", "applied_text": "精度达到 95.0%，推理延迟进一步下降。"})

    _mock_chat(monkeypatch, '{"text": "第二条建议文本。", "rationale": "精简"}')
    p2 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "第二条原始文本。", "action": "condense"}).json()["proposal"]["proposal_id"]
    c.post(f"/api/projects/{pid}/paper-proposals/{p2}/status", json={"status": "applied"})
    c.post(f"/api/projects/{pid}/paper-proposals/{p2}/status", json={"status": "undone"})

    p3 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "第三条原始文本。", "action": "deai"}).json()["proposal"]["proposal_id"]
    c.post(f"/api/projects/{pid}/paper-proposals/{p3}/status", json={"status": "rejected"})

    # 设置投稿目标 venue 并校验披露声明能正确带出（读 project.settings["submission"]["venue"]）
    assert c.put(f"/api/projects/{pid}/settings", json={"submission": {"venue": "ACL 2026"}}).status_code == 200

    # 3. 中文 Markdown 汇总核验
    rzh = c.get(f"/api/projects/{pid}/paper-proposals/disclosure?lang=zh&format=markdown")
    assert rzh.status_code == 200
    assert "ACL 2026" in rzh.json()["content"]
    s = rzh.json()["summary"]
    assert s["used_ai"] is True
    assert s["total_proposals"] == 3
    assert s["applied_count"] == 1
    assert s["human_edited_count"] == 1
    assert s["undone_count"] == 1
    assert s["rejected_count"] == 1
    assert s["protected_applied_count"] == 1
    assert s["by_action"] == {"polish": 1}
    assert "disc-owner@pp.example.com" not in rzh.json()["content"]  # 不泄露个人邮箱 PII

    # 4. 英文 Markdown 与 LaTeX 渲染与转义
    ren_md = c.get(f"/api/projects/{pid}/paper-proposals/disclosure?lang=en&format=markdown")
    assert ren_md.status_code == 200
    assert "ACL 2026" in ren_md.json()["content"]

    ren = c.get(f"/api/projects/{pid}/paper-proposals/disclosure?lang=en&format=latex")
    assert ren.status_code == 200
    assert ren.json()["filename"] == "ai-disclosure-en.tex"
    assert "\\section*{AI Usage Disclosure}" in ren.json()["content"]
    assert "language polishing (1)" in ren.json()["content"]

    # 5. 非法参数 422
    assert c.get(f"/api/projects/{pid}/paper-proposals/disclosure?lang=fr").status_code == 422
    assert c.get(f"/api/projects/{pid}/paper-proposals/disclosure?format=docx").status_code == 422

    # 6. 权限矩阵：匿名 401 / 外人 404 / viewer 200
    anon = TestClient(env["app"])
    assert anon.get(f"/api/projects/{pid}/paper-proposals/disclosure").status_code == 401
    outsider = env["register"]("disc-out@pp.example.com")
    assert outsider.get(f"/api/projects/{pid}/paper-proposals/disclosure").status_code in (403, 404)
    viewer = env["register"]("disc-view@pp.example.com")
    r_inv = c.post(f"/api/projects/{pid}/invites", json={"email": "disc-view@pp.example.com", "role": "viewer"})
    assert r_inv.status_code in (200, 201), r_inv.text
    assert viewer.get(f"/api/projects/{pid}/paper-proposals/disclosure").status_code == 200


def _sse_events(text: str) -> list[tuple[str, dict]]:
    """解析 text/event-stream：返回 [(event, data_json), ...]。"""
    import json as _json

    out = []
    for block in text.split("\n\n"):
        if not block.strip():
            continue
        ev, data = "", ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data += line.split(":", 1)[1].strip()
        out.append((ev, _json.loads(data) if data else {}))
    return out


def test_generate_empty_text_with_rationale_is_neutral_not_failed(env, monkeypatch):
    """用户输入“你好”等非写作指令时，模型返回 {"text": "", "rationale": "..."}：
    不吞掉 rationale；台账记中性终态 empty（不算失败、不进失败历史）。
    非流式返回 422 kind=empty，流式通过 SSE error 透出 kind=empty 与 rationale。"""
    import json as _json

    c, pid = _setup(env, "empty-rat@pp.example.com")
    main = _read_main(c, pid)
    reason = "用户输入仅为问候语“你好”，未提供具体的论文写作要求，请补充后再试。"
    _mock_chat(monkeypatch, _json.dumps({"text": "", "rationale": reason}, ensure_ascii=False))
    body = {
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "writing", "instruction": "你好",
    }

    # 1. 非流式
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate", json=body)
    assert r.status_code == 422, r.text
    detail = r.json()["detail"]
    assert detail["kind"] == "empty"
    assert reason in detail["message"]
    assert "模型返回了空内容" not in detail["message"]

    # 2. 流式 SSE：error 事件带 kind=empty + rationale，且没有 done
    rs = c.post(f"/api/projects/{pid}/paper-proposals/generate/stream", json=body)
    assert rs.status_code == 200, rs.text
    evs = _sse_events(rs.text)
    assert [e[0] for e in evs if e[0] != "delta"] == ["error"]
    assert evs[-1][1] == {"message": f"未生成提案：{reason}", "kind": "empty", "rationale": reason}

    # 3. 落盘：两条都是 empty（rationale/model 保留、error 为空），没有 failed
    props = c.get(f"/api/projects/{pid}/paper-proposals").json()["proposals"]
    empties = [p for p in props if p["status"] == "empty"]
    assert len(empties) == 2
    assert all(p["rationale"] == reason and p["model"] == "m1" and p["error"] is None for p in empties)
    assert not any(p["status"] == "failed" for p in props)
    # empty 是终态：不能再采纳
    r = c.post(f"/api/projects/{pid}/paper-proposals/{empties[0]['proposal_id']}/status", json={"status": "applied"})
    assert r.status_code == 409
    # 历史列表仍可按状态筛出（前端据此中性展示）
    assert c.get(f"/api/projects/{pid}/paper-proposals?status=empty").json()["proposals"][0]["status"] == "empty"


def test_generate_stream_error_payload_carries_kind(env, monkeypatch):
    """流中途抛 HTTPException（如 per-user 配额 429 budget）：SSE error payload 带 kind，
    前端 postSse 据此走与 HTTP 响应相同的语义分支（isBudgetExceeded 等）；提案记 failed。"""
    from fastapi import HTTPException

    import app.domain.user_ai as UA
    from app.errors import error_detail

    class RaisingStream:
        def __aiter__(self):
            return self

        async def __anext__(self):
            raise HTTPException(429, error_detail("budget", "你的今日 AI 用量已达上限"))

        async def aclose(self):
            pass

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def chat(self, messages, purpose, **kw):
            return RaisingStream()

    monkeypatch.setattr(UA, "AiClient", FakeClient)
    monkeypatch.setattr(UA, "OpenAICompatProvider", lambda key, base_url=None: type(
        "P", (), {"key": key, "base_url": base_url or ""})())

    c, pid = _setup(env, "sse-kind@pp.example.com")
    main = _read_main(c, pid)
    rs = c.post(f"/api/projects/{pid}/paper-proposals/generate/stream", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish"})
    assert rs.status_code == 200, rs.text
    evs = _sse_events(rs.text)
    assert evs == [("error", {"message": "你的今日 AI 用量已达上限", "kind": "budget"})]
    props = c.get(f"/api/projects/{pid}/paper-proposals").json()["proposals"]
    assert len(props) == 1 and props[0]["status"] == "failed"


def test_ai_usage_org_channel_only_and_global_ledger(env, monkeypatch):
    """/api/admin/ai-usage 口径 = 今日 × 机构通道，today_tokens / by_model / by_user 三者一致：
    - 个人 BYOK（usage 行 source=user）不计入；
    - 无项目上下文的调用（/api/ai/polish、/api/charts/from-image）记入机构级台账
      <projects>/.studio/ai-usage.jsonl（pid=None），进 today_tokens / by_model，不进 by_project；
    - by_user（ai_quota 只记机构 Key）与之一致。"""
    import app.domain.user_ai as UA
    from app import config
    from app.ai.client import Usage, read_usage

    chart_json = '{"type": "bar", "title": "t", "categories": ["A"], "series": [{"name": "s", "values": [1.0]}]}'

    class FakeProvider:
        name = "fake"

        def __init__(self, key, base_url=None):
            self.key = key

        async def complete(self, model, messages, **kw):
            system = messages[0]["content"] if messages and messages[0]["role"] == "system" else ""
            if "科研数据提取助手" in system:
                return chart_json, Usage(prompt_tokens=70, completion_tokens=30, total_tokens=100)
            return '{"text": "润色后的句子。", "rationale": "更通顺"}', Usage(prompt_tokens=100, completion_tokens=50, total_tokens=150)

        async def stream(self, model, messages, **kw):
            yield '{"text": "流式写作正文。", "rationale": "按要求撰写"}'
            yield Usage(prompt_tokens=200, completion_tokens=120, total_tokens=320)

    monkeypatch.setattr(UA, "OpenAICompatProvider", FakeProvider)

    c, pid = _setup(env, "channel@pp.example.com")  # 机构 provider 已配置
    me_id = c.get("/api/users/me").json()["id"]
    project = env["app"].state.store.get(pid)
    main = _read_main(c, pid)
    # 模块级 env 共享 PROJECTS_DIR（前面的用例已落过用量行）：全部断言相对基线的增量
    base = env["admin"].get("/api/admin/ai-usage").json()
    base_global_rows = len(read_usage(config.PROJECTS_DIR))

    def by_model_delta(summary: dict) -> dict:
        def tok(s):
            return {m["model"]: (m["tokens"], m["calls"]) for m in s["by_model"]}

        b, a = tok(base), tok(summary)
        return {k: (a[k][0] - b.get(k, (0, 0))[0], a[k][1] - b.get(k, (0, 0))[1]) for k in a}

    def project_delta(summary: dict) -> int:
        return sum(p["today_tokens"] for p in summary["by_project"] if p["pid"] == pid)

    # 1) 项目内调用（机构 Key）：320 tokens
    r = c.post(f"/api/projects/{pid}/paper-proposals/generate/stream", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "writing", "instruction": "写一句研究背景"})
    assert r.status_code == 200 and "event: done" in r.text, r.text

    # 2) 无项目上下文的调用（机构 Key）：润色 150 + 图表识别 100 → 机构级台账
    r = c.post("/api/ai/polish", json={"text": "原始句子。", "mode": "academic"})
    assert r.status_code == 200, r.text
    r = c.post("/api/charts/from-image", files={"file": ("fig.png", b"\x89PNG\r\n\x1a\n" + b"0" * 16, "image/png")})
    assert r.status_code == 200, r.text

    global_rows = read_usage(config.PROJECTS_DIR)[base_global_rows:]
    assert len(global_rows) == 2
    assert all(r["pid"] is None and r["source"] == "org" and r["user"] == "channel@pp.example.com" for r in global_rows)
    assert sorted(r["kind"] for r in global_rows) == ["charts", "chat"]
    proj_rows = read_usage(project.dir)
    assert len(proj_rows) == 1 and proj_rows[0]["source"] == "org" and proj_rows[0]["pid"] == pid

    summary = env["admin"].get("/api/admin/ai-usage").json()
    assert summary["today_tokens"] - base["today_tokens"] == 570
    assert project_delta(summary) == 320
    assert by_model_delta(summary) == {"m1": (570, 3)}
    assert next(x for x in summary["by_user"] if x["uid"] == me_id)["used"] == 570

    # 3) 同一用户改用个人 Key（BYOK）：usage 行 source=user，不进任何机构口径
    r = c.put("/api/ai/my-provider", json={
        "base_url": "https://my.example/v1", "api_key": "sk-mine", "model_interactive": "m-mine"})
    assert r.status_code == 200, r.text
    r = c.post("/api/ai/polish", json={"text": "再来一句。", "mode": "polish"})
    assert r.status_code == 200, r.text
    rows = read_usage(config.PROJECTS_DIR)
    assert len(rows) == base_global_rows + 3 and rows[-1]["source"] == "user" and rows[-1]["model"] == "m-mine"
    summary = env["admin"].get("/api/admin/ai-usage").json()
    assert summary["today_tokens"] - base["today_tokens"] == 570  # BYOK 的 150 不计入机构预算口径
    assert by_model_delta(summary) == {"m1": (570, 3)}            # m-mine 不出现在机构口径里
    assert next(x for x in summary["by_user"] if x["uid"] == me_id)["used"] == 570


def test_today_usage_rows_uses_business_timezone(tmp_path, monkeypatch):
    """「今日」按 config.TZ 判定而不是服务器本地 tz；只收机构通道 + ok 的行。"""
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo

    from app import config
    from app.ai.client import append_usage
    from app.auth import routes_admin

    tz = ZoneInfo("Etc/GMT-14")  # 固定偏移的冷门时区：与常见服务器本地 tz 不同，能区分两种实现
    monkeypatch.setattr(config, "TZ", tz)
    now = datetime.now(tz=tz)
    just_before_midnight = datetime.combine(now.date(), datetime.min.time(), tzinfo=tz) - timedelta(seconds=1)

    def row(ts, **kw):
        return {"ts": ts, "ok": True, "total_tokens": 10, "model": "m", **kw}

    d = str(tmp_path / "u")
    append_usage(d, row(now.timestamp(), source="org"))                       # 今日 · 机构 ✓
    append_usage(d, row(just_before_midnight.timestamp(), source="org"))      # 在 tz 里已是昨天 ✗
    append_usage(d, row(now.timestamp(), source="user"))                      # 个人 BYOK ✗
    append_usage(d, row(now.timestamp(), source="org", ok=False))             # 失败尝试 ✗
    append_usage(d, row(now.timestamp()))                                     # 历史行（无 source）按机构计 ✓
    rows = routes_admin._today_usage_rows(d)
    assert [r.get("source") for r in rows] == ["org", None]


def test_paper_proposals_and_read_record_project_usage(env, monkeypatch):
    """论文提案（流式/非流式）与精读均传入 project_dir，落盘 .studio/ai-usage.jsonl 并在 /api/admin/ai-usage 正确汇总。"""
    import app.domain.user_ai as UA
    from app.ai.client import Usage, read_usage

    c, pid = _setup(env, "usage@pp.example.com")
    main = _read_main(c, pid)
    # 同时更新机构日预算，确认 /api/admin/ai-usage 返回的是 org.ai_daily_tokens
    assert env["admin"].put("/api/admin/settings", json={"ai_daily_tokens": 180_000}).status_code == 200

    class FakeProvider:
        name = "fake"

        def __init__(self, key, base_url=None):
            self.key = key
            self.base_url = base_url or ""

        async def complete(self, model, messages, **kw):
            return '{"text": "润色后的句子。", "rationale": "更通顺"}', Usage(prompt_tokens=100, completion_tokens=50, total_tokens=150)

        async def stream(self, model, messages, **kw):
            if "论文精读助手" in messages[0]["content"]:
                yield "精读结论：核心方法有效。"
                yield Usage(prompt_tokens=60, completion_tokens=40, total_tokens=100)
                return
            yield '{"text": "流式写作正文。", '
            yield '"rationale": "按要求撰写"}'
            yield Usage(prompt_tokens=200, completion_tokens=120, total_tokens=320)

    monkeypatch.setattr(UA, "OpenAICompatProvider", FakeProvider)

    # 非流式生成（150 tokens）
    r1 = c.post(f"/api/projects/{pid}/paper-proposals/generate", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "在此开始撰写。", "action": "polish",
    })
    assert r1.status_code == 200, r1.text

    # 流式生成（320 tokens）
    r2 = c.post(f"/api/projects/{pid}/paper-proposals/generate/stream", json={
        "mode": "latex", "file": "main.tex", "base_sha": main["sha"],
        "original_text": "", "action": "writing", "instruction": "写一句研究背景",
    })
    assert r2.status_code == 200 and "event: done" in r2.text

    # 流式精读（100 tokens）
    r3 = c.post(f"/api/projects/{pid}/paper-assistant/read/stream", json={
        "mode": "latex", "file": "main.tex", "text": "本文提出一种新方法。",
    })
    assert r3.status_code == 200 and "event: done" in r3.text

    project = env["app"].state.store.get(pid)
    rows = read_usage(project.dir)
    assert len(rows) == 3
    assert sum(r["total_tokens"] for r in rows) == 570
    assert all(r["user"] == "usage@pp.example.com" for r in rows)

    # 管理后台 /api/admin/ai-usage 实时汇总该项目今日用量，且不包含 0 token 的项目
    summary = env["admin"].get("/api/admin/ai-usage").json()
    assert summary["budget"] == 180_000
    assert summary["today_tokens"] >= 570
    assert all(p["today_tokens"] > 0 for p in summary["by_project"])
    hit = next((p for p in summary["by_project"] if p["pid"] == pid), None)
    assert hit is not None and hit["today_tokens"] == 570
    assert any(m["model"] == "m1" and m["tokens"] >= 570 and m["calls"] >= 3 for m in summary["by_model"])

