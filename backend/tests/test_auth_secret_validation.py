# -*- coding: utf-8 -*-
"""会话签名密钥启动校验（v1.4.9 之后：启用认证的实例不得使用示例/弱密钥）。

覆盖：空值 / 纯空白 / 少于 32 字符 / 仓库自带占位值 -> 启动即失败且错误信息不泄露密钥原文；
合格密钥 -> 可注册登录；旧变量名 PATENT_STUDIO_SECRET 兼容；两个变量同时存在时 PAPER_STUDIO_SECRET 优先；
AUTH=off 的显式单人模式照常启动；同一合格密钥重启后原会话 Cookie 仍有效。
"""

import os
import re
import shutil
import subprocess

import pytest
import test_legacy_auth as base
from fastapi.testclient import TestClient

from app import auth_settings, config

SECRET = base.SECRET  # >= 32 chars, 非占位前缀
assert len(SECRET) >= 32
OTHER_VALID = "another-valid-secret-for-restart-tests-0123456789abcdef"
LEGACY_VALID = "legacy-named-secret-but-strong-enough-0123456789abcd"
PROJECTS = base._projects


def _reload(monkeypatch, tmp_path, **env):
    """在给定环境变量下重载应用（复用 test_legacy_auth 的依赖顺序重载）。

    同一测试内的「重启」会多次调用：示例工程目录只在首次创建（_projects 使用无 exist_ok 的 mkdir）。
    """
    projects = tmp_path / "projects"
    if not projects.exists():
        PROJECTS(tmp_path)
    monkeypatch.setenv("PATENT_PROJECTS_DIR", str(projects))
    for key in ("PAPER_STUDIO_SECRET", "PATENT_STUDIO_SECRET", "PAPER_STUDIO_AUTH", "PATENT_STUDIO_AUTH"):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        if value is not None:
            monkeypatch.setenv(key, value)
    return base._reload_app()


def _restore_off(monkeypatch):
    for key in ("PAPER_STUDIO_AUTH", "PATENT_STUDIO_AUTH", "PAPER_STUDIO_SECRET", "PATENT_STUDIO_SECRET"):
        monkeypatch.delenv(key, raising=False)
    base._reload_app()


@pytest.fixture()
def cleanup(monkeypatch):
    yield
    _restore_off(monkeypatch)


# ------------------------------------------------------ 无效密钥必须在提供服务前失败 ----


@pytest.mark.parametrize(
    ("label", "secret"),
    [
        ("missing", None),
        ("empty", ""),
        ("whitespace", "   \t\n  "),
        ("short-31", "a" * 31),
        ("placeholder-change-me", "change-me-to-a-long-random-secret-at-least-32-chars"),
        ("placeholder-replace-with", "replace-with-a-long-random-secret-at-least-32-chars"),
        ("placeholder-your", "your-own-long-random-secret-at-least-32-chars!!"),
        ("placeholder-example", "example-secret-that-is-long-enough-32-chars!"),
    ],
)
def test_invalid_secret_fails_before_serving(monkeypatch, tmp_path, cleanup, label, secret):
    with pytest.raises(RuntimeError) as ei:
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=secret)
    msg = str(ei.value)
    # 错误信息指出要修改的变量与随机密钥生成方法
    assert "PAPER_STUDIO_SECRET" in msg, msg
    assert auth_settings._SECRET_GEN_BASH in msg, msg
    for line in auth_settings._SECRET_GEN_POWERSHELL.splitlines():  # 多行示例逐行出现在报错里
        assert line in msg, (line, msg)
    assert "重新登录" in msg, msg
    # 绝不包含密钥原文（占位值原文、空白、短串都不能出现）
    if secret and secret.strip():
        assert secret.strip() not in msg, msg
        assert secret not in msg, msg


def test_error_without_any_variable_mentions_both_names(monkeypatch, tmp_path, cleanup):
    """一个变量都没设置：同时提示新变量与兼容的旧变量名（老部署知道旧名仍可用）。"""
    with pytest.raises(RuntimeError) as ei:
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on")
    msg = str(ei.value)
    assert "PAPER_STUDIO_SECRET" in msg and "PATENT_STUDIO_SECRET" in msg, msg


@pytest.mark.skipif(shutil.which("powershell") is None, reason="需要 PowerShell 才能实测生成命令")
def test_powershell_generation_hint_really_generates_random_hex():
    """错误信息里的 PowerShell 示例必须原样可执行，且产出 64 位十六进制随机串。
    示例统一使用部署指南（docs/deploy.md）已有的 RandomNumberGenerator 写法，而不是 Get-Random。"""
    with pytest.raises(RuntimeError) as ei:
        config.validate_auth_secret(env={"PAPER_STUDIO_SECRET": ""})
    msg = str(ei.value)
    cmd = auth_settings._SECRET_GEN_POWERSHELL
    # 逐行出现在错误信息里（缩进 4 空格），并与部署指南中的写法一致
    for line in cmd.splitlines():
        assert f"    {line}" in msg, (line, msg)
    assert "RandomNumberGenerator" in cmd and "Get-Random" not in cmd and "Get-Random" not in msg
    guide = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "docs", "deploy.md")
    for line in ("$bytes = New-Object byte[] 32", "$rng.GetBytes($bytes)", "[BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()"):
        assert line in cmd and line in open(guide, encoding="utf-8").read(), line

    def run_once() -> str:
        r = subprocess.run(
            ["powershell", "-NoProfile", "-Command", cmd], capture_output=True, text=True, timeout=60, check=True
        )
        return r.stdout.strip()

    a, b = run_once(), run_once()
    assert re.fullmatch(r"[0-9a-f]{64}", a), a
    assert re.fullmatch(r"[0-9a-f]{64}", b), b
    assert a != b  # 每次都是新的随机值


@pytest.mark.skipif(shutil.which("openssl") is None, reason="需要 openssl 才能实测生成命令")
def test_bash_generation_hint_really_generates_random_hex():
    def run_once() -> str:
        r = subprocess.run(auth_settings._SECRET_GEN_BASH.split(), capture_output=True, text=True, timeout=60, check=True)
        return r.stdout.strip()

    a, b = run_once(), run_once()
    assert re.fullmatch(r"[0-9a-f]{64}", a) and a != b


def test_placeholder_lookup_is_case_insensitive(monkeypatch, tmp_path, cleanup):
    with pytest.raises(RuntimeError, match="占位值"):
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET="Change-Me-To-A-Long-Random-Secret-At-Least-32")


def test_error_message_names_the_variable_that_is_actually_set(monkeypatch, tmp_path, cleanup):
    """只设置了旧变量名且值不合格：错误信息指向旧变量 PATENT_STUDIO_SECRET。"""
    with pytest.raises(RuntimeError) as ei:
        _reload(monkeypatch, tmp_path, PATENT_STUDIO_AUTH="on", PATENT_STUDIO_SECRET="too-short")
    msg = str(ei.value)
    assert "请修改环境变量或 .env 中的 PATENT_STUDIO_SECRET" in msg, msg


# ------------------------------------------------------ 合格密钥 / 兼容 / off 模式 ----


def test_valid_secret_registers_and_logs_in(monkeypatch, tmp_path, cleanup):
    main = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=SECRET)
    anon = TestClient(main.app)
    base._register(anon, "owner-secret@example.com", display_name="密钥测试")
    c = base._login(main, "owner-secret@example.com")
    assert c.get("/api/users/me").json()["email"] == "owner-secret@example.com"


def test_legacy_variable_name_still_works(monkeypatch, tmp_path, cleanup):
    """沿用 PATENT_STUDIO_SECRET 兼容：旧部署不改配置即可启动。"""
    main = _reload(monkeypatch, tmp_path, PATENT_STUDIO_AUTH="on", PATENT_STUDIO_SECRET=LEGACY_VALID)
    assert main.config.AUTH_SECRET == LEGACY_VALID
    anon = TestClient(main.app)
    base._register(anon, "legacy@example.com")
    assert base._login(main, "legacy@example.com").get("/api/users/me").status_code == 200


def test_legacy_variable_with_invalid_value_is_rejected_too(monkeypatch, tmp_path, cleanup):
    """兼容旧变量名不等于放宽门槛：旧变量里的占位值同样被拒绝。"""
    with pytest.raises(RuntimeError, match="PATENT_STUDIO_SECRET"):
        _reload(monkeypatch, tmp_path, PATENT_STUDIO_AUTH="on", PATENT_STUDIO_SECRET="change-me-to-a-long-random-secret")


def test_paper_variable_takes_priority_over_legacy(monkeypatch, tmp_path, cleanup):
    main = _reload(
        monkeypatch, tmp_path,
        PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=OTHER_VALID, PATENT_STUDIO_SECRET=LEGACY_VALID,
    )
    assert main.config.AUTH_SECRET == OTHER_VALID
    assert main.config.AUTH_SECRET_SOURCE == "PAPER_STUDIO_SECRET"


def test_paper_variable_is_validated_when_legacy_is_fine(monkeypatch, tmp_path, cleanup):
    """实际生效的是 PAPER_STUDIO_SECRET：即使旧变量合格，生效值不合格也必须失败。"""
    with pytest.raises(RuntimeError) as ei:
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET="short", PATENT_STUDIO_SECRET=LEGACY_VALID)
    assert "请修改环境变量或 .env 中的 PAPER_STUDIO_SECRET" in str(ei.value)


def test_auth_off_single_user_mode_starts_without_any_secret(monkeypatch, tmp_path, cleanup):
    main = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="off")
    assert main.config.AUTH_ON is False
    c = TestClient(main.app)
    assert c.get("/api/health").json()["ok"] is True


# ------------------------------------------------------ 同密钥重启后原会话仍有效 ----


def test_session_survives_restart_with_same_secret(monkeypatch, tmp_path, cleanup):
    main = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=SECRET)
    anon = TestClient(main.app)
    base._register(anon, "persist@example.com")
    token = base._login(main, "persist@example.com").cookies.get("studio_session")
    assert token

    # 模拟进程重启：同一数据目录、同一合格密钥，全部应用模块重新加载
    main2 = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=SECRET)
    anon2 = TestClient(main2.app)
    anon2.cookies.set("studio_session", token)
    r = anon2.get("/api/users/me")
    assert r.status_code == 200 and r.json()["email"] == "persist@example.com"


def test_session_is_rejected_after_secret_rotation(monkeypatch, tmp_path, cleanup):
    """更换密钥后旧会话失效（文档据此说明用户需要重新登录）。"""
    main = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=SECRET)
    anon = TestClient(main.app)
    base._register(anon, "rotate@example.com")
    token = base._login(main, "rotate@example.com").cookies.get("studio_session")

    main2 = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=OTHER_VALID)
    anon2 = TestClient(main2.app)
    anon2.cookies.set("studio_session", token)
    assert anon2.get("/api/users/me").status_code == 401


# ------------------------------------------------------ 纯函数级校验（不重载应用） ----

NEW, LEGACY = "PAPER_STUDIO_SECRET", "PATENT_STUDIO_SECRET"


@pytest.mark.parametrize(
    ("env", "fragment", "source"),
    [
        ({}, "未设置或为空白", ""),
        ({NEW: ""}, "未设置或为空白", ""),
        ({NEW: "   "}, "未设置或为空白", NEW),  # 纯空白：非空字符串，以新变量为准，不回退
        ({NEW: "x" * 31}, "长度不足（31 个字符", NEW),
        ({NEW: "change-me-" + "x" * 40}, "占位值", NEW),
        ({NEW: "Replace-With-" + "x" * 40}, "占位值", NEW),
        ({LEGACY: "   "}, "未设置或为空白", LEGACY),
        ({LEGACY: "your-own-secret-placeholder-value-32-chars"}, "占位值", LEGACY),
    ],
)
def test_validate_auth_secret_messages(env, fragment, source):
    with pytest.raises(RuntimeError) as ei:
        config.validate_auth_secret(env=env)
    msg = str(ei.value)
    assert fragment in msg, msg
    for name in (NEW, LEGACY):
        if env.get(name, "").strip() and len(env[name]) >= 12:
            assert env[name] not in msg and env[name].strip() not in msg, "错误信息不得包含密钥原文"
    if source:
        assert f"中的 {source}（当前由该变量生效" in msg, msg


def test_blank_new_variable_with_legacy_present_hint_fallback():
    """新变量是空白、旧变量有值：仍然以新变量为准并报错，但明确提示「留空即回退」。"""
    with pytest.raises(RuntimeError) as ei:
        config.validate_auth_secret(env={NEW: "   ", LEGACY: LEGACY_VALID})
    msg = str(ei.value)
    assert f"请修改环境变量或 .env 中的 {NEW}" in msg
    assert "留空即回退" in msg and LEGACY_VALID not in msg


@pytest.mark.parametrize(
    "env",
    [
        {NEW: SECRET},
        {LEGACY: SECRET},
        {NEW: "", LEGACY: SECRET},  # 空值回退
        {NEW: " " * 0, LEGACY: SECRET},
        {NEW: SECRET, LEGACY: "short"},  # 两者都有值：以新变量为准，旧值不合格不影响
        {NEW: SECRET, LEGACY: "change-me-" + "x" * 40},
        {NEW: "  " + SECRET + "  "},  # 首尾空白不参与长度判断（密钥原文保持不变）
    ],
)
def test_validate_auth_secret_accepts(env):
    config.validate_auth_secret(env=env)  # 不抛


def test_validate_auth_secret_is_noop_when_auth_off(monkeypatch):
    monkeypatch.setattr(config, "AUTH_ON", False)
    for key in (NEW, LEGACY):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv(NEW, "change-me-to-a-long-random-secret-at-least-32-chars")
    config.validate_auth_secret()  # AUTH=off：不校验，不抛


def test_repo_env_example_placeholder_is_rejected():
    """仓库自带的 .env.example 占位值必须被拒绝（防止直接 cp 后未改就上线）。"""
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    value = ""
    with open(os.path.join(repo_root, ".env.example"), encoding="utf-8") as f:
        for line in f:
            if line.startswith("PAPER_STUDIO_SECRET="):
                value = line.split("=", 1)[1].strip().strip('"').strip("'")
    assert value, ".env.example 必须保留 PAPER_STUDIO_SECRET 行作为模板"
    with pytest.raises(RuntimeError, match="占位值"):
        config.validate_auth_secret(env={NEW: value})


# ------------------------------------------------------ 解析规则（Compose / preflight / 后端一致） ----


def test_resolve_auth_secret_rules():
    resolve = auth_settings.resolve_auth_secret
    assert resolve({}) == ("", "")
    assert resolve({NEW: "", LEGACY: "legacy-secret"}) == ("legacy-secret", LEGACY)  # 空值回退
    assert resolve({NEW: "   "}) == ("   ", NEW)  # 纯空白是非空字符串：以新变量为准
    assert resolve({NEW: "new-secret", LEGACY: "legacy-secret"}) == ("new-secret", NEW)  # 新变量优先
    assert resolve({NEW: "  padded  "}) == ("  padded  ", NEW)  # 原文返回，不做 strip（会话签名字节不变）
    assert config.AUTH_SECRET == resolve()[0] and config.AUTH_SECRET_SOURCE == resolve()[1]


@pytest.mark.parametrize(
    ("env", "expected"),
    [
        ({}, ("", "")),
        ({"PAPER_STUDIO_AUTH": "on"}, ("on", "PAPER_STUDIO_AUTH")),
        ({"PAPER_STUDIO_AUTH": " OFF "}, ("off", "PAPER_STUDIO_AUTH")),
        ({"PAPER_STUDIO_AUTH": "", "PATENT_STUDIO_AUTH": "On"}, ("on", "PATENT_STUDIO_AUTH")),  # 新变量为空 -> 旧变量
        ({"PAPER_STUDIO_AUTH": "off", "PATENT_STUDIO_AUTH": "on"}, ("off", "PAPER_STUDIO_AUTH")),  # 新变量优先
        # 纯空白算「有值」：以新变量为准、不回退旧变量（与密钥规则一致；是否合法由 validate_auth_mode 裁决）
        ({"PAPER_STUDIO_AUTH": "   ", "PATENT_STUDIO_AUTH": "on"}, ("", "PAPER_STUDIO_AUTH")),
        ({"PATENT_STUDIO_AUTH": "  "}, ("", "PATENT_STUDIO_AUTH")),
        ({"PATENT_STUDIO_AUTH": "yes"}, ("yes", "PATENT_STUDIO_AUTH")),
    ],
)
def test_resolve_auth_mode(env, expected):
    assert auth_settings.resolve_auth_mode(env) == expected


def test_auth_mode_accepts_on_off_or_unset():
    for env in ({}, {"PAPER_STUDIO_AUTH": "on"}, {"PATENT_STUDIO_AUTH": "Off"}, {"PAPER_STUDIO_AUTH": "", "PATENT_STUDIO_AUTH": "on"}):
        config.validate_auth_mode(env)


@pytest.mark.parametrize("name", ["PAPER_STUDIO_AUTH", "PATENT_STUDIO_AUTH"])
@pytest.mark.parametrize("blank", [" ", "   ", "\t", " \t\n "])
def test_whitespace_auth_mode_is_rejected_instead_of_silently_off(name, blank):
    """带引号的纯空白（PAPER_STUDIO_AUTH="   "）不会被 Compose 裁成空串，插值默认值也不会接管它。

    放行会让 AUTH_ON 为 False：公开版「默认开启认证」被一行空白静默关掉。必须启动即报错并点名变量。
    """
    with pytest.raises(RuntimeError) as ei:
        config.validate_auth_mode({name: blank})
    msg = str(ei.value)
    assert "启动失败：账号开关取值无效" in msg and f"{name} 仅含空白字符" in msg
    assert "只接受 on 或 off" in msg and f"{name}=on" in msg and f"{name}=off" in msg
    assert "留空才会回退" in msg


def test_whitespace_auth_mode_does_not_fall_back_to_valid_legacy():
    """新变量是纯空白、旧变量是 on：仍以新变量为准并报错（不是回退到 on，更不是静默关闭）。"""
    with pytest.raises(RuntimeError, match="PAPER_STUDIO_AUTH 仅含空白字符"):
        config.validate_auth_mode({"PAPER_STUDIO_AUTH": "   ", "PATENT_STUDIO_AUTH": "on"})


@pytest.mark.parametrize("bad", ["yes", "true", "1", "enable", "ON!"])
def test_auth_mode_rejects_anything_but_on_or_off(bad):
    """yes / true / 1 此前被静默当成 off（实例在无人察觉时关闭认证）；现在启动即报错。"""
    with pytest.raises(RuntimeError) as ei:
        config.validate_auth_mode({"PATENT_STUDIO_AUTH": bad})
    msg = str(ei.value)
    assert "只接受 on 或 off" in msg and f"{bad.lower()!r}" in msg and "PATENT_STUDIO_AUTH" in msg


def test_invalid_auth_mode_fails_before_serving(monkeypatch, tmp_path, cleanup):
    """取值非法时 AUTH_ON 为 False、认证模块不会导入：校验必须发生在应用入口，容器启动即失败。"""
    with pytest.raises(RuntimeError, match="只接受 on 或 off"):
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="true", PAPER_STUDIO_SECRET=SECRET)


def test_auth_mode_check_runs_even_when_auth_would_be_off(monkeypatch, tmp_path, cleanup):
    """旧变量名写错取值同样被拦住（不是只看新变量名）。"""
    with pytest.raises(RuntimeError, match="PATENT_STUDIO_AUTH='1'"):
        _reload(monkeypatch, tmp_path, PATENT_STUDIO_AUTH="1", PATENT_STUDIO_SECRET=SECRET)


def test_whitespace_auth_mode_fails_before_serving(monkeypatch, tmp_path, cleanup):
    """应用级：纯空白的账号开关在入口即失败——否则 AUTH_ON 为 False，合格密钥也在、实例却不要求登录。"""
    with pytest.raises(RuntimeError, match="PAPER_STUDIO_AUTH 仅含空白字符"):
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="   ", PATENT_STUDIO_AUTH="on", PAPER_STUDIO_SECRET=SECRET)


# ------------------------------------------------------ 应用级：新变量空白时不回退 ----


def test_whitespace_new_variable_does_not_fall_back_to_valid_legacy(monkeypatch, tmp_path, cleanup):
    """两者都有非空值（空白也是非空字符串）时以新变量为准：旧变量合格不能绕过对新值的校验。"""
    with pytest.raises(RuntimeError) as ei:
        _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET="   ", PATENT_STUDIO_SECRET=LEGACY_VALID)
    msg = str(ei.value)
    assert f"请修改环境变量或 .env 中的 {NEW}" in msg and "未设置或为空白" in msg and "留空即回退" in msg


def test_empty_new_variable_falls_back_to_valid_legacy(monkeypatch, tmp_path, cleanup):
    """新变量为空字符串 = 未设置：回退旧变量并正常启动（已登录用户的会话保持有效）。"""
    main = _reload(monkeypatch, tmp_path, PAPER_STUDIO_AUTH="on", PAPER_STUDIO_SECRET="", PATENT_STUDIO_SECRET=LEGACY_VALID)
    assert main.config.AUTH_SECRET == LEGACY_VALID and main.config.AUTH_SECRET_SOURCE == LEGACY
    assert TestClient(main.app).get("/api/health").status_code == 200
