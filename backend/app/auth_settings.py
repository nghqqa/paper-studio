"""账号开关与会话密钥校验，应用启动和实验室部署预检共用。"""

from __future__ import annotations

import os
from collections.abc import Mapping

# 启用认证时的签名密钥门槛：至少 32 个字符；仓库自带占位值一律拒绝。
AUTH_SECRET_MIN_LEN = 32
_AUTH_SECRET_PLACEHOLDER_PREFIXES = ("change-me", "replace-with", "your-", "example")
# 会话密钥的变量名，按优先级排列。Compose 文件把两个变量原样透传给容器，由这里统一解析——
# 部署预检传入 Compose 渲染后的环境，运行时读取容器环境。
AUTH_SECRET_ENV = ("PAPER_STUDIO_SECRET", "PATENT_STUDIO_SECRET")
# 账号开关的合法取值（不区分大小写、忽略首尾空白）。空值 = 未设置：直接启动后端时默认 off，
# 仓库自带的 Compose 默认 on。其他写法（yes / true / 1 …）与纯空白曾经被静默当成 off，现改为启动报错。
AUTH_MODE_ENV = ("PAPER_STUDIO_AUTH", "PATENT_STUDIO_AUTH")
# 随机密钥生成方法。PowerShell 示例与 docs/deploy.md 一致，使用 RandomNumberGenerator
# （Get-Random 不是密码学安全的随机源）。多行命令作为普通字符串常量，不放进 f-string。
_SECRET_GEN_BASH = "openssl rand -hex 32"
_SECRET_GEN_POWERSHELL = "\n".join((
    "$bytes = New-Object byte[] 32",
    "$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()",
    "$rng.GetBytes($bytes)",
    "$rng.Dispose()",
    "[BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()",
))


def resolve_auth_secret(env: Mapping[str, str] | None = None) -> tuple[str, str]:
    """返回（实际生效的会话密钥原文，来源变量名）；都没有则 ("", "")。

    规则（Compose 透传、paper.sh preflight 与此处必须一致）：
    - PAPER_STUDIO_SECRET 未设置或为空字符串 -> 回退旧变量 PATENT_STUDIO_SECRET；
    - 新变量只要是非空字符串就以它为准：即使旧变量合格也不能绕过对新值的校验。
      注意 Compose 会把 .env 中未加引号的纯空白裁成空串，带引号的空白（"   "）则原样传入；
    - 密钥按环境变量原文返回，不做 strip / 去引号——已有合格密钥签出的会话保持有效。
    """
    lookup = os.environ.get if env is None else env.get
    for name in AUTH_SECRET_ENV:
        raw = lookup(name)
        if raw:  # None 与 "" 都视为未设置
            return raw, name
    return "", ""


def resolve_auth_mode(env: Mapping[str, str] | None = None) -> tuple[str, str]:
    """返回（账号开关的规范化取值，来源变量名）：on / off / ""（未设置或纯空白）。

    与密钥同一套规则：新变量为空字符串才回退旧变量；纯空白算「有值」，以新变量为准，
    由 validate_auth_mode 拒绝——带引号的空白不会被 Compose 裁掉，若当作未设置就会静默关闭认证。
    """
    lookup = os.environ.get if env is None else env.get
    for name in AUTH_MODE_ENV:
        raw = lookup(name)
        if raw:  # None 与 "" 都视为未设置
            return raw.strip().lower(), name
    return "", ""


def _secret_error(problem: str, *, source: str, legacy_present: bool = False) -> RuntimeError:
    """构造启动失败信息：指出要修改的变量与随机密钥生成方法；绝不包含密钥原文。

    source 为空表示两个变量都没设置；否则指出当前生效的变量。新变量是空白而旧变量有值时，
    额外提示「留空即回退」，避免运维误以为旧变量被忽略。
    """
    if source:
        target = f"请修改环境变量或 .env 中的 {source}（当前由该变量生效，以它为准）："
        if problem == "未设置或为空白" and legacy_present:
            target += f"\n如果打算继续使用旧变量 PATENT_STUDIO_SECRET，请删除或注释 {source} 这一行（留空即回退）。"
    else:
        target = "请在环境变量或 .env 中设置 PAPER_STUDIO_SECRET（兼容旧变量名 PATENT_STUDIO_SECRET）："
    ps = "\n    ".join(_SECRET_GEN_POWERSHELL.splitlines())
    return RuntimeError(
        f"启动失败：已启用账号（PAPER_STUDIO_AUTH=on），但会话签名密钥{problem}。\n"
        f"{target}\n"
        f"  Bash / Linux / macOS：{_SECRET_GEN_BASH}\n"
        f"  PowerShell：\n    {ps}\n"
        f"生成后填入对应变量再启动（至少 {AUTH_SECRET_MIN_LEN} 个字符，不要使用示例值）；"
        "Docker Compose 部署需执行 docker compose up -d 重建应用容器。\n"
        "注意：更换密钥后所有已登录用户需要重新登录。"
    )


def validate_auth_secret(env: Mapping[str, str]) -> None:
    """启用认证的实例必须在开始提供服务前持有合格签名密钥。

    生效值由 resolve_auth_secret 决定（空值回退旧变量；新变量非空则以新变量为准）。
    生效值为纯空白、少于 AUTH_SECRET_MIN_LEN 个字符或仓库自带占位值都抛 RuntimeError 阻止启动。
    错误信息指出要修改的变量与随机密钥生成方法，绝不包含密钥原文。
    """
    secret, source = resolve_auth_secret(env)
    legacy_present = source == "PAPER_STUDIO_SECRET" and bool(env.get("PATENT_STUDIO_SECRET"))
    value = secret.strip()
    if not value:
        raise _secret_error("未设置或为空白", source=source, legacy_present=legacy_present)
    if len(value) < AUTH_SECRET_MIN_LEN:
        # 只报告长度，不回显密钥内容
        raise _secret_error(f"长度不足（{len(value)} 个字符，至少 {AUTH_SECRET_MIN_LEN} 个）", source=source)
    if any(value.lower().startswith(prefix) for prefix in _AUTH_SECRET_PLACEHOLDER_PREFIXES):
        raise _secret_error("仍是仓库自带的占位值", source=source)


def validate_auth_mode(env: dict[str, str] | None = None) -> None:
    """账号开关只接受 on / off（不区分大小写）或留空。

    其他写法（yes / true / 1 …）此前被静默当成 off，实例会在无人察觉的情况下关闭认证；现在启动即报错。
    纯空白同样报错：公开版 Compose 默认开启认证，但带引号的空白不会被插值默认值接管，放行即等于关闭。
    本函数不依赖 AUTH_ON，必须在应用入口无条件调用（取值非法时 AUTH_ON 为 False，认证模块不会被导入）。
    """
    mode, name = resolve_auth_mode(env)
    target = name or AUTH_MODE_ENV[0]
    choices = (
        "只接受 on 或 off（不区分大小写）：\n"
        f"  {target}=on   开启账号，必须配置合格的会话签名密钥\n"
        f"  {target}=off  显式的单人模式，仅供可信本机使用，不需要密钥\n"
    )
    if name and not mode:
        # 纯空白不是显式的 off，也不是「留空回退」：AUTH_ON 会是 False，必须在入口拦住
        raise RuntimeError(
            f"启动失败：账号开关取值无效（{name} 仅含空白字符）。\n{choices}"
            f"不需要设置 {name} 时，请删除这一行或设为空字符串（留空才会回退到另一个变量名）。\n"
            "请修正后再启动。"
        )
    if mode not in ("", "on", "off"):
        raise RuntimeError(
            f"启动失败：账号开关取值无效（{name}={mode!r}）。\n{choices}"
            "请修正后再启动；不要使用 yes / true / 1 等写法。"
        )
