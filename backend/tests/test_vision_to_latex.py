# -*- coding: utf-8 -*-
"""Phase 2A: 多模态截图识别转 LaTeX（POST /api/projects/{pid}/latex/vision-to-latex）。"""

from __future__ import annotations

import asyncio
import base64
import importlib
import json
import os
import sys

import pytest
from fastapi.testclient import TestClient

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

_ONE_PX_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


@pytest.fixture()
def env(tmp_path):
    base = tmp_path / "vision_latex"
    projects = base / "projects"
    projects.mkdir(parents=True)
    vars_env = {
        "PATENT_PROJECTS_DIR": str(projects),
        "PATENT_STUDIO_AUTH": "on",
        "PATENT_STUDIO_LEGACY_DATABASE_URL": f"sqlite:///{base}/studio.db",
        "PATENT_STUDIO_SECRET": "vision-latex-secret-key-0123456789abcdef",
        "PAPER_STUDIO_PRODUCT": "paper",
        "PATENT_STUDIO_AI_KEY": "",
        "PAPER_STUDIO_AI_KEY": "",
    }
    saved_env = {k: os.environ.get(k) for k in vars_env}
    saved_modules = {k: v for k, v in sys.modules.items() if k == "app" or k.startswith("app.")}
    os.environ.update(vars_env)
    os.environ.pop("PATENT_STUDIO_AI_KEY", None)
    os.environ.pop("PAPER_STUDIO_AI_KEY", None)
    try:
        for name in list(sys.modules):
            if name == "app" or name.startswith("app."):
                del sys.modules[name]
        import app.main as main_mod

        importlib.reload(main_mod)
        app = main_mod.app

        def reg(name: str) -> TestClient:
            c = TestClient(app)
            email = f"{name}@vision.example.com"
            r = c.post(
                "/api/auth/register",
                json={"email": email, "password": "Vision-test-pw!", "display_name": name},
            )
            assert r.status_code in (200, 201), r.text
            r2 = c.post(
                "/api/auth/cookie/login",
                data={"username": email, "password": "Vision-test-pw!"},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            assert r2.status_code == 204, r2.text
            return c

        admin = reg("admin")
        owner = reg("owner")
        viewer = reg("viewer")

        # 创建 LaTeX 项目并授权 viewer
        rp = owner.post("/api/projects/latex-demo", json={"template": "blank", "title": "Vision Paper"})
        assert rp.status_code in (200, 201), rp.text
        pid = rp.json()["id"]
        rm = owner.put(
            f"/api/projects/{pid}/members",
            json={"email": "viewer@vision.example.com", "role": "viewer"},
        )
        assert rm.status_code in (200, 201), rm.text

        yield {
            "app": app,
            "admin": admin,
            "owner": owner,
            "viewer": viewer,
            "pid": pid,
            "projects": projects,
        }
    finally:
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        for k in [k for k in sys.modules if k == "app" or k.startswith("app.")]:
            del sys.modules[k]
        sys.modules.update(saved_modules)


def test_vision_to_latex_unconfigured_ai_and_permissions(env):
    pid = env["pid"]
    owner = env["owner"]
    viewer = env["viewer"]

    # viewer 角色被 ROUTE_ROLE("editor") 拦截 → 403
    rv = viewer.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("eq.png", _ONE_PX_PNG, "image/png")},
        data={"kind": "formula"},
    )
    assert rv.status_code == 403, rv.text

    # 未配置任何 AI Key → 400 ai_not_configured
    ro = owner.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("eq.png", _ONE_PX_PNG, "image/png")},
        data={"kind": "formula"},
    )
    assert ro.status_code == 400, ro.text
    assert ro.json()["detail"]["kind"] == "ai_not_configured"


def test_vision_to_latex_validation_and_size_limit(env):
    pid = env["pid"]
    owner = env["owner"]

    # 非图片类型 / 伪造魔数 / 空文件 / 超长提示 → 422
    assert (
        owner.post(
            f"/api/projects/{pid}/latex/vision-to-latex",
            files={"file": ("doc.txt", b"hello", "text/plain")},
        ).status_code
        == 422
    )
    assert (
        owner.post(
            f"/api/projects/{pid}/latex/vision-to-latex",
            files={"file": ("vec.svg", b"<svg/>", "image/svg+xml")},
        ).status_code
        == 422
    )
    assert (
        owner.post(
            f"/api/projects/{pid}/latex/vision-to-latex",
            files={"file": ("fake.png", b"not-a-real-png", "image/png")},
        ).status_code
        == 422
    )
    assert (
        owner.post(
            f"/api/projects/{pid}/latex/vision-to-latex",
            files={"file": ("empty.png", b"", "image/png")},
        ).status_code
        == 422
    )
    assert (
        owner.post(
            f"/api/projects/{pid}/latex/vision-to-latex",
            files={"file": ("eq.png", _ONE_PX_PNG, "image/png")},
            data={"hint": "a" * 201},
        ).status_code
        == 422
    )

    # 超过 10 MB 流式拦截 → 413
    oversized = _ONE_PX_PNG + b"\x00" * (10 * 1024 * 1024 + 10)
    r_big = owner.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("huge.png", oversized, "image/png")},
    )
    assert r_big.status_code == 413, r_big.text


def test_vision_to_latex_formula_table_quota_and_unsupported_model(env, monkeypatch):
    import app.domain.user_ai as ua
    from app.ai.client import AiError, Usage, read_usage

    pid = env["pid"]
    admin = env["admin"]
    owner = env["owner"]
    project = env["app"].state.store.get(pid)
    me_id = owner.get("/api/users/me").json()["id"]

    # 配置机构 Vision 模型（验证配额记账与用量台账）
    assert (
        admin.put(
            "/api/admin/settings",
            json={
                "ai_provider": {
                    "base_url": "https://api.fake.example/v1",
                    "api_key": "sk-vision-org-secret",
                    "model_interactive": "gpt-4o-mini",
                    "model_heavy": "gpt-4o",
                    "model_fallback": "gpt-4o-mini",
                }
            },
        ).status_code
        == 200
    )

    captured: list = []
    mode_box = {"reply": "formula"}

    class FakeProvider:
        name = "fake"

        def __init__(self, key, base_url=None):
            self.key = key

        async def complete(self, model, messages, **kw):
            captured.append((model, messages, kw))
            if mode_box["reply"] == "unsupported":
                raise AiError("upstream", "AI 中转站返回 400：model does not support image_url", 502, retryable=False, upstream_status=400)
            if mode_box["reply"] == "table":
                payload = {
                    "kind": "table",
                    "latex": "\\begin{table}[htbp]\n\\begin{tabular}{lr}\n\\toprule\nModel & Acc (\\%) \\\\\n\\midrule\n\\multirow{2}{*}{Ours} & 91.4 \\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}",
                    "packages": ["booktabs"],
                    "notes": "请核对表头百分比",
                }
                return json.dumps(payload), Usage(prompt_tokens=120, completion_tokens=80, total_tokens=200)
            payload = {
                "kind": "formula",
                "latex": "\\begin{equation}\n\\mathcal{L} = \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2\n\\end{equation}",
                "packages": ["amsmath"],
                "notes": "请核对求和上限 N",
            }
            return json.dumps(payload), Usage(prompt_tokens=90, completion_tokens=60, total_tokens=150)

    monkeypatch.setattr(ua, "OpenAICompatProvider", FakeProvider)

    # 1) 公式识别成功
    rf = owner.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("eq.png", _ONE_PX_PNG, "image/png")},
        data={"kind": "formula", "hint": "保留求和符号"},
    )
    assert rf.status_code == 200, rf.text
    df = rf.json()
    assert df["kind"] == "formula"
    assert "\\mathcal{L}" in df["latex"]
    assert "amsmath" in df["packages"]
    assert df["model"] == "gpt-4o-mini"
    user_parts = captured[0][1][1]["content"]
    assert user_parts[1]["type"] == "image_url"
    assert user_parts[1]["image_url"]["url"].startswith("data:image/png;base64,")

    # 2) 三线表识别成功，自动补充 multirow 宏包
    mode_box["reply"] = "table"
    rt = owner.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("tbl.png", _ONE_PX_PNG, "image/png")},
        data={"kind": "auto"},
    )
    assert rt.status_code == 200, rt.text
    dt = rt.json()
    assert dt["kind"] == "table"
    assert "\\toprule" in dt["latex"]
    assert "booktabs" in dt["packages"] and "multirow" in dt["packages"]

    # 3) 验证项目级用量台账 & 机构配额记账
    rows = read_usage(project.dir)
    assert len(rows) == 2
    assert all(r["pid"] == pid and r["source"] == "org" and r["kind"] == "vision_latex" for r in rows)
    usage_summary = admin.get("/api/admin/ai-usage").json()
    owner_quota = next(x for x in usage_summary["by_user"] if x["uid"] == me_id)
    assert owner_quota["used"] == 350

    # 4) 上游 400 不支持多模态时返回可读中英文错误指引
    mode_box["reply"] = "unsupported"
    ru = owner.post(
        f"/api/projects/{pid}/latex/vision-to-latex",
        files={"file": ("eq2.png", _ONE_PX_PNG, "image/png")},
        data={"kind": "formula"},
    )
    assert ru.status_code == 422, ru.text
    msg = ru.json()["detail"]["message"]
    assert "Vision" in msg and "GPT-4o" in msg and "Qwen-VL" in msg
