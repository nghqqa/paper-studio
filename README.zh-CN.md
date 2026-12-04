<div align="center">
  <img src="frontend/public/logo-mark.svg" alt="研稿 · Paper Studio" width="84" />
  <h1>研稿 · Paper Studio</h1>
  <p><strong>面向科研团队的开源自托管论文协作平台——原生 Word 期刊模板与 LaTeX 工程收进同一个项目</strong></p>
  <p>
    <a href="README.md"><strong>English</strong></a> ·
    <a href="https://paper.nghqqa.cn"><strong>官网入口</strong></a> ·
    <a href="docs/user-manual.md"><strong>用户手册</strong></a> ·
    <a href="https://paper.nghqqa.cn/#/changelog"><strong>更新日志</strong></a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#核心能力">核心能力</a> ·
    <a href="#私有化部署与定制服务">私有化定制</a> ·
    <a href="https://github.com/nghqqa/paper-studio/issues">问题反馈</a>
  </p>
  <p>
    <a href="https://github.com/nghqqa/paper-studio/actions/workflows/ci.yml"><img src="https://github.com/nghqqa/paper-studio/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-166534" alt="License: Apache-2.0" /></a>
    <a href="backend/pyproject.toml"><img src="https://img.shields.io/badge/Python-3.11%2B-3776AB" alt="Python 3.11+" /></a>
    <a href="frontend/package.json"><img src="https://img.shields.io/badge/React-19-149ECA" alt="React 19" /></a>
    <img src="https://img.shields.io/badge/Docker-私有自托管-2496ED" alt="Docker 自托管" />
  </p>
</div>

---

**研稿（Paper Studio）** 是一款面向高校课题组与科研团队的开源、可私有部署论文写作与审阅平台。同一篇论文的 **Word 原稿或 LaTeX 源码、PDF 预览、数学公式、文献库、科研图表、AI 修改提案、审稿意见与多轮回复信** 全部收敛在同一个项目中，数据留存在部署方自有服务器。

<p align="center">
  <img src="docs/assets/paper-studio-demo.gif" alt="研稿全流程演示：免注册体验 → LaTeX 实时编译 → 参考文献真实性核验 → AI 差异提案 → 双语 AI 使用披露声明" width="96%" />
</p>

<p align="center">
  <em>免注册在线体验：<a href="https://paper.nghqqa.cn"><strong>https://paper.nghqqa.cn</strong></a> → 点击 <strong>「免注册一键体验」</strong></em>
</p>

<p align="center">
  <img src="frontend/src/assets/lp/paper-latex.webp" alt="研稿 LaTeX 工作台" width="48%" />
  <img src="frontend/src/assets/lp/paper-word.webp" alt="研稿 Word 工作台" width="48%" />
</p>

<p align="center">
  <img src="docs/assets/citation-factcheck.webp" alt="基于 Crossref/OpenAlex/arXiv 的参考文献真实性核验" width="48%" />
  <img src="docs/assets/ai-disclosure.webp" alt="基于真实提案台账一键导出中英双语 AI 使用披露声明" width="48%" />
</p>

## 核心能力

### 1. 双模写作：原生 LaTeX + 原生 Word
- **LaTeX 工程工作台**：多文件 `.tex/.bib/.cls/.sty` 原样保留，CodeMirror 编辑 + 自动保存与编译（`pdfLaTeX` / `XeLaTeX` / `LuaLaTeX` + `biber`）+ 编译可中止 + 右侧实时 PDF 预览 + KaTeX 公式实时预览 + `\cite`/`\ref`/`\includegraphics`/术语悬停提示 + 行内编译诊断与 409 冲突对比合并 + 跨文件 `\input/\include` 大纲 + SyncTeX 双向定位 + `\cite`/`\ref` 补全 + 124 项符号面板 + 跨文件搜索（`Ctrl+Shift+F`）+ 项目级 Git 历史里程碑 + `latexdiff` 返修高亮 PDF 与返修包三件套 + 干净投稿源码打包 ZIP（去 `%` 注释保 `\%`/代码环境、附 `.bbl`、裁未引用图）+ GitHub/Gitea 推拉同步 + Word 双向导入导出（标准单栏 / 学位论文 / 中文信息学报双栏）。
- **Word 原生工作台（可选 `--profile word`）**：基于独立容器部署的 ONLYOFFICE Docs 社区版，保留原生分页、表格、页眉、分栏、评论与修订，支持版本里程碑命名、段落级 Diff 对比、非破坏式恢复与返修包 ZIP 导出，并内置三大插件：
  - **LaTeX 公式插件**：通过 LaTeX 插入与再次编辑原生 OMML 公式；公式末尾输入 `#(n)` 回车生成居中公式+右对齐编号（纯制表位排版，不插表格），支持继承光标字号、长公式编号另起一行与旧编号表格转换。
  - **文献与引文插件**：支持 GB/T 7714-2015、IEEE、Springer LNCS、ACM、Elsevier Vancouver 顺序编码样式，支持上标合并引用 `[1,2]`、按正文首现序一键重排与参考文献表重建。
  - **科研图表与方法图**：支持折线/柱状/散点/饼图/热力图/箱线图/雷达图/小提琴图/森林图/水平分组柱状图等 10 类数据图、多模态 Vision 截图识图还原 JSON 数据，以及 **Excalidraw 方法图**（持久化 `.excalidraw` 场景真源 + 高清 PNG 导出），一键插入/原位更新 Word 正文或发布至 LaTeX `figures/`。

### 2. 学术写作与团队协作闭环
- **AI 提案-确认安全契约、流式助手与原生 MCP Server**：AI 绝不静默改写作者正文。所有精读问答、中英互译、多轮微调（`refine`）、润色、改写与 LaTeX 编译错误修复均支持 SSE 流式输出并生成可审阅的差异提案，经人工采纳/编辑后采纳/拒绝/撤销，全程可追溯；内置基于真实文献库与全文摘录的 **Citation-Aware AI**，开放个人访问令牌（PAT）与 **原生 MCP Server（`POST /api/mcp`）**，支持机构配额、BYOK 及**中英双语 AI 使用披露声明**一键导出。
- **项目术语表、PDF 分栏阅读与参考文献核验**：内置项目级术语与符号规范（`Glossary & Notation`），支持从 `.tex` 自动提取缩略语/自定义宏、投稿体检一致性检查及编辑器补全；文献管理支持 **PDF 原文归档与文字层分栏阅读器**、跨项目个人共享文献库与常用 LaTeX 片段库、BibTeX/7714 导入、Zotero v2 私有库刷新以及一键**参考文献真实性核验**（Crossref/OpenAlex/arXiv 防幻觉）。
- **多轮 Rebuttal、外部审阅闭环与投稿截稿月历**：审稿意见拆条支持流式 AI 起草、批注一键转待办 Issue 或纳入回复信、多轮归档与多格式导出；上线投稿**截稿月历与 RFC 5545 `.ics` 导出**、编辑器顶栏轻量**协同在线头像**与公开审阅脱敏修订对比。
- **投稿前体检（Preflight）**：只读检查双语摘要与关键词、章节编号、模板占位残留、术语与缩略语一致性、未处理修订/批注、引用完整性与双盲匿名化。
- **权限角色、企业 OIDC 单点登录与便携整档**：`owner / editor / reviewer / viewer` 服务端强制鉴权；支持通用 **OIDC / OAuth 2.0 (PKCE) 单点登录**、**便携项目整档 `.zip` 导出导入**，以及签发有时效、可吊销的免登录导师公开审阅链接。
- **管理员模板库、系统诊断与数据健康热备**：内置 Apache-2.0 原创中文学术 Word 模板及 IEEE / ACL / ICLR / CVPR / NeurIPS / LNCS / Elsevier 等 LaTeX 种子模板；内置 **System Doctor**、**数据目录健康检查与 SQLite 一致性热备导出**；支持面板**中英双语界面切换**。
- **零门槛上手与免注册体验模式**：空首页一键加载「全功能演示论文」（预置 LaTeX + 真实 DOI 文献 + AI 提案台账 + 审稿回复）；支持可选开启 `PAPER_STUDIO_DEMO_MODE=on` 为官网提供免注册一键体验入口。

## 快速开始

首次安装建议先在本机编译一篇论文，再按需要开启 Word 或公网访问。[个人自托管指南](docs/deploy.md) 提供 Bash、Windows PowerShell、局域网与 HTTPS 配置，以及备份和恢复步骤。

1. 安装 Git、Docker 和 Docker Compose。v1.4.10 发布镜像支持 `linux/amd64`；在 Windows 上使用 Docker Desktop 的 Linux 容器模式。首次启动需要下载包含 TeX Live 的镜像。

   ```sh
   git clone --branch v1.4.10 --depth 1 https://github.com/nghqqa/paper-studio.git
   cd paper-studio
   cp .env.example .env
   ```

2. 打开根目录 `.env`，将 `PAPER_STUDIO_SECRET` 的占位值替换为自己生成的随机密钥（Bash 可运行 `openssl rand -hex 32`；[PowerShell 命令](docs/deploy.md#下载指定版本)）。密钥为空、纯空白、少于 32 个字符或仍是占位值时，应用会**拒绝启动**，这一步不能省略。**这些校验从 v1.4.10 开始生效，v1.4.9 镜像本身不校验。** 同一补丁起，公开版 Compose 可以只填旧变量名 `PATENT_STUDIO_SECRET`；公开版显式设置 `PAPER_STUDIO_AUTH=off` 可在无密钥的情况下单人使用（仅限可信本机）。修改以下已有行，使版本固定、首次注册仅对本机开放：

   ```dotenv
   PAPER_STUDIO_IMAGE=ghcr.io/nghqqa/paper-studio:1.4.10
   PAPER_PORT=127.0.0.1:8000
   PAPER_STUDIO_PUBLIC_ORIGIN=http://127.0.0.1:8000
   ```

3. 启动应用，等 `app` 显示 `healthy`：

   ```sh
   docker compose pull app
   docker compose up -d app
   docker compose ps
   ```

打开 [本机研稿](http://127.0.0.1:8000)，首个注册账号会成为管理员。新建 LaTeX 项目，选择 IEEE 模板，编译后下载 PDF，即可验证编辑环境。个人 AI 在「账户 → AI 接入」配置接口地址、API Key 和模型名。

| 接下来想做什么 | 操作入口 |
| --- | --- |
| 在线编辑 Word，或让同一局域网的同事访问 | [设置独立 Word 密钥、浏览器地址并验证保存](docs/deploy.md#本机或局域网-word) |
| Word 选项显示「暂不可用」或「检查中」 | [按应用实际配置的地址排查 ONLYOFFICE](docs/deploy.md#按应用实际配置的地址排查)。已配置但暂时离线时会自动重试，期间可先用 LaTeX |
| 用一个 HTTPS 域名开放给合作者 | [配置 Caddy、域名和回环绑定](docs/deploy.md#公网单域名-https) |
| 备份论文、换服务器或升级 | [停机备份并在新卷验证恢复](docs/deploy.md#备份恢复和升级) |
| 升级前确认会话密钥合格（校验从 v1.4.10 起生效；仍在用示例密钥的实例会拒绝启动；更换密钥后所有人需重新登录） | [自查命令与变量优先级](docs/deploy.md#会话密钥启动校验v1410) |
| 从源码构建或更换下载源 | [启动排障与本地构建](docs/deploy.md#常见启动问题) |

## 架构概览

- **后端**：FastAPI + SQLite (WAL) + `latexmk`（`-norc -no-shell-escape` + POSIX rlimit 沙箱）+ `pandoc` + `poppler-utils` + 项目级 Git 历史。
- **前端**：React 19 + Zustand + CodeMirror 6 + `pdf.js` + KaTeX + Excalidraw（按需懒加载）+ ONLYOFFICE 插件桥。
- **Word 服务（可选）**：独立 `onlyoffice/documentserver:10.0.0` 容器，通过短期 JWT 与签名回调交互。
- **数据备份**：论文、账号和 SQLite 保存在 `paper-data`（`/data`）。备份时同时保管 `.env` 和自定义配置。

## 已知边界

我们坚持诚实披露当前工程边界：

- **ONLYOFFICE 社区版限制**：以独立容器运行（AGPLv3），受上游社区版 **20 并发连接**上限约束；大团队可将 `PAPER_STUDIO_ONLYOFFICE_URL` 指向自采商业版 Document Server。
- **Word 引用与公式编号**：受限于 ONLYOFFICE 社区版未开放原生 Word 引文域与 SEQ 域，文献引用采用平台托管块配合一键按正文出现顺序重排与完整性校验闭环；公式编号采用制表位普通文本（支持长公式编号另起一行与旧编号表格转换，不含跨公式自动重编号）。
- **桌面 Word / WPS 版式保真**：仓库不分发受版权限制的商业中文字体；可在服务器 `./fonts` 目录挂载已授权字体，并在正式投稿前使用桌面 Word / WPS 核对最终分页。
- **LaTeX 并发编辑**：采用基于 `base_sha` 的乐观并发冲突保护，暂不支持类似 Overleaf 的多人实时光标同编同一 `.tex` 文件。

## 私有化部署与定制服务

研稿（Paper Studio）核心代码基于 **Apache-2.0** 协议永久开源免费。若贵校课题组、学院、医院科研科或研究院需要省心的落地与定制支持，我们提供以下商业化服务：

- **实验室 / 院系私有化部署**：内网/离线环境交付、HTTPS 反代与 ONLYOFFICE 调优、期刊授权字体配置与灾备备份方案。
- **校内系统集成**：统一身份认证（CAS / LDAP / OIDC）对接、校内大模型网关接入、院系级配额与审计策略定制。
- **专属模板与投稿规则定制**：学位论文 / 目标中文核心与英文顶会 Word & LaTeX 模板适配、专属投稿前检查规则集开发。

有私有化部署或定制化需求，请访问官网 **[https://paper.nghqqa.cn](https://paper.nghqqa.cn)**（页面底部提供直接联系方式），或在 **[GitHub Discussions](https://github.com/nghqqa/paper-studio/discussions)** 留言沟通。

## 开源许可与致谢

- 本项目源代码采用 **[Apache-2.0](LICENSE)** 许可协议。
- 本项目源自并演进自 Apache-2.0 开源项目 `wookat/patent-studio`，完整版权声明与第三方组件许可见 [NOTICE](NOTICE)。
- 独立部署的 ONLYOFFICE Docs 社区版采用 **AGPLv3**；内置 CSL 样式遵循 **CC BY-SA 3.0**；各 LaTeX 会议/期刊种子模板许可逐项记录于对应目录 `SOURCES.md`。
- 本工具仅提供写作、编译与合规检查辅助，不承诺论文录用，请遵循目标期刊/会议的 AI 披露规范。
