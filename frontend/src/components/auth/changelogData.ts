import type { BadgeTone } from '@/components/ui/badge'

export type ChangeCategory = 'feature' | 'improvement' | 'fix'

export interface ChangeItem {
  category: ChangeCategory
  text: string
  textEn?: string
}

export interface ReleaseEntry {
  id: string
  version: string
  date: string
  title: string
  titleEn?: string
  summary: string
  summaryEn?: string
  badge?: string
  badgeEn?: string
  changes: ChangeItem[]
}

export const CHANGE_CATEGORY_META: Record<ChangeCategory, { label: string; labelEn: string; tone: BadgeTone }> = {
  feature: { label: '新功能', labelEn: 'Feature', tone: 'brand' },
  improvement: { label: '体验优化', labelEn: 'Improvement', tone: 'info' },
  fix: { label: '问题修复', labelEn: 'Fix', tone: 'ok' },
}

export const LATEST_RELEASE_VERSION = 'v1.7.0'

/**
 * 面向科研用户的版本演进记录（按发布时间倒序）。
 */
export const CHANGELOG_RELEASES: ReleaseEntry[] = [
  {
    id: 'v1.7.0',
    version: 'v1.7.0',
    date: '2026-12-29',
    title: '全栈科研可靠性加固、学术合规预设、防幻觉引文门禁与全链路写作体验升级',
    titleEn: 'Full-Stack Researcher Reliability Hardening, Venue Preflight Presets, Citation Hallucination Gate & Workflow Upgrades',
    summary: '面向科研人员真实写作与投稿全链路开展深度审计与升级：修复 33 组涵盖 Yjs 实时协同、文献库/Word 引文、干净投稿打包、双盲体检、Rebuttal 与权限隔离的核心缺陷，并推出顶会合规预设、AI 幻觉引文拦截、矢量方法图发布、净字数分节统计、跨文件替换/定义跳转、Rebuttal 预算与快照 Diff 起草、任意两里程碑对比及多里程碑截稿日历。',
    summaryEn: 'Comprehensive researcher-perspective hardening and workflow upgrade: resolved 33 verified bugs across Yjs real-time collaboration, bibliography/Word citations, submission packaging, double-blind preflight, Rebuttal, and access control, while shipping venue compliance presets, unknown-citation AI hallucination gating, vector diagram publishing, net section word counts, cross-file replace & go-to-definition, Rebuttal budget & snapshot diff drafting, any-two-milestone latexdiff, and multi-milestone AoE deadlines.',
    badge: '最新',
    badgeEn: 'Latest',
    changes: [
      {
        category: 'feature',
        text: '学术合规与防幻觉升级：新增 NeurIPS / ICLR / CVPR / ACL / IEEE / JCIP 等 8 套顶会期刊合规预设与双盲 PDF 元数据实检；投稿体检联动编译日志 Overfull 告警与文献核验结果；论文助手突破 30 篇限制支持全量搜索与自动匹配相关文献，并在生成提案时自动拦截未入库的疑似 AI 幻觉引文（unknown_citations）。',
        textEn: 'Academic compliance & hallucination gating: added 8 venue preflight presets (NeurIPS, ICLR, CVPR, ACL, IEEE, JCIP), double-blind PDF metadata inspection, build-log Overfull and citation-verification integration, full-library search & auto-matching in the AI assistant, and red-flag gating for unknown/hallucinated citations.',
      },
      {
        category: 'feature',
        text: 'LaTeX 与图表闭环增强：编译支持错误/警告/溢出三级诊断徽标与波浪线分层；新增净字数分节统计浮层、支持正则/注释过滤的跨文件查找替换与 Ctrl+Click 定义跳转；Excalidraw 方法图支持矢量 SVG/PDF 发布至 LaTeX，数据图新增 IEEE/ACM 单双栏预设，文件树支持图片删除/改名并联动更新 \\includegraphics。',
        textEn: 'LaTeX & publication-grade figures: 3-level error/warning/badbox compiler diagnostics UI, net per-section word-count breakdown, enhanced cross-file find/replace and Ctrl+Click go-to-definition, vector SVG/PDF Excalidraw diagram publishing, journal single/double-column chart presets, and image delete/rename with \\includegraphics syncing.',
      },
      {
        category: 'feature',
        text: '文献、Rebuttal、审阅与截稿全面进阶：PDF 导入自动暂存并一键归档附件、支持 BibTeX 安全转义/缩写保护、状态筛选胶囊、阅读笔记标签与一键改 Key 联动 \\cite；Rebuttal 新增篇幅预算条与快照 Diff 联动起草；支持任意两里程碑 latexdiff、公开审阅 Diff 切换与划词批注、Abstract/Rebuttal/Camera-Ready 多里程碑 AoE 截稿、Word 脏态自动保存重排与一键克隆项目。',
        textEn: 'Bibliography, Rebuttal, review & deadlines: auto-attach PDFs on import, safe BibTeX escaping & acronym protection, citation status filters, tags/notes, and Key rename syncing \\cite; Rebuttal budget tracking & snapshot-diff drafting; any-two-milestone latexdiff, public review diff PDF & text-selection comments, multi-milestone AoE deadlines, auto-save Word renumbering with uncited pruning, and one-click project cloning.',
      },
      {
        category: 'fix',
        text: '稳定性与安全全面加固：修复 Yjs 断连重连保活/并发刷盘锁/全链路导出前刷盘、PDF 建条保留全量元数据、Word ACM 顺序制引文对齐与 LNCS 编号匹配、jcip 导出编号比对、双盲漏检与假 DOI 漏报、干净投稿包保护 URL/剥离 comment 环境、图表库隔离至 .studio/figures/ 以及多项下载/角色/归档与 MCP 协议边界问题。',
        textEn: 'Deep stability & security hardening: fixed Yjs reconnect retention, serialized disk flush locking and pre-export flushing, PDF import metadata preservation, Word ACM/LNCS citation alignment, jcip numbering verification, double-blind and fake-DOI detection, clean submission URL/comment handling, .studio/figures/ isolation, download/ACL/archive guards, and MCP protocol compliance.',
      },
    ],
  },
  {
    id: 'v1.6.3',
    version: 'v1.6.3',
    date: '2026-12-26',
    title: '课题组私有化独立部署增强、双端字体挂载与完整开源手册升级',
    titleEn: 'Lab Self-Hosting Hardening, Dual-Engine Custom Fonts & Updated Open-Source Manuals',
    summary: '完善高校课题组私有部署全链路：Compose 直接透传全部团队治理与集成变量、./fonts 自定义授权字体同时赋能 Word 与 XeLaTeX、新增 Nginx 单域名反代模板，并同步升级部署指南、原生 MCP Server 指南与在线用户手册至 v1.6.3。',
    summaryEn: 'Streamlined independent lab self-hosting: Docker Compose now passes through all team governance and integration env vars directly, ./fonts licensed fonts are indexed for both Word and XeLaTeX, added a single-origin Nginx reverse-proxy template, and refreshed deployment, MCP Server, and user manuals to v1.6.3.',
    changes: [
      {
        category: 'feature',
        text: 'Docker Compose 补全团队级环境变量直通（注册邀请码与校内邮箱域名白名单、LuaLaTeX 与 Yjs 开关、全组 AI 兜底、SMTP 邮件与 OIDC 单点登录，无需手写额外 override 文件），并为 app 容器增加 ./fonts 自定义字体只读挂载与启动自动 fc-cache 索引。',
        textEn: 'Expanded docker-compose.yml env passthrough for lab registration policies, LuaLaTeX/Yjs toggles, shared AI fallback, SMTP notifications, and direct OIDC SSO, plus read-only ./fonts mounting with automatic fc-cache indexing on app startup for XeLaTeX.',
      },
      {
        category: 'improvement',
        text: '升级自托管指南（docs/deploy.md）至课题组独立部署标准，补齐硬件/并发调优表、校园网单端口反代、离线机房镜像导入/导出命令，并新增 Nginx 单域名反代示例（含 WebSocket 与 SSE 零缓冲配置）。',
        textEn: 'Upgraded docs/deploy.md for research lab deployments with hardware/concurrency sizing, single-port LAN proxy setup, air-gapped docker save/load instructions, and a single-origin Nginx proxy example supporting WebSockets and unbuffered SSE.',
      },
      {
        category: 'improvement',
        text: '重写原生 MCP Server 接入指南（docs/mcp.md）并同步在线用户手册（#/manual）与 docs/user-manual.md 至 v1.6.3 全量能力（Yjs 实时协同、人工建议模式、行内 AI Diff、7 出版商 AI Card 与模拟评审）。',
        textEn: 'Rewrote the native MCP Server guide (docs/mcp.md) to match POST /api/mcp and ps_pat_ tokens, and synced both #/manual and docs/user-manual.md with v1.6.3 features.',
      },
    ],
  },
  {
    id: 'v1.6.2',
    version: 'v1.6.2',
    date: '2026-12-25',
    title: '官网 SEO / GEO 元数据升级、llms.txt 与全平台图标适配',
    titleEn: 'SEO & GEO Metadata Upgrade, llms.txt Support, and iOS Home Screen Icon',
    summary: '全面更新官网与开源文档至最新实时协同与合规披露能力，新增面向 AI 搜索引擎的 llms.txt / llms-full.txt、结构化主 DOM 摘要与 180×180 PNG iOS 主屏图标，并加固前端异步测试稳定性。',
    summaryEn: 'Aligned public metadata and bilingual documentation with real-time LaTeX collaboration and compliance features, added llms.txt / llms-full.txt for AI search engines, improved static DOM semantics and iOS PNG touch icons, and hardened async frontend test stability.',
    changes: [
      {
        category: 'improvement',
        text: '新增 /llms.txt 与 /llms-full.txt 标准化说明文档，升级页面 SoftwareApplication / FAQPage 结构化数据、主 DOM 静态标题摘要与爬虫索引策略，方便搜索引擎与 AI 助手准确检索研稿能力。',
        textEn: 'Added /llms.txt and /llms-full.txt references and upgraded SoftwareApplication / FAQPage JSON-LD, static main-DOM summary semantics, and crawler directives for search and AI engines.',
      },
      {
        category: 'improvement',
        text: '新增 180×180 PNG 格式 apple-touch-icon 适配 iOS Safari 主屏幕图标，并同步刷新中英双语 README、官网落地页能力卡片与场景对比说明。',
        textEn: 'Added a 180x180 PNG apple-touch-icon for iOS Safari home screens and refreshed bilingual READMEs, landing page feature highlights, and workflow comparisons.',
      },
      {
        category: 'fix',
        text: '加固提案面板模式切换单测在异步摘要计算下的等待时序，消除高并发 CI 环境偶发波动。',
        textEn: 'Hardened proposal panel mode-switch test assertions around async WebCrypto hashing to eliminate CI timing flakes.',
      },
    ],
  },
  {
    id: 'v1.6.0',
    version: 'v1.6.0',
    date: '2026-12-25',
    title: 'LaTeX 多人实时协同编辑（Yjs CRDT）与人工建议模式（Track Changes）',
    titleEn: 'Real-Time Collaborative LaTeX Editing (Yjs CRDT) & Human Track Changes Mode',
    summary: '多作者可同时打开同一篇 LaTeX 源码实时同步编辑，支持多色远程光标、独立个人撤销栈与断连自动降级；新增人工「建议模式（Track Changes）」，审阅者与导师可安全提交结构化增删改建议，并在 AI 使用披露台账中与 AI 建议彻底隔离。',
    summaryEn: 'Coauthors can edit the same LaTeX source file simultaneously with Yjs CRDT synchronization, live colored cursors, per-user undo stacks, and seamless HTTP fallback. A new Track Changes suggesting mode lets advisors and reviewers submit structured human edits that stay strictly excluded from AI usage disclosure ledgers.',
    changes: [
      {
        category: 'feature',
        text: 'LaTeX 毫秒级多人实时协同：基于 Yjs / pycrdt 构建文件级 WebSocket 实时协作房间，支持多色协作者姓名光标、个人独立 Ctrl+Z 撤销栈（互不误撤他人修改）、服务端自动防抖落盘与版本历史快照，以及 REST 保存、Git 拉取与历史恢复双向增量同步；网络受限或关闭开关时平滑降级回既有版本校验保存。',
        textEn: 'Real-time multi-user LaTeX collaboration: file-scoped Yjs / pycrdt WebSocket rooms with live colored collaborator cursors, isolated per-user Ctrl+Z undo stacks, debounced atomic persistence with history snapshots, and bidirectional incremental sync for REST saves, Git pulls, and history restores, with graceful fallback to optimistic-lock HTTP saving.',
      },
      {
        category: 'feature',
        text: '人工建议模式（Track Changes）：顶栏新增「编辑模式 ⇄ 建议模式」开关（审阅者默认锁定建议模式），粘贴与选区删除直接生成单条结构化修订建议，键盘输入唤起支持完整中文输入法的整句建议草稿条；行内 Inline Diff 支持增、改、纯删三种对比视图与「人工建议」专属标识。',
        textEn: 'Human Track Changes suggesting mode: toggle between Editing and Suggesting in the LaTeX top bar (locked on for reviewers). Pastes and selection deletions create structured suggestions directly, while typing opens an IME-friendly sentence draft bar. Inline Diff renders insertions, replacements, and pure deletions with a dedicated human-suggestion badge.',
      },
      {
        category: 'improvement',
        text: '严格安全隔离与 AI 合规边界：WebSocket 握手强制同源校验防跨站劫持，服务端强制拦截只读/审阅角色写帧，文件重命名/删除与项目删除自动驱逐活动房间；人工建议（origin="human"）在所有出版商 AI 使用披露模板与 AI Card JSON 中严格零计入。',
        textEn: 'Security isolation and AI disclosure separation: WebSocket handshakes enforce same-origin checks against CSWSH, the server drops write frames from viewer/reviewer roles, file rename/delete and project deletion evict active rooms immediately, and human suggestions are strictly excluded from all AI disclosure templates and AI Card JSON exports.',
      },
    ],
  },
  {
    id: 'v1.5.0',
    version: 'v1.5.0',
    date: '2026-12-25',
    title: 'LaTeX 行内 AI 协作、截图转公式/三线表与投稿合规返修闭环',
    titleEn: 'Inline AI Diff & Slash Commands in LaTeX, Vision-to-LaTeX, and Submission Compliance Suite',
    summary: 'AI 修改建议直接以红删绿增的行内对比嵌入 LaTeX 源码，并带来选区悬浮微条与 / 快捷命令；支持公式与三线表截图识别及网页/Excel 表格直粘转换；补齐投稿就绪度体检、7 大出版商 AI 使用披露卡片与模拟同行评审预演。',
    summaryEn: 'Review AI edits inline inside the LaTeX editor with selection toolbars and / slash commands; convert formula or table screenshots and pasted spreadsheets directly into booktabs LaTeX; and run publication-grade preflight checks, 7 publisher AI disclosure cards, and pre-submission peer review simulations.',
    changes: [
      {
        category: 'feature',
        text: 'LaTeX 行内 Inline Diff 与快捷协作：待审 AI 提案直接在源码位置展示红删绿增对比，支持 Tab / Alt+Y 采纳、Alt+N 拒绝与行内微调，涉及数值、公式或引用改动时仍需二次确认；拖选正文自动浮出快捷工具条，行首或空白后输入 / 可唤起 /rewrite、/write、/cite、/table、/math 与 /fix 命令。',
        textEn: 'Inline AI Diff and quick actions in LaTeX: pending proposals render directly in source with Tab / Alt+Y accept, Alt+N reject, and inline refine while keeping two-step confirmation for protected numbers, equations, and citations. Selecting text reveals a floating toolbar, and typing / opens /rewrite, /write, /cite, /table, /math, and /fix commands.',
      },
      {
        category: 'feature',
        text: '多模态截图识图与富表格直粘：粘贴图片弹窗新增「识别为公式」与「识别为三线表」模式，公式支持实时 KaTeX 渲染预览与缺包提醒；从 Excel、Word 或网页直接复制表格粘贴进编辑器，本地零延迟一键转为规范 booktabs 三线表。',
        textEn: 'Multimodal screenshot-to-LaTeX and rich table paste: the paste dialog now recognizes screenshots as equations (with live KaTeX preview and package hints) or booktabs tables, and pasting tables from Excel, Word, or web pages converts them locally into clean booktabs LaTeX.',
      },
      {
        category: 'feature',
        text: '投稿合规与模拟审稿闭环：LaTeX 与 Word 投稿就绪度体检新增伦理/利益冲突/基金/数据可用性声明、图表正文双向呼应、摘要关键词规范与文献健康度检测，告警支持一键发起 AI 修复提案；AI 使用披露支持 IEEE、ACM、Elsevier、Springer、NeurIPS、中文学位论文等 7 套模板及 AI Card JSON 导出；回复信面板新增投稿前模拟同行评审并可勾选导入待办。',
        textEn: 'Submission compliance and simulated peer review: preflight checks for LaTeX and Word now verify ethics/COI/funding/data statements, bidirectional figure/table cross-references, abstract/keyword limits, and reference health, with one-click AI fix proposals. AI disclosure supports 7 publisher templates plus AI Card JSON export, and Rebuttal includes a pre-submission peer review simulator.',
      },
      {
        category: 'improvement',
        text: '全面安全沙箱与稳定性加固：收紧 LaTeX 编译与文档转换沙箱边界，增强跨文件切换与返回防丢稿保护，打通站内批注通知深链接跳转、公开审阅历史修订视图及管理端 SMTP 邮件通知测试。',
        textEn: 'Security sandbox and reliability hardening: tightened LaTeX compilation and document export sandboxes, strengthened unsaved-draft protection across file switches and navigation, and connected comment notification deep links, public review revision history, and SMTP email test delivery.',
      },
    ],
  },
  {
    id: 'v1.4.10',
    version: 'v1.4.10',
    date: '2026-12-04',
    title: 'Word 服务恢复后可继续建稿，自托管升级前可检查会话密钥',
    titleEn: 'Word project creation recovers automatically, with a session key check for self-hosted upgrades',
    summary: '文档服务短暂离线时，新建项目窗口会自动重试。管理员可以在升级前检查会话密钥，保留已有登录会话。',
    summaryEn: 'The new-project dialog retries when the document server goes offline. Administrators can check their session signing key before upgrading and keep existing sign-ins.',
    changes: [
      {
        category: 'fix',
        text: '短暂的探测失败会参考最近 30 秒内的成功记录。持续离线时，打开的新建窗口每 3 秒重试。即使 Word 恢复，也会保留你手动选择的 LaTeX。',
        textEn: 'A brief probe failure can reuse a successful check from the last 30 seconds. During an outage the open dialog checks every three seconds and keeps your LaTeX selection when Word returns.',
      },
      {
        category: 'improvement',
        text: '新建窗口分别说明 Word 编辑开关关闭、文档服务配置不完整和暂时离线时该怎么做。管理员可通过 /api/meta 查看最近的探测结果。',
        textEn: 'The dialog gives separate instructions for disabled Word editing, incomplete configuration and a temporary outage. Administrators can inspect the latest probe result at /api/meta.',
      },
      {
        category: 'fix',
        text: '自托管账号模式会拒绝示例密钥、少于 32 个字符的密钥和错误的账号开关值。已有合格旧密钥可原样沿用；更换密钥后成员需要重新登录。',
        textEn: 'Self-hosted account mode rejects example keys, keys shorter than 32 characters and invalid authentication settings. Existing valid legacy keys still work. Rotating a key signs members out.',
      },
    ],
  },
  {
    id: 'v1.4.9',
    version: 'v1.4.9',
    date: '2026-12-03',
    title: '多人合稿防覆盖、导师定稿版本核对与 Word 段内 AI 写作',
    titleEn: 'Safer coauthor saves, version-bound approvals and inline AI drafting in Word',
    summary: '两人同时保存同一章节时保留冲突方的草稿。导师确认的版本与看过的 PDF 对应。Word 写作建议可以插回起草时的光标位置，LaTeX 提案也能按所属文件采纳和撤销。',
    summaryEn: 'Conflicting LaTeX saves preserve the local draft. Review approvals identify the PDF that was reviewed. Word suggestions return to the original caret, and LaTeX proposals target the correct file.',
    changes: [
      {
        category: 'fix',
        text: '两位作者同时保存同一 LaTeX 文件时，冲突方可保留本地修改并核对差异。从搜索结果跳到其他章节再返回，也能恢复自动保存前的输入。',
        textEn: 'When coauthors save the same LaTeX file concurrently, the conflicting draft is kept for comparison. Unsaved edits can also be recovered after following a search result into another chapter.',
      },
      {
        category: 'fix',
        text: '公开审阅页绑定具体 PDF 和源码版本。作者更新稿件后，页面提示哪些改动待编译或需重新审阅，避免把对旧 PDF 的确认记到新稿。',
        textEn: 'Public reviews bind the PDF to its source revision. Reviewers can see when newer edits need a build or another review before approval.',
      },
      {
        category: 'improvement',
        text: 'Word 写作建议可在原句中间插入，移动光标后仍能回到起草位置。多段插入与撤销保留相邻的超链接、引用和公式。具有评论权限的审阅者也能在项目侧栏回复。',
        textEn: 'Word can insert a suggestion at the original position within a sentence after the caret moves. Multiline insertions and undo preserve adjacent links, citations and equations. Reviewers with comment permission can reply in the project sidebar.',
      },
      {
        category: 'fix',
        text: 'LaTeX 提案按所属文件采纳、批量处理和撤销；空光标起草会记录插入位置。编辑建议后若改动数值、引用或公式，采纳前须重新核对。个人和机构模型接入均支持带 /v1 或代理路径的地址。',
        textEn: 'LaTeX proposals retain their target file for apply, batch apply and undo. Drafting records the insertion point. Changes to numbers, citations or equations require confirmation for the final text. Personal and team model connections accept /v1 URLs and proxy prefixes.',
      },
      {
        category: 'fix',
        text: '工作台可以取消正在运行的 LaTeX 编译，保留上一次成功的 PDF，并支持修改后再次编译。',
        textEn: 'Cancel a running LaTeX build, keep the last successful PDF available, and compile again after editing.',
      },
    ],
  },
  {
    id: 'v1.4.8',
    version: 'v1.4.8',
    date: '2026-12-02',
    title: 'LaTeX Diff 编译环境补齐、arXiv 兜底检索与全站细节无障碍加固',
    titleEn: 'LaTeX Diff Toolchain Fix, arXiv Fallback Retrieval & Accessibility Hardening',
    summary: '补齐返修高亮 PDF（latexdiff）所需的 ulem.sty 与 CFONT 回退链、打通 arXiv 查询限流时的 OpenAlex 兜底检索与多源混排，并修复文献建库刷新文件树、PDF 双击反向定位、公开审阅页撤销提示及多项 WCAG AA 无障碍体验细节。',
    summaryEn: 'Added ulem.sty and CFONT fallback support for revision-diff PDFs, added HTTPS + OpenAlex fallback for arXiv lookup alongside interleaved multi-source search, and refined file-tree refresh, PDF double-click reverse SyncTeX, share revocation notices, and WCAG AA accessibility details.',
    changes: [
      {
        category: 'fix',
        text: '镜像补齐 texlive-plain-generic（ulem.sty）并增加 CFONT 回退与 latexmk 首条报错摘要提取，彻底修复生产环境 LaTeX 返修高亮 Diff PDF 编译失败问题。',
        textEn: 'Bundled texlive-plain-generic (ulem.sty) in container images with automatic CFONT fallback and compiler error summaries to resolve revision-diff PDF build failures.',
      },
      {
        category: 'fix',
        text: 'arXiv 查询切至 HTTPS 并在上游受限时自动回退 OpenAlex（DataCite DOI），文献综合检索改为 Crossref 与 OpenAlex 交叉混排；消除 LaTeX 构建失败后无效 404 PDF 请求与论文精读报错卡在「流式生成中」的问题。',
        textEn: 'Upgraded arXiv lookups to HTTPS with automatic OpenAlex fallback on upstream blocks, interleaved Crossref and OpenAlex search results, eliminated redundant 404 PDF fetches on failed LaTeX builds, and cleared stuck streaming state on Deep Read errors.',
      },
      {
        category: 'improvement',
        text: '完善协同访问记录在线状态联动，修复 Word 编辑器插件多语言请求 404、PDF 双击反向 SyncTeX 误拦截、公开审阅页「已被撤销」专属提示，以及体验账号密码表单禁用提示与多项对比度/ARIA 无障碍细节。',
        textEn: 'Wired real-time presence into access logs, removed Word plugin translation 404s, enabled unblocked double-click reverse SyncTeX on PDFs, separated revoked share messaging, disabled password changes on the shared demo account, and raised key UI contrast and ARIA compliance.',
      },
    ],
  },
  {
    id: 'v1.4.7',
    version: 'v1.4.7',
    date: '2026-12-02',
    title: '论文助手实时选区感知、点击即时反馈与章节级直达优化',
    titleEn: 'Paper Assistant Live Selection Badge, Crisp Click Feedback & Section-Mode Actions',
    summary: '为论文助手新增实时选区字数状态徽标、能力卡下方醒目提示条与重复点击微抖/Toast 反馈，点击「论文写作」自动聚焦底部输入框并触发脉冲光环，且勾选「作用于当前章节」后无需拖选即可直接针对当前章节发起改写与精读。',
    summaryEn: 'Added a live editor selection badge, prominent alerts with repeat-click nudge and toast feedback directly under action cards, scroll-and-pulse input highlighting for Write Draft, and cursor-based Current Section execution without manual text highlighting.',
    changes: [
      {
        category: 'improvement',
        text: '论文助手实时显示当前选区字数徽标（未选文字 / 已选 N 字 / 作用于当前章节），能力卡与快捷按钮补充按压反馈；未选文字点击时在卡片正下方展示带图标的警示提示条、重复点击微抖动效与全局 Toast。',
        textEn: 'Added a live selection-length badge (no selection, N chars selected, or targeting current section) and tactile press feedback; clicking actions without a selection now displays a prominent icon warning beneath the cards with repeat-click nudge motion and toast alerts.',
      },
      {
        category: 'improvement',
        text: '点击「论文写作」卡片时高亮卡片状态、自动将底部输入框滚入视野并触发聚焦脉冲光环与模式提示，解决点击无感知问题。',
        textEn: 'Clicking Write Draft now highlights the active card, scrolls the bottom instruction bar into view, focuses the input with a pulse ring, and shows a clear guidance banner.',
      },
      {
        category: 'improvement',
        text: '优化「作用于当前章节」交互：勾选后无需提前拖选文字，光标落在章节内即可直接发起润色、改写、互译或论文精读；补充 4 组自动化单测覆盖上述交互路径。',
        textEn: 'Enhanced Current Section mode so rewrite, translate, and Deep Read actions target the enclosing section from cursor position without dragging a selection, backed by 4 new regression tests.',
      },
    ],
  },
  {
    id: 'v1.4.6',
    version: 'v1.4.6',
    date: '2026-12-02',
    title: '管理后台支持清除机构 AI 接入、空正文引导优化与 AI 用量统计口径统一',
    titleEn: 'Clearable Team AI Provider, Neutral Empty-Output Guidance & Unified AI Usage Accounting',
    summary: '管理后台「AI 接入」新增二次确认清除机构密钥（保留成员个人 BYOK），补齐论文助手空正文的中性引导终态与 SSE 错误边界，并修复管理端「今日用量」漏记与通道/时区口径偏差。',
    summaryEn: 'Added two-step clearing for the team AI provider (keeping member BYOK intact), introduced a neutral empty proposal state that surfaces model guidance instead of error banners, and fixed AI usage logging, channel isolation, and timezone consistency.',
    changes: [
      {
        category: 'feature',
        text: '管理后台「AI 接入」新增「清除机构接入」二次确认清除能力（保留团队级 AI 总开关与成员个人自带 Key / BYOK），同步补齐首配 API Key 必填、http(s):// 地址与去空白校验及键盘焦点无障碍管理。',
        textEn: 'Added two-step clearing for the team AI provider in Admin AI Settings (preserving the team AI switch and member BYOK), along with required initial API key, http(s):// URL validation, whitespace trimming, and accessible focus management.',
      },
      {
        category: 'improvement',
        text: '论文助手空正文体验优化：当模型未生成正文但返回说明（rationale）时，转为中性终态 empty（「未生成」/ No output），顶部以温和提示条透出模型引导说明并在历史记录中性展示，不再误标红字「生成失败」；同步加固 SSE 错误解析与 kind 透传。',
        textEn: 'Refined Paper Assistant empty-output handling: when the model returns no body text with a rationale, proposals end in a neutral empty state with mild guidance banners and muted history badges instead of red failure alerts, alongside hardened SSE error parsing and kind forwarding.',
      },
      {
        category: 'improvement',
        text: '修复管理后台「今日用量」统计漏记与口径偏差：为论文提案、精读、审稿、文献补全、回复信、通用润色与图表识图补齐用量落盘，按 source 区分机构 Key 与个人 BYOK 并统一采用业务时区（config.TZ）统计；保存日预算/每人限额后即时刷新用量视图。',
        textEn: 'Fixed Admin AI usage tracking gaps and reporting consistency across proposals, reading, review, bibliography suggestions, rebuttal drafts, polishing, and chart extraction—separating org vs. BYOK channels via source, unifying day boundaries with config.TZ, and refreshing usage immediately after saving budgets or quotas.',
      },
    ],
  },
  {
    id: 'v1.4.5',
    version: 'v1.4.5',
    date: '2026-12-01',
    title: 'LaTeX 工作台与源码编辑器全局亮/暗主题实时联动优化',
    titleEn: 'LaTeX Workbench & Editor Real-Time Global Light/Dark Theme Sync',
    summary: '移除 LaTeX 工作区强行锁死浅色与编辑器历史深色缓存导致的割裂，默认严格跟随全局亮/暗主题实时联动切换，并调柔深色编辑器底色与工具面板对比度。',
    summaryEn: 'Removed the forced light workspace override and stale dark editor cache lock so the LaTeX workbench and CodeMirror editor follow the global light/dark theme in real time with a softer dark palette.',
    changes: [
      {
        category: 'improvement',
        text: 'LatexEditorPane 新增 useGlobalDark 实时监听（覆盖全局 theme 状态、prefers-color-scheme 与 document.documentElement dark 类名），移除过期 localStorage 锁定；全局切换亮/暗模式时立即同步并重置临时手动覆盖。',
        textEn: 'Added real-time global dark-mode tracking in LatexEditorPane across studio theme state, prefers-color-scheme, and root class mutations, removing the stale localStorage lock and resetting temporary manual overrides on global switches.',
      },
      {
        category: 'improvement',
        text: '调整 latex-workbench.css：移除 .latex-workspace 强制浅色变量覆盖，补全 .latex-editor-light 与搜索面板浅色令牌，并将 .latex-editor-dark 调柔为更舒适的低眩光深空灰与高亮层次。',
        textEn: 'Updated latex-workbench.css to lift the forced light-mode override on .latex-workspace, define crisp .latex-editor-light and panel tokens, and soften .latex-editor-dark to a comfortable low-glare dark palette.',
      },
      {
        category: 'improvement',
        text: '新增 editorThemeSync.test.tsx 自动化回归测试，验证陈旧本地存储被忽略、全局亮/暗实时联动生效，以及临时手动切换在下次全局主题变更时自动恢复跟随。',
        textEn: 'Added editorThemeSync.test.tsx regression coverage verifying stale storage keys are ignored, live light/dark sync works reliably, and manual toggles cleanly resync on the next global theme switch.',
      },
    ],
  },
  {
    id: 'v1.4.4',
    version: 'v1.4.4',
    date: '2026-12-01',
    title: 'Word 编辑器 CDN 传输加速与非阻塞加载体验优化',
    titleEn: 'Word Editor CDN Transfer Acceleration & Non-Blocking Loading UX',
    summary: '启用 OnlyOffice 静态核与字库预压缩传输、规范化稳定 CDN 缓存前缀与可缓存重定向，并在前端补充文档服务预连接与非阻塞加载进度提示，显著降低 Word 首开等待与回源流量。',
    summaryEn: 'Enabled pre-compressed OnlyOffice core/font delivery, a stable CDN cache key prefix with cacheable redirects, origin preconnect, and a non-blocking loading indicator so Word documents open much faster.',
    changes: [
      {
        category: 'improvement',
        text: '优化 Word 工作台加载体验：在文档服务 iframe 挂载后即时让出视口并透出编辑器原生加载进度，同时自动预连接文档服务源站以缩短首包建连耗时。',
        textEn: 'Upgraded Word workbench loading UX to reveal the editor native progress bar as soon as the iframe mounts and added automatic document-server origin preconnect.',
      },
      {
        category: 'improvement',
        text: '配合生产端 OnlyOffice 静态源启用预压缩分发与稳定 CDN 缓存前缀、302 强缓存策略及边缘节点预热，大幅减少 Word 编辑器的冷/热启动传输体积与往返次数。',
        textEn: 'Enabled pre-compressed static delivery, a stable CDN cache prefix, cacheable 302 redirects, and edge pre-warming for OnlyOffice assets to cut cold/warm transfer size and round-trips.',
      },
    ],
  },
  {
    id: 'v1.4.3',
    version: 'v1.4.3',
    date: '2026-12-01',
    title: '全站中英双语国际化与自动回归覆盖',
    titleEn: 'Full-Site Bilingual Chinese/English UI & Regression Coverage',
    summary: '实现工作区、公开页、账户/管理后台、协同审阅、LaTeX/PDF、Word、Markdown、回复信与科研图表等全部界面完整中英双语切换，并补充自动化英文模式零中文残留校验。',
    summaryEn: 'Completed full-site Chinese/English UI switching across workspace, public pages, account/admin, collaboration, LaTeX/PDF, Word, Markdown, rebuttal, and figures, backed by automated zero-residual-Chinese verification.',
    changes: [
      {
        category: 'feature',
        text: '全站 169 个前端模块接入动态中英双语（i18n）支持：包含项目工作区左侧栏/筛选/分组/看板/投稿日历、共享文献库、账户设置、管理后台与科研绘图等完整英文界面。',
        textEn: 'Bilingualized 169 frontend modules across the dashboard sidebar/filters/Kanban/calendar, shared assets, account settings, admin console, and scientific figures.',
      },
      {
        category: 'improvement',
        text: '在官网落地页、登录页、用户手册、更新日志、声明页、账户与管理后台及 LaTeX / Word / Markdown 工作台顶栏挂载一键语言切换控件，并支持 OIDC 默认登录按钮随语言同步切换。',
        textEn: 'Mounted one-click LanguageToggle across public pages, auth, account/admin, and LaTeX/Word/Markdown workbenches, with dynamic OIDC default button translation.',
      },
      {
        category: 'improvement',
        text: '新增 i18n-coverage.test.tsx 英文模式全端到端回归测试，自动检测文本与占位符/无障碍属性在英文模式下零中文残留。',
        textEn: 'Added i18n-coverage.test.tsx to automatically verify English rendering with zero residual Chinese copy or attributes across core surfaces.',
      },
    ],
  },
  {
    id: 'v1.4.2',
    version: 'v1.4.2',
    date: '2026-12-01',
    title: 'CI 全量门禁加固、安全防护升级与用户手册/官网文案同步',
    titleEn: 'Full CI Gate Hardening, Security Upgrades & Documentation Sync',
    summary: '补齐 CI 全量测试与跨平台子进程会话隔离契约，加固 Git 子进程与水印兼容性，拆分前后端核心大文件，并将用户手册、README 与官网落地页文案同步至最新版本。',
    summaryEn: 'Added full CI suite gates and cross-platform subprocess session isolation, hardened Git invocation and PDF watermark compatibility, modularized core files, and synced the user manual and landing copy.',
    changes: [
      {
        category: 'improvement',
        text: '同步在线用户手册（#/manual）与仓库文档至 v1.4.2，补齐 v1.3～v1.4 全部科研功能说明，并同步官网落地页文案与 SEO 结构化数据。',
        textEn: 'Synced the online user manual (#/manual) and repository docs to v1.4.2, covering all v1.3–v1.4 research capabilities and SEO structured metadata.',
      },
      {
        category: 'improvement',
        text: '将审稿回复信导出逻辑与 LaTeX 编辑器数学预览/悬停诊断能力拆分为独立子模块，提升前后端核心模块可维护性。',
        textEn: 'Extracted rebuttal export logic and LaTeX math preview / hover diagnostics into dedicated submodules to improve maintainability.',
      },
      {
        category: 'fix',
        text: '统一跨平台子进程会话隔离契约与 POSIX 进程组安全守卫，加固远端 Git 推拉子进程参数并修复分享水印 pypdf 7.0 弃用告警。',
        textEn: 'Unified cross-platform subprocess session isolation and POSIX process-group guards, hardened remote Git subprocess arguments, and fixed pypdf 7.0 deprecation warnings.',
      },
      {
        category: 'fix',
        text: '修复 CI 后端全量测试覆盖与超时门禁，修正无 Perl 环境下 latexmk 可执行性判定。',
        textEn: 'Fixed full backend CI test coverage and timeout gates, and corrected latexmk executability detection when Perl is absent.',
      },
    ],
  },
  {
    id: 'v1.4.1',
    version: 'v1.4.1',
    date: '2026-11-27',
    title: '全链路安全加固、流式配额结算与工作台稳定性修复',
    titleEn: 'Security Hardening, Streaming Quota Accounting & Workbench Stability',
    summary: '针对 v1.4.0 开展全面代码复审，修复认证与归档边界、AI 流式配额与并发竞争、LaTeX/Word 工作台交互及跨模块数据一致性等系列问题。',
    summaryEn: 'Comprehensive post-v1.4.0 audit fixing auth and archive edge cases, streaming AI quota accounting, concurrency races, and LaTeX/Word workbench stability.',
    changes: [
      {
        category: 'fix',
        text: '修复 AI SSE 流式请求的组织配额延迟结算、流连接关闭与异常处理，隔离章节改写与 Rebuttal 草稿多路并发流状态。',
        textEn: 'Fixed deferred organization quota accounting, stream cleanup, and exception handling for AI SSE streams while isolating concurrent section rewrite and rebuttal streams.',
      },
      {
        category: 'fix',
        text: '加固 OIDC 邮箱验证与 state Cookie 绑定、PAT 路由与作用域边界、MCP Server 请求校验及便携归档 .zip/管理端 SQLite 热备安全检查。',
        textEn: 'Hardened OIDC email verification and state cookie binding, PAT scope checks, MCP Server validation, portable .zip safety, and admin SQLite hot backup checks.',
      },
      {
        category: 'fix',
        text: '修复投稿日历与在线协同头像请求路径、SSE 中断清理、鉴权保护下的文件下载及 OIDC 登录后前端引导状态同步。',
        textEn: 'Fixed submission calendar and presence avatar paths, SSE abort cleanup, authenticated downloads, and frontend state sync after OIDC login.',
      },
      {
        category: 'fix',
        text: '修复 Word 版本恢复重载与 Diff 竞态，以及 LaTeX 冲突对比、标签页状态、术语悬停与跨文件体检跳转、共享资产、PDF 阅读器及科研图表等边界问题。',
        textEn: 'Resolved Word restore/diff races alongside edge cases in LaTeX conflict merging, tab state, glossary hover, cross-file preflight jumps, shared assets, PDF reader, and charts.',
      },
    ],
  },
  {
    id: 'v1.4.0',
    version: 'v1.4.0',
    date: '2026-11-27',
    title: '全链路 AI 流式协同、MCP 接入与科研生产力大版本',
    titleEn: 'Streaming AI Collaboration, MCP Integration & Research Productivity Suite',
    summary: '围绕科研写作全生命周期上线流式 AI 助手与跨多轮微调、项目术语/符号一致性体系、文献 PDF 归档与分栏阅读器、PAT + 原生 MCP Server、跨项目资产库、截稿月历与 .ics 订阅、10 类科研图表及 Vision 识图还原、OIDC 单点登录、便携整档迁移与中英双语界面。',
    summaryEn: 'Major release introducing streaming AI with multi-turn refinement, project glossaries, PDF literature archive & reader, PAT + native MCP Server, shared assets, deadline calendar & .ics feeds, 10 chart types with Vision OCR, OIDC SSO, portable archives, and bilingual UI.',
    changes: [
      {
        category: 'feature',
        text: 'AI 助手支持 SSE 实时流式生成、中英学术互译（translate_en/zh）、基于上轮建议的多轮微调（refine）、文献精读问答流与审稿回复信流式起草，并新增 Citation-Aware 真实文献卡片引用注入。',
        textEn: 'Streaming SSE AI assistant with academic EN/ZH translation, multi-turn refinement, literature Q&A, rebuttal drafting, and citation-aware reference card injection.',
      },
      {
        category: 'feature',
        text: '新增项目术语表与符号规范（Glossary & Notation）：支持从 .tex 自动扫描缩略语与自定义宏、投稿体检一致性拦截及编辑器自动补全/悬停定义；文献库新增 PDF 原文归档与对照分栏阅读器。',
        textEn: 'Added Project Glossary & Notation with .tex acronym/macro scanning, preflight consistency checks, editor autocomplete/hover, plus PDF archival and split-pane literature reader.',
      },
      {
        category: 'feature',
        text: '开放个人访问令牌（PAT）与原生 MCP Server（POST /api/mcp JSON-RPC 2.0），严格遵循 Proposal-Only 安全契约（外部智能体改写提案仅进人工 Diff 队列）；新增跨项目共享文献库与 LaTeX 常用片段库。',
        textEn: 'Introduced PAT tokens and native MCP Server (POST /api/mcp JSON-RPC 2.0) under a strict Proposal-Only Diff contract, plus cross-project shared bibliography & LaTeX snippets.',
      },
      {
        category: 'feature',
        text: '外部审阅批注支持一键转为待办 Issue 或纳入审稿回复信，公开审阅链接支持查看脱敏版本差异摘要；投稿计划上线截稿月历、RFC 5545 .ics 导出及站内截稿提醒，编辑器顶栏展示轻量协同在线头像。',
        textEn: 'One-click promotion of review comments to Issues or rebuttal items, sanitized diff summaries on review links, submission deadline calendar with .ics export, and top-bar presence avatars.',
      },
      {
        category: 'feature',
        text: '科研图表扩展雷达图、小提琴图、森林图与水平分组柱状图（共 10 类），新增多模态 Vision 图片识别数据一键还原；支持企业 OIDC / OAuth 2.0 单点登录、便携项目整档 .zip 导出导入、管理员数据健康体检/SQLite 热备及轻量中英双语界面切换。',
        textEn: 'Added radar, violin, forest, and grouped horizontal bar charts (10 types total) with Vision OCR table extraction, OIDC SSO, portable .zip project migration, admin SQLite hot backup, and bilingual toggle.',
      },
      {
        category: 'improvement',
        text: 'LaTeX 工作台新增 Ctrl+/ 注释切换、环境折叠、全工程字数统计、已打开 Tab 栏、Ctrl+P 快速切文件、可拖拽侧栏及 409 冲突对比合并弹窗；Word 工作台新增里程碑标签、段落级 Diff、非破坏式版本恢复与返修包 ZIP，看板支持跨阶段拖拽调整。',
        textEn: 'Added Ctrl+/ commenting, code folding, project word count, open file tabs, Ctrl+P quick open, resizable sidebars, 409 merge conflict modal in LaTeX; named milestones, paragraph diff, safe rollback, and Kanban drag-and-drop.',
      },
    ],
  },
  {
    id: 'v1.3.0',
    version: 'v1.3.0',
    date: '2026-11-26',
    title: 'LaTeX 沉浸式编辑增强、投稿与返修闭环及科研图表升级',
    titleEn: 'LaTeX Editor Enhancements, Submission/Revision Bundles & Chart Upgrades',
    summary: '全面升级 LaTeX 实时公式/悬停/行内诊断与插图流，补齐干净投稿源码打包、投稿就绪度体检与返修三件套一键打包，并支持 PDF 文献拖拽自动抽取与科研热力图/箱线图矢量发布。',
    summaryEn: 'Upgraded live math preview, hover tooltips, inline diagnostics, figure drag-and-drop, clean submission ZIP packaging, submission readiness checks, 3-piece revision kits, PDF metadata extraction, and heatmaps/boxplots.',
    changes: [
      {
        category: 'feature',
        text: 'LaTeX 编辑器支持剪贴板粘贴/拖放/工具栏上传插图，光标进入数学环境即触发 KaTeX 实时预览，新增 Ctrl/Cmd+B/I 快捷键、\\cite/\\ref/\\includegraphics 悬停预览及行内编译诊断波浪线与 AI 修复提案入口。',
        textEn: 'Clipboard/drag-and-drop figure uploads, cursor-triggered KaTeX math preview, Ctrl/Cmd+B/I shortcuts, \\cite/\\ref/\\includegraphics hover cards, and inline compiler squiggles with AI fix actions.',
      },
      {
        category: 'feature',
        text: '新增「投稿打包」干净源码 ZIP 导出（安全移除 % 注释且保留 \\% 与代码环境、自动附带 .bbl、裁剪未引用图片与 50 MB 体积预警）及历史面板「返修包」三件套打包（终稿 PDF + 高亮 Diff PDF + 多格式回复信）。',
        textEn: 'Added clean Submission ZIP export (safe % comment stripping, .bbl inclusion, unused image pruning, 50 MB warning) and 3-piece Revision Kit packaging (final PDF + diff PDF + rebuttal).',
      },
      {
        category: 'feature',
        text: '投稿前检查新增未使用图片/图表标签与缩略语连字符一致性规则，并上线「投稿就绪度体检」规则集（核对 PDF 页数与新鲜度、.bbl 就绪度及未引用文献）。',
        textEn: 'Added unused image/label and hyphenation consistency checks plus a Submission Readiness audit (PDF page count, freshness, .bbl readiness, uncited references).',
      },
      {
        category: 'feature',
        text: '文献库支持直接上传/拖拽论文 PDF 自动抽取 DOI / arXiv / 标题并联网补全题录；科研图表新增热力图（heatmap）、箱线图（boxplot）、误差棒（errors）、数值标注及矢量 PDF 发布到 LaTeX。',
        textEn: 'Drag-and-drop PDF reference ingestion extracting DOI/arXiv/title metadata, plus heatmaps, boxplots, error bars, value annotations, and vector PDF publishing to LaTeX.',
      },
      {
        category: 'fix',
        text: '补齐工作台 KaTeX 样式表消除公式重复文本，修复 \\ref 悬停跨块误匹配、插图/打包弹窗响应式尺寸与跨平台 Matplotlib 中文字体回落问题。',
        textEn: 'Included KaTeX stylesheet to eliminate duplicate math text, fixed \\ref hover cross-block matching, responsive figure/package dialogs, and cross-platform Matplotlib CJK font fallbacks.',
      },
    ],
  },
  {
    id: 'v1.2.2',
    version: 'v1.2.2',
    date: '2026-11-26',
    title: '架构精简、PDF 预览器与后端路由模块化',
    titleEn: 'Architecture Streamlining, PDF Viewer & Backend Route Modularization',
    summary: '下线早期实验性结构化写作遗留模块并移除冗余依赖，将 LaTeX PDF 预览器与核心后端模块拆解为独立子模块，进一步提升可维护性与接口权限一致性。',
    summaryEn: 'Retired legacy structured-drafting dependencies and modularized the LaTeX PDF previewer and core backend route modules for cleaner maintainability and consistent ACL checks.',
    changes: [
      {
        category: 'improvement',
        text: '下线默认关闭的早期实验性结构化写作模块及 ProseMirror 冗余依赖，进一步收口纯学术 LaTeX / Word 双主线。',
        textEn: 'Removed disabled legacy structured-writing modules and unused ProseMirror dependencies to focus cleanly on LaTeX and Word workflows.',
      },
      {
        category: 'improvement',
        text: '拆解 LaTeX PDF 预览器、文献管理路由、LaTeX 路由与 Word 导出后处理模块，降低单文件复杂度并保持接口与交互零破坏。',
        textEn: 'Modularized the PDF previewer, reference routes, LaTeX routes, and Word export post-processing without breaking APIs or interactions.',
      },
      {
        category: 'fix',
        text: '修复路由拆分后子路由前缀在权限矩阵匹配中的边界问题，确保全部受保护接口权限校验一致生效。',
        textEn: 'Fixed sub-router prefix matching in the ACL matrix so every protected endpoint enforces permissions consistently.',
      },
    ],
  },
  {
    id: 'v1.2.1',
    version: 'v1.2.1',
    date: '2026-11-25',
    title: 'Word 编辑器加载稳定性与 LaTeX 侧栏排版优化',
    titleEn: 'Word Editor Cold-Start Reliability & LaTeX Sidebar Layout Polish',
    summary: '优化 ONLYOFFICE 静态资源命中与冷加载超时容错，拓宽 LaTeX 工作台左侧栏以完整展示全部功能页签。',
    summaryEn: 'Improved ONLYOFFICE static asset matching and cold-start tolerance, and widened the LaTeX left sidebar so all tabs fit without horizontal scrolling.',
    changes: [
      {
        category: 'fix',
        text: '优化 Word 文档编辑器静态资源版本路由匹配与冷加载等待时长，消除服务重启后偶发打开超时问题。',
        textEn: 'Improved ONLYOFFICE versioned static route matching and cold-start wait handling to prevent occasional load timeouts after restarts.',
      },
      {
        category: 'improvement',
        text: '拓宽 LaTeX 左侧栏并精简页签布局，完整展示「文件 / 大纲 / Issues / 检查 / 历史 / 同步」6 个页签，消除底部横向滚动条。',
        textEn: 'Widened the LaTeX left panel and refined tab sizing to display Files, Outline, Issues, Checks, History, and Sync cleanly without horizontal scrollbars.',
      },
    ],
  },
  {
    id: 'v1.2.0',
    version: 'v1.2.0',
    date: '2026-11-25',
    title: '科研写作效率套件、返修差异 PDF 与自托管治理升级',
    titleEn: 'Research Productivity Suite, Latexdiff PDFs & Self-Hosting Governance',
    summary: '围绕科研投稿全链路新增三线表生成、命名里程碑与 latexdiff 返修高亮 PDF、300/600 DPI 与矢量科研图表导出、arXiv 预印本一键升级，以及公网注册管控与站内通知铃铛。',
    summaryEn: 'Added booktabs table generation, named milestones with latexdiff highlight PDFs, 300/600 DPI and vector chart exports, arXiv preprint upgrades, public registration controls, and an in-app notification bell.',
    changes: [
      {
        category: 'feature',
        text: '新增公网自托管注册管控（支持开放注册 / 邀请码 / 关闭注册与高校邮箱域名白名单，支持环境变量预设与平台后台实时调整）。',
        textEn: 'Added self-hosted registration controls (open, invite-only, closed, and allowed email domain lists) configurable via environment or admin panel.',
      },
      {
        category: 'feature',
        text: '工作空间顶栏上线轻量站内通知铃铛，实时提醒成员邀请、角色变更、批注 @ 提及与外部审阅确认定稿。',
        textEn: 'Added a top-bar notification bell alerting on project invites, role changes, comment @mentions, and external review approvals.',
      },
      {
        category: 'feature',
        text: 'LaTeX 历史面板支持命名版本里程碑（如「初稿投稿」「一审返修」）与 latexdiff 返修高亮 PDF 一键生成（红删蓝增对比当前工作区）。',
        textEn: 'Added named milestones in LaTeX history and one-click latexdiff revision PDF generation comparing any snapshot against the working tree.',
      },
      {
        category: 'feature',
        text: 'LaTeX 工具栏内置 CSV/TSV 三线表（booktabs）生成器，支持粘贴/上传数据及列最大/最小值自动加粗与下划线标注。',
        textEn: 'Built-in CSV/TSV booktabs table generator in the LaTeX toolbar with automatic bold/underline highlighting for column extrema.',
      },
      {
        category: 'feature',
        text: '科研图表升级投稿级导出，支持 300/600 DPI 高清 PNG、矢量 PDF/SVG、学术/色盲友好/灰度配色方案及 CSV/TSV 数据粘贴导入。',
        textEn: 'Upgraded scientific charts with 300/600 DPI PNG, vector PDF/SVG exports, academic/colorblind-safe/grayscale palettes, and CSV/TSV paste import.',
      },
      {
        category: 'feature',
        text: '文献库新增 arXiv 预印本「升级正式版」入口，自动检索正式发表 DOI 元数据并预览合并差异。',
        textEn: 'Added one-click arXiv preprint upgrade in the library to fetch published DOI metadata and preview field diffs.',
      },
      {
        category: 'improvement',
        text: '同步更新在线用户手册（#/manual）至 v1.2.0，补齐各项新功能操作说明。',
        textEn: 'Updated the online user manual (#/manual) to v1.2.0 covering all new capabilities.',
      },
    ],
  },
  {
    id: 'v1.1.1',
    version: 'v1.1.1',
    date: '2026-11-25',
    title: '官网上线公开更新日志页面',
    titleEn: 'Public Changelog Page Launched',
    summary: '官网新增公开可访问的更新日志页（#/changelog），支持按变更类型筛选与版本目录快速跳转，便于科研用户持续追踪功能迭代。',
    summaryEn: 'Added a public Changelog page (#/changelog) with category filters and release directory anchors for tracking updates.',
    changes: [
      {
        category: 'feature',
        text: '新增公开更新日志页（#/changelog），匿名访客与已登录用户均可按时间倒序浏览版本演进与详情。',
        textEn: 'Added the public Changelog page (#/changelog) accessible to both guests and signed-in users in reverse chronological order.',
      },
      {
        category: 'feature',
        text: '支持按「新功能 / 体验优化 / 问题修复」分类筛选条目，并提供版本目录快速定位锚点。',
        textEn: 'Supports filtering by Feature, Improvement, and Fix with quick-jump release anchor links.',
      },
      {
        category: 'improvement',
        text: '官网顶栏、页脚与在线用户手册同步接入「更新日志」直达入口。',
        textEn: 'Linked Changelog directly from the landing header, footer, and online user manual.',
      },
    ],
  },
  {
    id: 'v1.1.0',
    version: 'v1.1.0',
    date: '2026-11-25',
    title: '新版 LaTeX PDF 预览器与核心工作台重构',
    titleEn: 'New LaTeX PDF Previewer & Workbench Refactoring',
    summary: '全面升级在线 PDF 阅读器交互体验，并完成前后端架构纯化与模块拆解，提升加载与渲染稳定性。',
    summaryEn: 'Upgraded the online PDF viewer experience and refactored core frontend/backend modules for faster loading and rendering stability.',
    changes: [
      {
        category: 'feature',
        text: '升级 LaTeX PDF 预览器，优化缩放控制、全文检索、目录大纲与 SyncTeX 双向定位体验。',
        textEn: 'Upgraded the LaTeX PDF previewer with improved zoom controls, full-text search, outline sidebar, and SyncTeX forward/inverse navigation.',
      },
      {
        category: 'improvement',
        text: '完成 LaTeX 与 Word 核心工作台模块化拆解，精简前后端冗余依赖与部署镜像体积。',
        textEn: 'Modularized core LaTeX and Word workbenches and trimmed redundant dependencies and container image size.',
      },
      {
        category: 'fix',
        text: '修复生产构建下编辑器样式模块偶发循环依赖导致的加载异常，提升工作台冷启动稳定性。',
        textEn: 'Resolved an intermittent circular dependency in editor style modules during production builds.',
      },
    ],
  },
  {
    id: 'v1.0.14-16',
    version: 'v1.0.14 – v1.0.16',
    date: '2026-11-24',
    title: '中文学位论文 LaTeX 转 Word 版式精修',
    titleEn: 'Chinese Thesis LaTeX-to-Word Formatting Refinements',
    summary: '持续打磨学位论文一键导出 Word 的封面字体、下划线占位、公式编号与分页表现。',
    summaryEn: 'Refined cover fonts, underlined placeholders, equation numbering, and page breaks for thesis LaTeX-to-Word exports.',
    changes: [
      {
        category: 'improvement',
        text: '完整映射学位论文封面黑体、楷体、仿宋与宋体字族，保留信息下划线、无框居中并自动隐藏封面页码。',
        textEn: 'Mapped thesis cover fonts (Heiti, Kaiti, FangSong, Songti), preserved centered field underlines, and hid cover page numbers.',
      },
      {
        category: 'improvement',
        text: '学术公式自动居中并采用右对齐编号；保留中英文双语摘要结构，并将参考文献对齐至正文章节末尾。',
        textEn: 'Centered display equations with right-aligned numbering, preserved bilingual abstracts, and aligned bibliography placement.',
      },
      {
        category: 'fix',
        text: '修复章节分节符在 Word 中产生多余空白页及页眉错位的问题。',
        textEn: 'Fixed stray blank pages and misaligned headers caused by section breaks in exported Word documents.',
      },
    ],
  },
  {
    id: 'v1.0.10-12',
    version: 'v1.0.10 – v1.0.12',
    date: '2026-11-24',
    title: '中文硕博学位论文模板与按章编号支持',
    titleEn: 'Chinese Thesis Multi-File Template & Chapter-Scoped Numbering',
    summary: '引入标准中文硕博学位论文多文件工程模板，同步升级跨文件大纲与按章编号导出。',
    summaryEn: 'Added the cn_thesis multi-file thesis template alongside cross-file outline parsing and chapter-scoped numbering in Word exports.',
    changes: [
      {
        category: 'feature',
        text: '新增 cn_thesis 中文硕博学位论文多文件模板，支持 LuaLaTeX 编译引擎与 Biber 文献编译链路。',
        textEn: 'Added the cn_thesis multi-file Chinese thesis starter supporting LuaLaTeX and Biber.',
      },
      {
        category: 'feature',
        text: 'LaTeX 大纲导航支持跨文件树状解析，自动展开与定位 \\input / \\include 子文件章节。',
        textEn: 'Cross-file LaTeX outline navigation automatically expands and jumps into \\input / \\include chapters.',
      },
      {
        category: 'improvement',
        text: '导出 Word 支持多行公式拆行编号，以及「图 1-1 / 表 3-1 / (2-1)」按章独立编号。',
        textEn: 'Supported multi-line equation numbering and chapter-scoped figure/table/equation labels (e.g., Fig. 1-1, (2-1)) in Word export.',
      },
    ],
  },
  {
    id: 'v1.0.8-9',
    version: 'v1.0.8 – v1.0.9',
    date: '2026-11-21 ~ 11-24',
    title: '在线用户手册与学术单栏 Word 导出',
    titleEn: 'Online User Manual & Single-Column Academic Word Export',
    summary: '上线完整在线使用指南，并统一学术论文 Word 导出样式与引用格式体验。',
    summaryEn: 'Launched the online user manual and standardized academic Word export typography and citation styling.',
    changes: [
      {
        category: 'feature',
        text: '上线公开在线用户手册（#/manual），涵盖五分钟上手、工作台操作、文献核验、投稿体检与协作说明。',
        textEn: 'Launched the public online user manual (#/manual) covering quickstart, workbenches, citation verification, preflight, and collaboration.',
      },
      {
        category: 'feature',
        text: '新增 A4 单栏标准学术论文模板与统一 Word 导出入口，自动识别中英文并默认应用 GB/T 7714 参考文献样式。',
        textEn: 'Added an A4 single-column academic paper template and unified Word export with language detection and GB/T 7714 citation defaults.',
      },
    ],
  },
  {
    id: 'v1.0.5-7',
    version: 'v1.0.5 – v1.0.7',
    date: '2026-11-21',
    title: 'LaTeX 写作效率与投稿计划增强',
    titleEn: 'LaTeX Writing Ergonomics & Submission Tracker Upgrades',
    summary: '聚焦长文写作高频交互与多论文投稿排期管理。',
    summaryEn: 'Focused on long-manuscript editing ergonomics and multi-paper submission deadline tracking.',
    changes: [
      {
        category: 'feature',
        text: 'LaTeX 左侧栏新增大纲视图（点击直达章节），编辑器顶栏实时显示中文字数、英文词数与行数。',
        textEn: 'Added a clickable LaTeX section outline sidebar and real-time CJK/English word & line counters in the editor header.',
      },
      {
        category: 'improvement',
        text: '工具栏新增当前文件「查找替换」快捷入口；投稿计划视图按截止日期自动排序，并支持学科领域与等级列筛选。',
        textEn: 'Added quick Find & Replace in the toolbar and sorted Submissions by deadline with field and rank filters.',
      },
      {
        category: 'fix',
        text: '修复项目编辑弹窗中无法一键清空投稿截止日期的问题。',
        textEn: 'Fixed clearing the submission deadline field in the project metadata dialog.',
      },
    ],
  },
  {
    id: 'v1.0.1-4',
    version: 'v1.0.1 – v1.0.4',
    date: '2026-11-20',
    title: 'v1.0 开源正式版（GA）',
    titleEn: 'v1.0 General Availability (Open Source)',
    summary: 'Paper Studio 面向科研团队正式开源发布，完善免登录体验、文献防幻觉核验与合规披露闭环。',
    summaryEn: 'Official open-source GA release of Paper Studio with live guest demo, anti-hallucination citation verification, and AI disclosure export.',
    changes: [
      {
        category: 'feature',
        text: '支持官网「免注册一键体验」与内置全功能演示论文，打开网页即可试用 Word 与 LaTeX 协同写作。',
        textEn: 'Added one-click "Try Live Demo" on the homepage with a preloaded demo paper for instant Word & LaTeX exploration.',
      },
      {
        category: 'feature',
        text: '文献库上线「真实性核验」（基于 Crossref / OpenAlex / arXiv 校验标题、作者与撤稿状态）及 Word「一键引用」。',
        textEn: 'Added Reference Authenticity Verification (via Crossref / OpenAlex / arXiv) and one-click Word citation insertion.',
      },
      {
        category: 'feature',
        text: '支持基于 AI 提案台账一键生成中英双语 AI 使用披露声明；管理员后台新增系统诊断面板（Doctor）。',
        textEn: 'One-click bilingual AI Disclosure Statement generation from proposal logs, plus the Admin Doctor diagnostics panel.',
      },
      {
        category: 'improvement',
        text: '优化中文期刊投稿前体检规则与新手三步引导流程。',
        textEn: 'Improved Chinese journal preflight rules and the 3-step onboarding checklist.',
      },
    ],
  },
  {
    id: 'v0.8.0-2',
    version: 'v0.8.0 – v0.8.2',
    date: '2026-11-17 ~ 11-18',
    title: '科研方法图、Zotero 同步与模板库管理',
    titleEn: 'Architecture Diagrams, Zotero Sync & Template Library',
    summary: '打通绘图、外部文献库与自定义期刊模板闭环，并对前端资源加载进行全面瘦身。',
    summaryEn: 'Connected diagramming, external bibliography sync, and custom template management with route-level code splitting.',
    changes: [
      {
        category: 'feature',
        text: '集成 Excalidraw 科研方法图画布（支持导入 Mermaid 自动生成可编辑矢量图）与 Zotero 私有文献库同步。',
        textEn: 'Integrated Excalidraw method diagram canvas (with Mermaid import) and Zotero library synchronization.',
      },
      {
        category: 'feature',
        text: '扩展引文样式库（Springer LNCS / ACM / Elsevier / GB/T 7714）与多轮审稿回复信（Rebuttal）归档。',
        textEn: 'Expanded citation styles (Springer LNCS / ACM / Elsevier / GB/T 7714) and multi-round rebuttal archives.',
      },
      {
        category: 'feature',
        text: '管理员后台支持上传自定义期刊或学位模板，并自动编译验收与生成封面缩略图。',
        textEn: 'Admins can upload custom journal or thesis templates with automated build verification and cover thumbnails.',
      },
      {
        category: 'improvement',
        text: '前端全面引入路由与编辑器按需懒加载，显著降低首屏资源下载体积。',
        textEn: 'Introduced lazy loading across routes and heavy editors to cut initial bundle size.',
      },
    ],
  },
  {
    id: 'v0.6.0-7.1',
    version: 'v0.6.0 – v0.7.1',
    date: '2026-10-24 ~ 11-17',
    title: '协同论文写作核心闭环',
    titleEn: 'Core Collaborative Paper Writing Loop',
    summary: '确立 Word + LaTeX 双引擎协作基础，补全编译、检索、审阅与版本同步关键能力。',
    summaryEn: 'Established the dual Word + LaTeX collaboration core covering compilation, search, guest review, and version sync.',
    changes: [
      {
        category: 'feature',
        text: 'LaTeX 工作台上线 \\cite / \\ref 智能补全、跨文件搜索（Ctrl+Shift+F）、124 项 KaTeX 符号面板与版本历史 Diff/恢复。',
        textEn: 'Added \\cite / \\ref autocomplete, cross-file search (Ctrl+Shift+F), 124 KaTeX symbols, and snapshot diff/restore in LaTeX.',
      },
      {
        category: 'feature',
        text: '支持运行中中止 LaTeX 编译，以及按项目绑定远端 Git 仓库（HTTPS + PAT）进行推拉同步。',
        textEn: 'Added mid-flight LaTeX build cancellation and per-project remote Git push/pull sync (HTTPS + PAT).',
      },
      {
        category: 'feature',
        text: '新增 Word .docx 导入转为 LaTeX 工程、ONLYOFFICE 科研图表插入插件、投稿前体检与审稿回复信导出。',
        textEn: 'Added .docx-to-LaTeX import, ONLYOFFICE chart insertion plugin, preflight checks, and rebuttal export.',
      },
      {
        category: 'feature',
        text: '上线可配置有效期与下载权限的公开免登录 PDF 审阅链接，以及细粒度成员角色授权。',
        textEn: 'Launched guest PDF review links with configurable expiry and download permissions alongside granular member roles.',
      },
    ],
  },
]
