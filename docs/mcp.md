# 研稿（Paper Studio）原生 MCP Server 接入指南

研稿在后端直接内置了符合 [Model Context Protocol (MCP)](https://modelcontextprotocol.io) 的 **Streamable HTTP Server（`POST /api/mcp`）**，支持 Claude Code、Codex、Cursor 及自定义科研 Agent 安全读取论文工程、文献库、术语表、投稿体检报告，并以**严格人工审阅提案（Proposal-Only）**方式提交改写建议与行级批注。

---

## 核心安全红线（Proposal-Only Contract）

1. **绝不静默覆盖稿件**：所有外部 Agent 文本修改均通过 `paper_create_proposal` 写入待审阅队列（`origin="mcp"`, `status="pending"`），作者在工作台行内 Diff 面板显式点击采纳后才会写入 `.tex` 或 `.docx` 正文。
2. **令牌作用域隔离**：个人访问令牌（PAT，前缀 `ps_pat_`）**仅允许访问 `/api/mcp` 端点**，无法调用站点其他管理、账号或文件直写接口；且后端强制叠加项目级成员角色权限（`viewer` / `editor`）。
3. **凭据不留明文**：PAT 仅在签发响应中展示一次，服务端仅存储 SHA-256 摘要与脱敏前缀，支持按有效期自动过期或随时一键吊销。

---

## 协议与鉴权

| 项目 | 说明 |
| --- | --- |
| 端点地址 | `POST <你的研稿地址>/api/mcp`（例如 `http://127.0.0.1:8000/api/mcp` 或 `https://paper.example.edu/api/mcp`） |
| 传输协议 | JSON-RPC 2.0 over HTTP（MCP `protocolVersion: "2025-03-26"`） |
| 鉴权方式 | `Authorization: Bearer ps_pat_<32位十六进制>`（开启账号时未认证返回 `401`；亦兼容浏览器会话 Cookie） |
| 令牌权限范围 | `read`（只读查询与资源读取）、`propose`（提交修改提案、批注、维护术语表） |

### 签发与管理个人访问令牌（PAT）

最简单的方式是登录研稿后进入 **「账户设置（`#/account`）→ 个人访问令牌（PAT）」** 可视化创建与吊销。也支持通过已登录会话调用 REST API：

| 接口 | 说明 |
| --- | --- |
| `POST /api/tokens` | 请求体 `{"name": "claude-code", "expires_days": 90}`（`expires_days` 可选，1–3650 天），返回 `201` 及仅此一次展示的明文 `token.token` |
| `GET /api/tokens` | 列出当前账号所有 PAT 元数据（不含明文，仅脱敏前缀、创建时间、最近使用时间、过期/吊销状态） |
| `DELETE /api/tokens/{token_id}` | 立即吊销指定令牌；吊销后该令牌访问 `/api/mcp` 返回 `401` |

> **说明**：免注册体验账号（`PAPER_STUDIO_DEMO_MODE=on`）默认禁止签发或管理 PAT。

---

## 内置工具列表（11 项）

| 工具名 | 所需 Scope / 角色 | 能力说明 |
| --- | --- | --- |
| `paper_list_projects` | `read` / 已登录 | 列出当前账号可见的论文项目（ID、标题、格式） |
| `paper_list_files` | `read` / `viewer+` | 列出 LaTeX 论文工程源文件目录结构 |
| `paper_read_file` | `read` / `viewer+` | 读取 LaTeX 文本文件内容及最新 SHA 校验码（只读） |
| `paper_get_library` | `read` / `viewer+` | 获取项目文献库索引与 `citation_key` 列表（只读） |
| `paper_get_glossary` | `read` / `viewer+` | 获取项目术语表、数学符号规范与弃用别名表（只读） |
| `paper_get_rebuttal` | `read` / `viewer+` | 获取审稿意见拆条与回复信当前状态（只读） |
| `paper_run_preflight` | `read` / `viewer+` | 运行确定性投稿前检查（`latex-general` / `double-blind` / `submission-readiness`） |
| `paper_list_proposals` | `read` / `viewer+` | 列出论文待审阅或已处理的 AI / Agent 修改提案（只读） |
| `paper_create_proposal` | `propose` / `editor+` | 向指定文件提交待人工确认的修改提案（支持 `latex` / `word`、多种写作动作与插入模式，含敏感数值/公式/引用保护标记） |
| `paper_add_comment` | `propose` / `viewer+`（且允许批注） | 向论文指定文件与行号添加审阅批注（标记为 `source="ai"`） |
| `paper_upsert_glossary` | `propose` / `editor+` | 新增或更新项目术语表 / 符号规范条目 |

### 只读资源（Resources）

- `paper://projects` — 当前账号可访问的论文项目 JSON 清单
- `paper://project/{pid}/files/{rel}` — 指定项目内 LaTeX 源文件的纯文本内容（UTF-8）

---

## 客户端接入示例

### 1. 快速连通性测试（`curl`）

将 `https://paper.example.edu` 与 `ps_pat_xxx` 替换为你的实例地址和令牌：

```bash
curl -sS -X POST https://paper.example.edu/api/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ps_pat_your_token_here" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

正常返回包含 11 个 `paper_*` 工具定义的 JSON-RPC 响应。

### 2. Claude Code / 支持 Streamable HTTP 的 MCP 客户端

在客户端 MCP 配置中添加远程 HTTP 服务：

```json
{
  "mcpServers": {
    "paper-studio": {
      "type": "http",
      "url": "https://paper.example.edu/api/mcp",
      "headers": {
        "Authorization": "Bearer ps_pat_your_token_here"
      }
    }
  }
}
```

### 3. Codex CLI（`~/.codex/config.toml`）

```toml
[mcp_servers.paper_studio]
url = "https://paper.example.edu/api/mcp"
bearer_token_env_var = "PAPER_STUDIO_PAT"
```

启动前在终端导出环境变量 `export PAPER_STUDIO_PAT=ps_pat_your_token_here`，随后即可在对话中直接让 Agent 检查投稿就绪度、核对术语表或向 `main.tex` 提交行内待审阅润色提案。
