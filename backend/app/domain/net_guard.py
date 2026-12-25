# -*- coding: utf-8 -*-
"""出站 URL 安全校验（SSRF 防护）。"""
from __future__ import annotations

import ipaddress
import os
import socket
from urllib.parse import urlsplit

_BLOCKED_HOSTNAMES = frozenset({"localhost", "onlyoffice"})


def _private_allowed(env_name: str) -> bool:
    return os.environ.get(env_name, "").strip().lower() in ("on", "true", "1", "yes")


def _is_forbidden_ip(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    )


def assert_public_url(
    url: str,
    *,
    schemes: tuple[str, ...] = ("http", "https"),
    allow_private_env: str = "PAPER_STUDIO_ALLOW_PRIVATE_EGRESS",
) -> str:
    """校验出站 URL 协议与目标 IP（禁止私网、回环、链路本地、内网服务名及内嵌凭据）。"""
    raw = (url or "").strip()
    if not raw or any(ord(c) < 32 or c.isspace() for c in raw):
        raise ValueError("URL 格式非法")
    try:
        parts = urlsplit(raw)
        port = parts.port
    except ValueError as e:
        raise ValueError("URL 格式非法") from e
    if parts.scheme.lower() not in schemes or not parts.hostname:
        raise ValueError(f"URL 协议必须是 {' / '.join(schemes)}")
    if parts.username is not None or parts.password is not None:
        raise ValueError("URL 不得包含内嵌用户名或密码")
    if _private_allowed(allow_private_env):
        return raw
    host = parts.hostname.lower().rstrip(".")
    if host in _BLOCKED_HOSTNAMES or host.endswith(".localhost") or host.endswith(".local"):
        raise ValueError("禁止访问内网或本机地址")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, port or None, type=socket.SOCK_STREAM)
        except socket.gaierror:
            return raw
        for info in infos:
            cand = ipaddress.ip_address(info[4][0].split("%", 1)[0])
            if _is_forbidden_ip(cand):
                raise ValueError("禁止访问内网或本机地址")
        return raw
    if _is_forbidden_ip(ip):
        raise ValueError("禁止访问内网或本机地址")
    return raw
