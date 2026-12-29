<div align="center">
  <img src="frontend/public/logo-mark.svg" alt="Paper Studio" width="84" />
  <h1>Paper Studio (研稿)</h1>
  <p><strong>Self-hosted collaborative academic writing platform for research teams — native Word &amp; LaTeX in one workspace.</strong></p>
  <p>
    <a href="README.zh-CN.md"><strong>中文文档</strong></a> ·
    <a href="https://paper.nghqqa.cn"><strong>Website</strong></a> ·
    <a href="docs/user-manual.md"><strong>User Manual</strong></a> ·
    <a href="https://paper.nghqqa.cn/#/changelog"><strong>Changelog</strong></a> ·
    <a href="https://paper.nghqqa.cn/llms.txt"><strong>llms.txt</strong></a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#key-features">Features</a> ·
    <a href="#commercial-support--custom-deployment">Custom Support</a> ·
    <a href="https://github.com/nghqqa/paper-studio/issues">Issues</a>
  </p>
  <p>
    <a href="https://github.com/nghqqa/paper-studio/actions/workflows/ci.yml"><img src="https://github.com/nghqqa/paper-studio/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-166534" alt="License: Apache-2.0" /></a>
    <a href="backend/pyproject.toml"><img src="https://img.shields.io/badge/Python-3.11%2B-3776AB" alt="Python 3.11+" /></a>
    <a href="frontend/package.json"><img src="https://img.shields.io/badge/React-19-149ECA" alt="React 19" /></a>
    <img src="https://img.shields.io/badge/Docker-Self--Hosted-2496ED" alt="Self-Hosted Docker" />
    <a href="https://www.tensorblock.co/mcp/servers/github-nghqqa-paper-studio-54e21244"><img src="https://mcp-index.tensorblock.co/v1/servers/github-nghqqa-paper-studio-54e21244/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
  </p>
</div>

---

**Paper Studio (研稿)** is an open-source, self-hosted paper writing and review platform built for research labs and academic teams. Instead of splitting manuscripts across Overleaf, local Word files, chat threads, and scattered BibTeX libraries, Paper Studio brings **real-time collaborative LaTeX (Yjs CRDT + Track Changes)**, **native Word (`.docx`) journal templates**, **inline AI diff proposals & 7-publisher AI Card disclosure**, **screenshot-to-LaTeX**, **reference fact-checking**, **scientific figures**, **publication preflight checks**, and **multi-round rebuttal management** into one unified project.

<p align="center">
  <img src="docs/assets/paper-studio-demo.gif" alt="Paper Studio Workflow Demo: Passwordless Demo → LaTeX & Live PDF → Citation Fact-Check → AI Diff Proposal → Bilingual AI Usage Disclosure" width="96%" />
</p>

<p align="center">
  <em>Interactive live demo (no sign-up required): <a href="https://paper.nghqqa.cn"><strong>https://paper.nghqqa.cn</strong></a> → click <strong>免注册一键体验</strong></em>
</p>

<p align="center">
  <img src="frontend/src/assets/lp/paper-latex.webp" alt="Paper Studio LaTeX Workbench" width="48%" />
  <img src="frontend/src/assets/lp/paper-word.webp" alt="Paper Studio Word Workbench" width="48%" />
</p>

<p align="center">
  <img src="docs/assets/citation-factcheck.webp" alt="Citation Fact-Checking against Crossref / OpenAlex / arXiv" width="48%" />
  <img src="docs/assets/ai-disclosure.webp" alt="Bilingual AI Usage Disclosure Export" width="48%" />
</p>

## Key Features

### Dual-Mode Authoring: Real-Time LaTeX + Native Word
- **Native LaTeX Projects with Real-Time Yjs Collaboration & Track Changes (v1.6.0)**: Multi-file `.tex`/`.bib`/`.cls`/`.sty` workspace with CodeMirror 6, **Yjs / `pycrdt` CRDT real-time co-editing** (live colored cursors, isolated per-user Ctrl+Z undo stacks, CSWSH Origin protection, and automatic HTTP fallback), **human Track Changes (Suggesting Mode)** with IME-friendly sentence drafting and pure-deletion inline diffs, **screenshot-to-LaTeX** (equations with live KaTeX preview & `booktabs` tables) + zero-latency Excel/Word/HTML table paste, sandboxed `latexmk` (`pdfLaTeX` / `XeLaTeX` / `LuaLaTeX` + `biber`, `openin_any=p`/`openout_any=p`/`shell_escape=f`), cancellable builds, live PDF preview, SyncTeX bidirectional jump, `\cite`/`\ref`/`\includegraphics`/glossary hover previews, inline compile diagnostics, 124-symbol palette, cross-file search (`Ctrl+Shift+F`), per-project Git history & milestones, `latexdiff` highlighted PDF + 3-in-1 revision kit, clean submission ZIP packager, GitHub/Gitea push-pull sync, and LaTeX-to-Word export (`academic` / `thesis` / `jcip`).
- **Native Word (`.docx`) Projects**: Powered by self-hosted ONLYOFFICE Docs CE (`--profile word`). Keeps native pagination, tables, headers, columns, comments, and tracked changes, with version milestones, paragraph-level diff, non-destructive restore, and revision kit ZIP export. Ships with built-in plugins for:
  - **LaTeX Equation Plugin**: Insert & re-edit native OMML equations from LaTeX, plus `#(n)` centered-equation / right-aligned numbering via tab stops (no layout tables).
  - **Reference & Citation Plugin**: GB/T 7714-2015, IEEE, Springer LNCS, ACM, and Elsevier Vancouver styles; superscript citations and one-click bibliography rebuild / first-appearance renumbering.
  - **Scientific Figure Plugin**: Generate 10 publication chart types (`line`, `bar`, `scatter`, `pie`, `heatmap`, `boxplot`, `radar`, `violin`, `forest`, `grouped_bar`), reconstruct chart JSON from screenshots via **Vision OCR**, or draw method diagrams in **Excalidraw** (`.excalidraw` scene persisted + high-DPI PNG/PDF/SVG export) and insert/update directly in Word or publish into LaTeX `figures/`.

### Inline AI Collaboration, Compliance & Review Workflow
- **Inline AI Diff, Floating Toolbar, `/` Slash Commands & Native MCP Server**: AI never silently overwrites manuscript source. Pending edits render directly inside LaTeX as red/green inline diffs (`Tab` / `Alt+Y` accept, `Alt+N` reject, inline refine, mandatory two-step confirmation for protected numbers/equations/citations/labels), paired with a selection floating toolbar, `/` Slash Commands (`/rewrite`, `/write`, `/cite`, `/table`, `/math`, `/fix`), **Citation-Aware AI** grounded in project references + PDF excerpts, Personal Access Tokens (PAT), and a native **MCP Server (`POST /api/mcp`)**.
- **7-Publisher AI Usage Disclosure & AI Card JSON**: Export auditable AI usage statements tailored for **IEEE, ACM, Elsevier, Springer, NeurIPS, Chinese theses, and generic venues** in Markdown, LaTeX, or `ai-cards.org`-style JSON (`paper-studio/ai-usage-card@1`). Human Track Changes suggestions (`origin="human"`) are strictly excluded from AI ledgers.
- **Publication-Grade Preflight & Pre-Submission Simulated Peer Review**: Deterministic checks for ethics/COI/funding/data statements, bidirectional figure/table cross-references, abstract/keyword limits, reference health, Chinese journals (`jcip-preflight`, `cn-general`), double-blind anonymization, and glossary consistency — each with inline **Generate AI Fix Proposal** buttons. Run **AI Simulated Peer Review** (`simulated: true`) before submission and promote selected critiques into multi-round Rebuttal items or LaTeX Issues.
- **Project Glossary, PDF Split Reader & Citation Fact-Checking**: Enforce terminology & math notation rules across LaTeX/Word (`Glossary & Notation`), archive reference PDFs with a side-by-side reader, reuse references & snippets across projects, and fact-check citations against Crossref/OpenAlex/arXiv and Zotero v2.
- **Role-Based Access, OIDC SSO, Portable Archives & Bilingual UI**: Server-enforced `owner / editor / reviewer / viewer` ACLs, optional **OIDC / OAuth 2.0 (PKCE) SSO**, **portable project archive `.zip` export/import**, scoped guest review links, SMTP email notifications, System Doctor + SQLite hot backups, Simplified Chinese / English UI switching, and one-click **Showcase Demo Paper** (`PAPER_STUDIO_DEMO_MODE=on`).

## How Paper Studio Compares

| Capability | Paper Studio (v1.7.0) | Overleaf (Cloud / CE) | Local Word / WPS + Tools |
| :--- | :--- | :--- | :--- |
| **Self-Hosted & License** | Docker Compose (**Apache-2.0**); data stays on your server | SaaS or AGPLv3 Community Edition | Local files synced via chat/email |
| **Authoring Formats** | **Native LaTeX + Native Word (`.docx`)** in one workspace | LaTeX only | Word only |
| **Real-Time Co-Editing & Track Changes** | **Built-in Yjs CRDT + free Human Track Changes** (LaTeX) + ONLYOFFICE (Word) | Track Changes is a paid Cloud tier | Requires cloud office accounts |
| **AI Editing & Publisher Disclosure** | **Inline Proposal-Only Diff** + protected-value checks + **7 publisher AI Cards** | Basic write assist, no AI Card ledger | Unaudited copy-paste from chatbots |
| **Citations, Figures & Rebuttal** | Fact-check (Crossref/OpenAlex/arXiv), 10 charts + Excalidraw, Preflight, Simulated Review & Rebuttal | Compile & reference sync only | Scattered third-party add-ins |
| **External Agent Protocol** | Native **MCP Server (`POST /api/mcp`)** with PAT scopes | None | None |

## Quick Start

### Run your first LaTeX project

Use Git, Docker and Docker Compose with Linux containers. The v1.7.0 application image is published for `linux/amd64` and has been tested on x86-64 Windows with Docker Desktop. Native ARM images are unavailable for this release. Allow time to download the bundled TeX Live toolchain.

1. Start in a new directory. Keep the existing `.env` when upgrading an installed instance.

   ```sh
   git clone --branch v1.7.0 --depth 1 https://github.com/nghqqa/paper-studio.git
   cd paper-studio
   cp .env.example .env
   ```

2. In `.env`, replace the `PAPER_STUDIO_SECRET` placeholder with a new random secret. Use `openssl rand -hex 32` in Bash or the [PowerShell equivalent](docs/deploy.md#下载指定版本). Accounts are on by default, and the app **refuses to start** with an empty, whitespace-only, under-32-character or placeholder secret (enforced since v1.4.10), so this step cannot be skipped. Setting `PAPER_STUDIO_AUTH=off` starts a single-user instance without a secret (trusted local machines only). Edit these existing settings to pin the release and keep first-time registration local:

   ```dotenv
   PAPER_STUDIO_IMAGE=ghcr.io/nghqqa/paper-studio:1.7.0
   PAPER_PORT=127.0.0.1:8000
   PAPER_STUDIO_PUBLIC_ORIGIN=http://127.0.0.1:8000
   ```

3. Start the application and wait for `app` to show `healthy`.

   ```sh
   docker compose pull app
   docker compose up -d app
   docker compose ps
   ```

Open [your local workspace](http://127.0.0.1:8000) and register the first account to become the administrator. Create an IEEE LaTeX project, compile it and download the PDF. To use the AI assistant, enter your provider's base URL, API key and model ID in **Account → AI provider**.

### Add Word or share your instance

- **Local Word editing.** Generate a second random secret for `ONLYOFFICE_JWT_SECRET`. In `.env`, uncomment `COMPOSE_PROFILES=word`, set `ONLYOFFICE_BIND=127.0.0.1` and run `docker compose up -d`. Wait for both services to become healthy. Open [the application metadata](http://127.0.0.1:8000/api/meta), check that `word_editor_ready` is true, then save and reopen a Word document. If the new-project window shows Word as *temporarily unavailable*, the service is configured but not reachable yet: the window retries on its own and LaTeX stays available. For *not configured*, check the JWT secret and service URLs. For *turned off*, set `PAPER_STUDIO_WORD_EDITOR=on` and recreate the app container. [LAN addresses and fonts](docs/deploy.md#本机或局域网-word) · [Troubleshooting by the configured probe address](docs/deploy.md#按应用实际配置的地址排查)
- **Public HTTPS.** Register your administrator before opening the site. Set the public origin, browser-facing Word URL and secure cookie setting, keep the application and Word ports bound to loopback, and add the Caddy Compose file. [Single-domain configuration](docs/deploy.md#公网单域名-https)
- **Upgrades and migration.** Preserve `.env` alongside a stopped backup of the application volume. Verify the backup by signing in to a separate restored instance and downloading a previous PDF. Before upgrading an instance that still uses the example secret, replace it first: from v1.4.10 the app refuses to start with a placeholder or weak secret, and **rotating the secret signs everyone out**. [Check your secret and the upgrade steps](docs/deploy.md#会话密钥启动校验v1410) · [Backup, restore and upgrade commands](docs/deploy.md#备份恢复和升级)
- **Local builds.** Set a local image name in `.env`, run `docker compose build app`, then `docker compose up -d --no-build --pull never app`. [Build mirrors and troubleshooting](docs/deploy.md#常见启动问题)

## Architecture

- **Backend**: FastAPI + `pycrdt` / `pycrdt-websocket` (Yjs CRDT rooms) + SQLite (WAL, `foreign_keys=ON`) + `latexmk` (sandboxed with `openin_any=p`/`openout_any=p`/`shell_escape=f`, `-norc -no-shell-escape`, and POSIX rlimits) + `pandoc` + `poppler-utils` + per-project Git history.
- **Frontend**: React 19 + Zustand + CodeMirror 6 + `yjs` / `y-codemirror.next` + `pdf.js` + KaTeX + Excalidraw (lazy-loaded) + ONLYOFFICE Docs JS bridge.
- **Word Engine (Optional)**: Separate `onlyoffice/documentserver:10.0.0` container authenticated with short-lived JWTs.
- **Persistence**: The `paper-data` volume mounted at `/data` holds projects, templates and SQLite. Store backups separately with the matching `.env` and deployment configuration.

## Honest Boundaries

We prefer being transparent about current technical boundaries:

- **ONLYOFFICE Community Edition**: Runs as an independent container under AGPLv3 and enforces upstream's 20-concurrent-connection limit. For larger institutions, point `PAPER_STUDIO_ONLYOFFICE_URL` to a licensed Document Server.
- **Word Citations & Equation Numbering**: Because ONLYOFFICE CE does not expose native Word citation/SEQ fields, citations use platform-managed blocks with one-click first-appearance renumbering and integrity verification, while equation numbers use tab-aligned plain text (with next-line wrap and legacy table migration, without automatic renumbering across equations).
- **Desktop Word / WPS Fidelity**: Paper Studio preserves font names in `.docx` without redistributing commercial fonts. Mount licensed fonts into `./fonts` on the server and verify final pagination in desktop Word/WPS before submission.
- **LaTeX Real-Time Collaboration Scale**: Real-time Yjs CRDT co-editing (`PAPER_STUDIO_COLLAB_WS=on`, default 20 peers/room) runs in-process with automatic fallback to `base_sha` HTTP optimistic locking when WebSockets are blocked or disabled. For multi-worker horizontal scaling behind a load balancer, pin WebSocket sessions by project/path or disable `PAPER_STUDIO_COLLAB_WS`.
- **LuaLaTeX in Multi-Tenant Mode**: `lualatex` is disabled by default when `PAPER_STUDIO_AUTH=on` for strict TeX sandbox defense (opt in via `PAPER_STUDIO_ALLOW_LUALATEX=on`).
- **UI Language**: Lightweight Simplified Chinese / English UI switching is built in (along with bilingual AI Usage Disclosure export), while some detailed tooltips and Chinese journal-specific preflight guidance remain Chinese-first.

## Commercial Support & Custom Deployment

Paper Studio is free and open-source under **Apache-2.0**. For universities, research labs, hospitals, or institutes that need dedicated assistance, we also offer commercial support:

- **Private / Air-Gapped Deployment**: On-premise installation, HTTPS/reverse-proxy tuning, font setup, and backup drills.
- **Institutional Integration**: Campus SSO (CAS / LDAP / OIDC), custom AI gateway routing, and role/audit policy tailoring.
- **Custom Journal & Thesis Templates**: Verified Word (`.docx`) and LaTeX template packs + venue-specific preflight rulesets.

Visit our official site at **[paper.nghqqa.cn](https://paper.nghqqa.cn)** (contact details listed in the footer) or open a thread in **[GitHub Discussions](https://github.com/nghqqa/paper-studio/discussions)**.

## License & Acknowledgments

- **Paper Studio** source code is licensed under the **[Apache License 2.0](LICENSE)**.
- Built upon and evolved from the Apache-2.0 open-source foundation of `wookat/patent-studio` (see [NOTICE](NOTICE) for full copyright attribution and third-party notices).
- **ONLYOFFICE Docs CE** is deployed as an external independent container under **AGPLv3**; **CSL styles** are distributed under **CC BY-SA 3.0**; bundled LaTeX seeds retain their original `SOURCES.md` licenses (LPPL / official venue terms).
- **AI Safety Commitment**: Paper Studio is a writing and review assistant. It does not guarantee acceptance and never silently overwrites manuscript content without explicit human confirmation.
