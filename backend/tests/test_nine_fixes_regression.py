# -*- coding: utf-8 -*-
"""9 项核心缺陷修复的后端回归测试（API / 并发 / 跨进程锁 / 本地 OpenAI 兼容服务 / Word 插件脚本）。"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import test_legacy_auth as test_auth
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter

from app.ai.client import OpenAICompatProvider, normalize_openai_base_url, openai_endpoint_url
from app.domain import cases, latex_build, latex_history

on = test_auth.on
_register, _login = test_auth._register, test_auth._login


def _make_pdf(path, pages: int = 1):
    path.parent.mkdir(parents=True, exist_ok=True)
    w = PdfWriter()
    for _ in range(pages):
        w.add_blank_page(595, 842)
    with open(path, "wb") as f:
        w.write(f)


def _create_latex_project(client: TestClient, title: str = "并发与审阅测试论文") -> str:
    import uuid

    pid = f"p-{uuid.uuid4().hex[:8]}"
    r = client.post("/api/projects", json={"id": pid, "title": title})
    assert r.status_code in (200, 201), r.text
    r_set = client.put(
        f"/api/projects/{pid}/settings",
        json={"source_format": "latex", "document_type": "paper", "latex": {"main": "main.tex", "engine": "pdflatex"}},
    )
    assert r_set.status_code == 200, r_set.text
    r_file = client.post(
        f"/api/projects/{pid}/latex/files/main.tex",
        json={"content": "\\documentclass{article}\n\\begin{document}\nInitial content.\n\\end{document}\n"},
    )
    assert r_file.status_code == 200, r_file.text
    return pid


# ----------------------------------------------------------------------
# Issue 1: LaTeX 并发保存（两独立账号同 base SHA + 跨进程文件锁 + 独立临时文件）
# ----------------------------------------------------------------------


def test_issue1_two_accounts_concurrent_latex_save_one_200_one_409(on, tmp_path):
    anon = TestClient(on.app)
    _register(anon, "owner@example.com", display_name="作者甲")
    _register(anon, "coauthor@example.com", display_name="作者乙")
    owner = _login(on, "owner@example.com")
    coauthor = _login(on, "coauthor@example.com")

    pid = _create_latex_project(owner)
    # 邀请作者乙为 editor
    r_add = owner.put(f"/api/projects/{pid}/members", json={"email": "coauthor@example.com", "role": "editor"})
    assert r_add.status_code in (200, 201), r_add.text

    # 双方读取同一基线版本
    r1 = owner.get(f"/api/projects/{pid}/latex/files/main.tex")
    r2 = coauthor.get(f"/api/projects/{pid}/latex/files/main.tex")
    assert r1.status_code == 200 and r2.status_code == 200
    base_sha = r1.json()["sha"]
    assert base_sha == r2.json()["sha"]

    content_a = r1.json()["content"] + "\n% edit from author A\n"
    content_b = r2.json()["content"] + "\n% edit from author B\n"

    barrier = threading.Barrier(2)

    def submit(cli: TestClient, body_text: str):
        barrier.wait(timeout=5)
        return cli.put(
            f"/api/projects/{pid}/latex/files/main.tex",
            json={"content": body_text, "base": base_sha},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        fa = pool.submit(submit, owner, content_a)
        fb = pool.submit(submit, coauthor, content_b)
        ra, rb = fa.result(), fb.result()

    statuses = sorted([ra.status_code, rb.status_code])
    assert statuses == [200, 409], f"expected [200, 409], got {statuses}: {ra.text} | {rb.text}"
    winner_content = content_a if ra.status_code == 200 else content_b
    loser_resp = rb if ra.status_code == 200 else ra
    assert loser_resp.json()["detail"]["kind"] == "stale"

    # 服务器最终正文与胜出方严格一致，且没有残留临时文件
    final = owner.get(f"/api/projects/{pid}/latex/files/main.tex").json()
    assert final["content"] == winner_content
    assert final["sha"] == hashlib.sha256(winner_content.encode()).hexdigest()
    proj_dir = tmp_path / "projects" / pid
    assert not list(proj_dir.glob("*.tmp-*"))
    assert not list(proj_dir.glob("*.w21tmp"))


def test_issue1_cross_process_file_lock_blocks_lost_update(tmp_path):
    """独立子进程并发执行 save_source_file_checked（带相同 base SHA）：跨进程锁保证仅一方成功、另一方 StaleSourceError。"""
    proj_dir = tmp_path / "proj"
    proj_dir.mkdir()
    main_tex = proj_dir / "main.tex"
    initial = "\\documentclass{article}\n\\begin{document}\nbase\n\\end{document}\n"
    main_tex.write_text(initial, encoding="utf-8", newline="")
    base_sha = hashlib.sha256(initial.encode()).hexdigest()

    worker_code = """
import json, sys, time
from types import SimpleNamespace
from app.domain import latex_build

proj_dir, base_sha, tag, start_at = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
project = SimpleNamespace(dir=proj_dir, settings={"source_format": "latex"})
while time.time() < start_at:
    time.sleep(0.005)
try:
    sha = latex_build.save_source_file_checked(project, "main.tex", f"content-from-{tag}\\n", base=base_sha)
    print(json.dumps({"ok": True, "tag": tag, "sha": sha}))
except latex_build.StaleSourceError as e:
    print(json.dumps({"ok": False, "status": 409, "tag": tag, "sha": e.sha}))
"""
    backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    start_at = str(time.time() + 0.4)
    env = {**os.environ, "PYTHONPATH": backend_dir}
    p1 = subprocess.Popen(
        [sys.executable, "-c", worker_code, str(proj_dir), base_sha, "proc1", start_at],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
    )
    p2 = subprocess.Popen(
        [sys.executable, "-c", worker_code, str(proj_dir), base_sha, "proc2", start_at],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
    )
    out1, err1 = p1.communicate(timeout=30)
    out2, err2 = p2.communicate(timeout=30)
    assert p1.returncode == 0, err1
    assert p2.returncode == 0, err2
    r1 = json.loads(out1.strip().splitlines()[-1])
    r2 = json.loads(out2.strip().splitlines()[-1])
    assert sorted([r1["ok"], r2["ok"]]) == [False, True], (r1, r2)
    winner = r1 if r1["ok"] else r2
    assert main_tex.read_text(encoding="utf-8") == f"content-from-{winner['tag']}\n"


# ----------------------------------------------------------------------
# Issue 3: 导师定稿版本错配（v1 -> v2 未编译 / v2 已编译 两种情形）
# ----------------------------------------------------------------------


def test_issue3_advisor_review_binds_pdf_and_confirm_across_v1_to_v2(on, tmp_path):
    anon = TestClient(on.app)
    _register(anon, "owner@example.com", display_name="作者")
    owner = _login(on, "owner@example.com")
    pid = _create_latex_project(owner, title="导师定稿版本绑定论文")
    proj_dir = tmp_path / "projects" / pid

    # 读取 v1 提交并写入 v1 成功构建产物（1 页 PDF，带完整 source_version / source_sha / digest）
    v1_sha = latex_history.head(str(proj_dir)) or latex_history.commit(str(proj_dir), "v1 commit", force=True)
    assert v1_sha
    project_obj = on.app.state.store.get(pid)
    d1 = latex_build.digest_source(project_obj)
    b1_dir = proj_dir / ".studio" / "latex-builds" / "20261203-100000-000000001"
    b1_dir.mkdir(parents=True, exist_ok=True)
    _make_pdf(b1_dir / "main.pdf", pages=1)
    (b1_dir / "manifest.json").write_text(
        json.dumps({
            "build_id": "20261203-100000-000000001",
            "pid": pid,
            "engine": "xelatex",
            "main": "main.tex",
            "status": "ok",
            "digest": d1,
            "source_version": 1,
            "source_sha": v1_sha,
        }),
        encoding="utf-8",
    )

    tok = owner.post(f"/api/projects/{pid}/public-links", json={"scope": "confirm", "ttl_days": 7, "allow_download": True}).json()["token"]

    # 1) 导师打开 v1
    m1 = anon.get(f"/api/public/{tok}/meta").json()
    assert m1["version"] == 1 and m1["sha"] == v1_sha and m1["build_id"] == "20261203-100000-000000001"
    assert m1["pdf_ready"] is True and m1["latest_needs_build"] is False
    pdf1 = anon.get(f"/api/public/{tok}/pdf", params={"build_id": m1["build_id"]})
    assert pdf1.status_code == 200
    assert pdf1.headers["x-review-version"] == "1" and pdf1.headers["x-build-id"] == m1["build_id"]
    assert len(PdfReader(io.BytesIO(pdf1.content)).pages) == 1

    # 2) 作者推进源码到 v2，但 v2 尚未编译
    main_file = proj_dir / "main.tex"
    main_file.write_text(main_file.read_text(encoding="utf-8") + "\n% v2 update\n", encoding="utf-8")
    v2_sha = latex_history.commit(str(proj_dir), "v2 commit", force=True)
    assert v2_sha and v2_sha != v1_sha

    # 审阅页元信息仍如实绑定到 v1 构建产物，并明确提示 v2 尚未编译
    m_uncompiled = anon.get(f"/api/public/{tok}/meta").json()
    assert m_uncompiled["version"] == 1 and m_uncompiled["build_id"] == "20261203-100000-000000001"
    assert m_uncompiled["latest_version"] == 2 and m_uncompiled["latest_sha"] == v2_sha
    assert m_uncompiled["latest_needs_build"] is True and m_uncompiled["review_is_stale"] is True

    # 导师从 v1 提交确认：必须 409 拒绝，绝不能记到 v2
    r_conf_uncompiled = anon.post(
        f"/api/public/{tok}/confirm",
        json={"name": "张导师", "note": "看的是 v1", "version": m1["version"], "sha": m1["sha"], "build_id": m1["build_id"]},
    )
    assert r_conf_uncompiled.status_code == 409, r_conf_uncompiled.text
    assert r_conf_uncompiled.json()["detail"]["kind"] == "stale"
    assert cases.load_case(str(proj_dir)).confirmations == []

    # 3) 作者编译 v2（2 页 PDF）
    d2 = latex_build.digest_source(project_obj)
    b2_dir = proj_dir / ".studio" / "latex-builds" / "20261203-100500-000000002"
    b2_dir.mkdir(parents=True, exist_ok=True)
    _make_pdf(b2_dir / "main.pdf", pages=2)
    (b2_dir / "manifest.json").write_text(
        json.dumps({
            "build_id": "20261203-100500-000000002",
            "pid": pid,
            "engine": "xelatex",
            "main": "main.tex",
            "status": "ok",
            "digest": d2,
            "source_version": 2,
            "source_sha": v2_sha,
        }),
        encoding="utf-8",
    )

    # 导师未刷新仍拿 v1 发起确认：必须 409 拒绝，绝不能把 v1 确认记到 v2
    r_conf_stale_v1 = anon.post(
        f"/api/public/{tok}/confirm",
        json={"name": "张导师", "note": "旧页确认", "version": 1, "sha": v1_sha, "build_id": m1["build_id"]},
    )
    assert r_conf_stale_v1.status_code == 409
    assert cases.load_case(str(proj_dir)).confirmations == []

    # 导师刷新查看 v2 PDF 并确认 v2：成功且记录严格绑定 v2 + b2
    m2 = anon.get(f"/api/public/{tok}/meta").json()
    assert m2["version"] == 2 and m2["sha"] == v2_sha and m2["build_id"] == "20261203-100500-000000002"
    assert m2["latest_needs_build"] is False and m2["review_is_stale"] is False
    pdf2 = anon.get(f"/api/public/{tok}/pdf", params={"build_id": m2["build_id"]})
    assert pdf2.status_code == 200 and len(PdfReader(io.BytesIO(pdf2.content)).pages) == 2
    assert pdf2.headers["x-review-version"] == "2" and pdf2.headers["x-build-id"] == m2["build_id"]

    r_conf_v2 = anon.post(
        f"/api/public/{tok}/confirm",
        json={
            "name": "张导师",
            "note": "同意按 v2 投稿",
            "version": m2["version"],
            "sha": m2["sha"],
            "build_id": m2["build_id"],
            "source_digest": m2["source_digest"],
        },
    )
    assert r_conf_v2.status_code == 200, r_conf_v2.text
    rec = cases.load_case(str(proj_dir)).confirmations[-1]
    assert rec.version == 2 and rec.sha == v2_sha and rec.build_id == "20261203-100500-000000002"


# ----------------------------------------------------------------------
# Issue 4: 统一 AI URL 拼接（主机根 / /v1 / /v1/ / 反代路径前缀 + 本地 OpenAI 兼容服务）
# ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected_base",
    [
        ("https://api.example.com", "https://api.example.com/v1"),
        ("https://api.example.com/", "https://api.example.com/v1"),
        ("https://api.example.com/v1", "https://api.example.com/v1"),
        ("https://api.example.com/v1/", "https://api.example.com/v1"),
        ("https://proxy.example.com/openai", "https://proxy.example.com/openai/v1"),
        ("https://proxy.example.com/openai/", "https://proxy.example.com/openai/v1"),
        ("https://proxy.example.com/openai/v1", "https://proxy.example.com/openai/v1"),
        ("https://proxy.example.com/openai/v1/", "https://proxy.example.com/openai/v1"),
    ],
)
def test_issue4_url_normalization_variants(raw, expected_base):
    assert normalize_openai_base_url(raw) == expected_base
    assert openai_endpoint_url(raw, "models") == f"{expected_base}/models"
    assert openai_endpoint_url(raw, "chat/completions") == f"{expected_base}/chat/completions"
    assert "/v1/v1" not in openai_endpoint_url(raw, "models")


def test_issue4_real_local_openai_server_with_proxy_prefix_and_streaming(on, monkeypatch):
    seen_paths: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            seen_paths.append(f"GET {self.path}")
            if self.path in ("/v1/models", "/proxy/v1/models"):
                payload = json.dumps({"data": [{"id": "mock-gpt-1"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            seen_paths.append(f"POST {self.path}")
            length = int(self.headers.get("Content-Length") or 0)
            req_body = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path not in ("/v1/chat/completions", "/proxy/v1/chat/completions"):
                self.send_response(404)
                self.end_headers()
                return
            if req_body.get("stream"):
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                chunk1 = json.dumps({"choices": [{"delta": {"content": '{"text": "Improved sentence.'}}]})
                chunk2 = json.dumps({"choices": [{"delta": {"content": '", "rationale": "clearer"}'}}], "usage": {"prompt_tokens": 5, "completion_tokens": 6, "total_tokens": 11}})
                self.wfile.write(f"data: {chunk1}\n\ndata: {chunk2}\n\ndata: [DONE]\n\n".encode())
                return
            payload = json.dumps({
                "choices": [{"message": {"content": "ok-reply"}}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        anon = TestClient(on.app)
        _register(anon, "su@example.com", display_name="管理员")
        su = _login(on, "su@example.com")

        # 1) 机构模型测试接口：兼容根地址、/v1/、带反代前缀 /proxy 与 /proxy/v1/
        for url in [
            f"http://127.0.0.1:{port}",
            f"http://127.0.0.1:{port}/v1/",
            f"http://127.0.0.1:{port}/proxy",
            f"http://127.0.0.1:{port}/proxy/v1/",
        ]:
            r = su.post("/api/admin/settings/ai-provider/test", json={"base_url": url, "api_key": "sk-local"})
            assert r.status_code == 200 and r.json()["ok"] is True and r.json()["models"] == ["mock-gpt-1"], (url, r.text)

        # 2) 保存个人模型（带反代前缀无 /v1）：需显式开启内网出站开关，落盘规范化为 /proxy/v1
        monkeypatch.setenv("PAPER_STUDIO_ALLOW_PRIVATE_EGRESS", "on")
        r_my = su.put(
            "/api/ai/my-provider",
            json={"base_url": f"http://127.0.0.1:{port}/proxy/", "api_key": "sk-local", "model_interactive": "mock-gpt-1"},
        )
        assert r_my.status_code == 200
        assert r_my.json()["provider"]["base_url"] == f"http://127.0.0.1:{port}/proxy/v1"

        # 3) OpenAICompatProvider 实测 models + complete + stream 均保留 /proxy 且仅含一个 /v1
        async def _probe_provider():
            p = OpenAICompatProvider("sk-local", f"http://127.0.0.1:{port}/proxy")
            assert await p.list_models() == ["mock-gpt-1"]
            text, _usage = await p.complete("mock-gpt-1", [{"role": "user", "content": "hi"}], timeout=5, max_tokens=64, temperature=0.1)
            assert text == "ok-reply"
            chunks = []
            async for item in p.stream("mock-gpt-1", [{"role": "user", "content": "hi"}], timeout=5, max_tokens=64, temperature=0.1):
                if isinstance(item, str):
                    chunks.append(item)
            assert "Improved sentence." in "".join(chunks)

        asyncio.run(_probe_provider())
        assert all("/v1/v1" not in p for p in seen_paths), seen_paths
        assert "GET /proxy/v1/models" in seen_paths
        assert "POST /proxy/v1/chat/completions" in seen_paths
    finally:
        server.shutdown()


# ----------------------------------------------------------------------
# Issue 6: 空光标写作锚点（后端持久化 + Word refs.js 锚点捕获/插入/重定位/撤销）
# ----------------------------------------------------------------------


def test_issue6_word_refs_js_cursor_anchor_insert_relocate_and_undo():
    """在 Node VM 中直接验证 refs.js 的段内光标锚点、单行不得另起一段、多段拆分与并回、重复句/改写/旧提案及严格撤销。"""
    refs_js = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app", "office_plugin_refs", "refs.js"))
    script = r"""
const fs = require('fs');
const vm = require('vm');
const src = fs.readFileSync(process.argv[1], 'utf8');
function extractFn(name) {
  const idx = src.indexOf('function ' + name + '(');
  if (idx < 0) throw new Error('missing ' + name);
  let depth = 0, start = src.indexOf('{', idx), end = -1;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return src.slice(idx, end);
}
const code = [
  extractFn('builderCaptureCursor'),
  extractFn('builderLocateOriginal'),
  extractFn('builderVerifyInlineInsert'),
  '({ builderCaptureCursor, builderLocateOriginal, builderVerifyInlineInsert })'
].join('\n');

function makeDoc(initialParas, curIdx, curOffset) {
  const paras = initialParas.map((t) => makePara(t));
  let caret = { paraIdx: curIdx, offset: curOffset };
  let sel = null;

  function makePara(text) {
    const p = {
      _text: text,
      GetText: () => p._text + '\r\n',
      GetElementsCount: () => 1,
      GetElement: () => ({ Copy: () => p._text }),
      Push: (chunk) => { p._text += String(chunk); },
      Delete: () => {
        const i = paras.indexOf(p);
        if (i >= 0) paras.splice(i, 1);
        return true;
      },
      GetRange: (s, e) => {
        const start = typeof s === 'number' ? s : 0;
        const end = typeof e === 'number' ? e : p._text.length;
        return {
          GetStartPos: () => start,
          GetEndPos: () => end,
          GetText: () => p._text.slice(start, end),
          MoveCursorToPos: (pos) => {
            const idx = paras.indexOf(p);
            if (idx < 0 || pos < 0 || pos > p._text.length) return false;
            caret = { paraIdx: idx, offset: pos };
            sel = null;
            return true;
          },
          Delete: () => {
            p._text = p._text.slice(0, start) + p._text.slice(end);
            return true;
          },
        };
      },
    };
    return p;
  }

  function pasteAtCaret(text) {
    const p = paras[caret.paraIdx];
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const before = p._text.slice(0, caret.offset);
    const after = p._text.slice(caret.offset);
    if (lines.length === 1) {
      p._text = before + lines[0] + after;
      caret.offset = before.length + lines[0].length;
    } else {
      p._text = before + lines[0];
      const inserted = [];
      for (let i = 1; i < lines.length - 1; i++) inserted.push(makePara(lines[i]));
      inserted.push(makePara(lines[lines.length - 1] + after));
      paras.splice(caret.paraIdx + 1, 0, ...inserted);
      caret = { paraIdx: caret.paraIdx + lines.length - 1, offset: lines[lines.length - 1].length };
    }
  }

  return {
    paras,
    getCaret: () => ({ ...caret }),
    setCaret: (idx, off) => { caret = { paraIdx: idx, offset: off }; sel = null; },
    pasteAtCaret,
    Api: {
      GetDocument: () => ({
        GetElementsCount: () => paras.length,
        GetElement: (i) => paras[i],
        GetCurrentParagraph: () => paras[caret.paraIdx] || null,
        GetCurrentSentence: (dir) => {
          const t = paras[caret.paraIdx]._text;
          return dir === 'before' ? t.slice(0, caret.offset) : t.slice(caret.offset);
        },
        RemoveSelection: () => { sel = null; },
        MoveCursorLeft: (n, shift) => {
          if (shift && caret.offset === 0 && caret.paraIdx > 0) {
            sel = { mergeIdx: caret.paraIdx };
          }
        },
        GetRangeBySelect: () => {
          if (sel && typeof sel.mergeIdx === 'number') {
            const idx = sel.mergeIdx;
            return {
              Delete: () => {
                paras[idx - 1]._text += paras[idx]._text;
                paras.splice(idx, 1);
                sel = null;
                return true;
              },
            };
          }
          return { GetStartPos: () => 0, GetEndPos: () => 0, GetText: () => '' };
        },
      }),
    },
  };
}

// 1) "本研究采用分层抽样。" 在「采用|分层」（offset=5）捕获锚点 -> 光标移至第 2 段 -> 采纳「按年龄」
const d = makeDoc(['本研究采用分层抽样。', '第二段内容。', '重复句。', '重复句。'], 0, 5);
const fns = vm.runInNewContext(code, { Api: d.Api, Asc: { scope: {} } });

const cap = fns.builderCaptureCursor({});
if (!cap.ok || cap.inline_offset !== 5 || cap.inline_before !== '本研究采用' || cap.inline_after !== '分层抽样。') {
  throw new Error('inline capture failed: ' + JSON.stringify(cap));
}
d.setCaret(1, 2); // 用户等待生成期间把光标移到第二段
const loc = fns.builderLocateOriginal({
  insert: true,
  original_text: '',
  suggested_text: '按年龄',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (!loc.ok || loc.mode !== 'paste-inline' || d.getCaret().paraIdx !== 0 || d.getCaret().offset !== 5) {
  throw new Error('inline restore failed: ' + JSON.stringify(loc) + ' caret=' + JSON.stringify(d.getCaret()));
}
d.pasteAtCaret('按年龄');
const ver = fns.builderVerifyInlineInsert({
  suggested_text: '按年龄',
  paragraph_index: loc.paragraph_index,
  before_doc_count: loc.before_doc_count,
  before_para_text: loc.before_para_text,
  inline_before: loc.inline_before,
  inline_after: loc.inline_after,
});
if (!ver.ok || d.paras.length !== 4 || d.paras[0]._text !== '本研究采用按年龄分层抽样。') {
  throw new Error('inline insert verify failed: ' + JSON.stringify(ver) + ' paras=' + d.paras.map((p) => p._text));
}

// 2) 回归防线：若单行建议错误地另起一段（段落数增加），verify 必须返回 write_failed 阻止标记「已采纳」
const dBroken = makeDoc(['本研究采用分层抽样。', '按年龄', '第二段内容。'], 0, 5);
const fnsBroken = vm.runInNewContext(code, { Api: dBroken.Api, Asc: { scope: {} } });
const verBroken = fnsBroken.builderVerifyInlineInsert({
  suggested_text: '按年龄',
  paragraph_index: 0,
  before_doc_count: 2,
  before_para_text: '本研究采用分层抽样。',
  inline_before: '本研究采用',
  inline_after: '分层抽样。',
});
if (verBroken.ok || verBroken.reason !== 'write_failed') {
  throw new Error('must reject new-paragraph regression: ' + JSON.stringify(verBroken));
}

// 3) 严格撤销单行插入：仅移除「按年龄」，不删整段，恢复「本研究采用分层抽样。」
const undo1 = fns.builderLocateOriginal({
  undo: true,
  undo_insert: true,
  applied_text: '按年龄',
  original_text: '按年龄',
  suggested_text: '',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (!undo1.ok || undo1.mode !== 'undo-inline' || d.paras[0]._text !== '本研究采用分层抽样。' || d.paras.length !== 4) {
  throw new Error('inline undo failed: ' + JSON.stringify(undo1));
}

// 4) 多段建议：拆成两段保留前半句与后半句，并支持多段严格撤销并回原句
const locM = fns.builderLocateOriginal({
  insert: true,
  original_text: '',
  suggested_text: '第一段补\n第二段头',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (!locM.ok) throw new Error('multi locate failed: ' + JSON.stringify(locM));
d.pasteAtCaret('第一段补\n第二段头');
if (d.paras[0]._text !== '本研究采用第一段补' || d.paras[1]._text !== '第二段头分层抽样。') {
  throw new Error('multi split failed: ' + d.paras.map((p) => p._text));
}
const undoM = fns.builderLocateOriginal({
  undo: true,
  undo_insert: true,
  applied_text: '第一段补\n第二段头',
  original_text: '第一段补\n第二段头',
  suggested_text: '',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (!undoM.ok || undoM.mode !== 'undo-multi' || d.paras[0]._text !== '本研究采用分层抽样。' || d.paras.length !== 4) {
  throw new Error('multi undo failed: ' + JSON.stringify(undoM));
}

// 5) 旧提案仅含段落索引、缺少段内位置 -> missing_anchor（不退化为另起一段）
const legacy = fns.builderLocateOriginal({
  insert: true,
  original_text: '',
  suggested_text: '旧提案',
  paragraph_index: 0,
  paragraph_text: '本研究采用分层抽样。',
});
if (legacy.ok || legacy.reason !== 'missing_anchor') {
  throw new Error('legacy missing_anchor failed: ' + JSON.stringify(legacy));
}

// 6) 重复句歧义 -> ambiguous，正文保持不变
const dup = fns.builderLocateOriginal({
  insert: true,
  original_text: '',
  suggested_text: '插入',
  paragraph_index: 2,
  paragraph_text: '重复句。',
  inline_offset: 2,
  inline_before: '重复',
  inline_after: '句。',
});
if (dup.ok || dup.reason !== 'ambiguous') {
  throw new Error('duplicate ambiguous failed: ' + JSON.stringify(dup));
}

// 7) 原位置已被人工修改 -> relocate_needed & 撤销拒绝覆盖作者后续修改
d.paras[0]._text = '本研究改为随机抽样。';
const moved = fns.builderLocateOriginal({
  insert: true,
  original_text: '',
  suggested_text: '按年龄',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (moved.ok || moved.reason !== 'relocate_needed' || d.paras[0]._text !== '本研究改为随机抽样。') {
  throw new Error('relocate_needed failed: ' + JSON.stringify(moved));
}
const undoRefused = fns.builderLocateOriginal({
  undo: true,
  undo_insert: true,
  applied_text: '按年龄',
  original_text: '按年龄',
  suggested_text: '',
  paragraph_index: cap.paragraph_index,
  paragraph_text: cap.paragraph_text,
  inline_offset: cap.inline_offset,
  inline_before: cap.inline_before,
  inline_after: cap.inline_after,
  context_before: cap.context_before,
  context_after: cap.context_after,
});
if (undoRefused.ok || undoRefused.reason !== 'not_found' || d.paras[0]._text !== '本研究改为随机抽样。') {
  throw new Error('undo must not overwrite author edits: ' + JSON.stringify(undoRefused));
}
console.log('WORD_INLINE_ANCHOR_ALL_OK');
"""
    res = subprocess.run(["node", "-e", script, refs_js], capture_output=True, text=True, timeout=15)
    assert res.returncode == 0, res.stderr
    assert "WORD_INLINE_ANCHOR_ALL_OK" in res.stdout


# ----------------------------------------------------------------------
# Issue 8: Word 项目 reviewer 批注回复权限 vs 正文编辑/转回复信限制
# ----------------------------------------------------------------------


def test_issue8_word_reviewer_can_reply_but_cannot_promote_or_edit_body(on, tmp_path, monkeypatch):
    from app.domain import word_documents

    monkeypatch.setattr("app.config.ONLYOFFICE_URL", "http://onlyoffice.test")
    monkeypatch.setattr("app.config.ONLYOFFICE_JWT_SECRET", "real-test-secret-0123456789abcdef")

    anon = TestClient(on.app)
    _register(anon, "author@example.com", display_name="作者")
    _register(anon, "advisor@example.com", display_name="导师")
    author = _login(on, "author@example.com")
    advisor = _login(on, "advisor@example.com")

    # 创建真实 Word 项目
    r_word = author.post("/api/projects/word/create", json={"title": "Word 批注权限项目", "template": "blank"})
    assert r_word.status_code in (200, 201), r_word.text
    pid = r_word.json()["id"]

    r_add = author.put(f"/api/projects/{pid}/members", json={"email": "advisor@example.com", "role": "reviewer"})
    assert r_add.status_code in (200, 201), r_add.text

    # 校验 reviewer 的 editor-config 权限边界：不可直接编辑正文、可审阅与批注
    cfg = advisor.get(f"/api/projects/{pid}/word/editor-config")
    assert cfg.status_code == 200, cfg.text
    perms = cfg.json()["config"]["document"]["permissions"]
    assert perms["edit"] is False and perms["review"] is True and perms["comment"] is True
    assert word_documents.state(str(tmp_path / "projects" / pid))["version"] >= 1

    # 作者发起讨论
    c = author.post(
        f"/api/projects/{pid}/comments",
        json={"anchor": {"block_id": "pdf:page-1", "line": 1, "quote": "引言第一段"}, "body": "请导师确认实验设定"},
    )
    assert c.status_code == 201, c.text
    cid = c.json()["id"]

    # reviewer 可以回复已有讨论，作者刷新后可见
    rep = advisor.post(f"/api/projects/{pid}/comments/{cid}/replies", json={"body": "实验设定合理，建议补充消融对照"})
    assert rep.status_code in (200, 201), rep.text
    author_view = author.get(f"/api/projects/{pid}/comments").json()
    replies = next(x["replies"] for x in author_view if x["id"] == cid)
    assert any("消融对照" in r["body"] for r in replies)

    # reviewer 仍无权转入回复信或上传覆盖正文
    assert advisor.post(f"/api/projects/{pid}/comments/{cid}/promote-to-rebuttal").status_code == 403
    assert advisor.post(
        f"/api/projects/{pid}/word/upload-version",
        files={"file": ("x.docx", b"PK\x03\x04", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    ).status_code == 403


# ----------------------------------------------------------------------
# Issue 9: LaTeX 取消编译权限与保留上一次成功 PDF
# ----------------------------------------------------------------------


def test_issue9_viewer_can_cancel_build_and_last_ok_pdf_preserved(on, tmp_path, monkeypatch):
    anon = TestClient(on.app)
    _register(anon, "owner@example.com", display_name="作者")
    _register(anon, "viewer@example.com", display_name="读者")
    owner = _login(on, "owner@example.com")
    viewer = _login(on, "viewer@example.com")

    pid = _create_latex_project(owner, title="取消编译保留PDF")
    r_add = owner.put(f"/api/projects/{pid}/members", json={"email": "viewer@example.com", "role": "viewer"})
    assert r_add.status_code in (200, 201), r_add.text

    # 先放一个历史成功构建（保留目标），并把 ARTIFACT_KEEP 调小为 1 验证取消不会把上次成功 PDF 裁剪掉
    proj_dir = tmp_path / "projects" / pid
    ok_bid = "20261203-090000-000000001"
    ok_dir = proj_dir / ".studio" / "latex-builds" / ok_bid
    ok_dir.mkdir(parents=True, exist_ok=True)
    _make_pdf(ok_dir / "main.pdf", pages=1)
    (ok_dir / "manifest.json").write_text(
        json.dumps({"build_id": ok_bid, "pid": pid, "engine": "pdflatex", "main": "main.tex", "status": "ok"}),
        encoding="utf-8",
    )
    monkeypatch.setattr("app.config.ARTIFACT_KEEP", 1)

    started = threading.Event()

    def fake_run(cmd, cwd, timeout_s, log_file=None, env=None, on_proc=None):
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=(os.name == "posix"),
        )
        if on_proc is not None:
            on_proc(proc)
        started.set()
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
            return -1
        return proc.returncode

    monkeypatch.setattr(latex_build.task_runner, "run_task", fake_run)
    results: list[dict] = []
    t = threading.Thread(target=lambda: results.append(latex_build.run_build(on.app.state.store, pid)))
    t.start()
    assert started.wait(15)

    # viewer 角色也能取消进行中的编译（与 /latex/build 权限对齐）
    r_cancel = viewer.post(f"/api/projects/{pid}/latex/builds/cancel")
    assert r_cancel.status_code == 200 and r_cancel.json()["ok"] is True
    t.join(20)
    assert not t.is_alive()
    assert results[0]["status"] == "canceled"
    assert results[0]["diagnostics"] == []

    # 上一次成功 PDF 仍然保留且可下载
    builds_info = owner.get(f"/api/projects/{pid}/latex/builds").json()
    assert builds_info["latest_ok_build_id"] == ok_bid
    assert owner.get(f"/api/projects/{pid}/latex/builds/{ok_bid}/artifacts/out.pdf").status_code == 200
