import { ArrowLeft, BookOpen } from 'lucide-react'
import { BrandMark } from '@/components/auth/AuthFrame'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { BRAND_NAME } from '@/lib/brand'
import { brandName, useI18n } from '@/lib/i18n'

/**
 * 在线用户手册页（#/manual）：匿名与登录态均可达，落地页与工作空间页脚可直达。
 * 内容与 docs/user-manual.md 保持同步（对应线上 v1.7.0）。
 */

const DOC_VERSION = 'v1.7.0'

const SECTIONS: { id: string; title: string; titleEn: string; items: string[]; itemsEn: string[] }[] = [
  {
    id: 'overview',
    title: '1. 平台定位与五分钟上手',
    titleEn: '1. Overview & 5-Minute Quickstart',
    items: [
      '研稿（Paper Studio）是面向科研团队与高校师生的 Word + LaTeX 协同论文写作平台，将正文写作、编译预览、术语检查、文献核验、回复信、AI 流式辅助与 MCP 接入整合在同一工作空间。',
      '1）登录与双语界面：访问首页点击「免注册一键体验」即可直接进入演示工作区，或使用邮箱/企业 OIDC 单点登录；顶栏支持一键切换中英双语界面。',
      '2）创建或导入项目：点击「新建项目」选择 Word 论文（中文期刊模板或上传 .docx）或 LaTeX 工程（空白 / 期刊与 cn_thesis 硕博学位论文模板 / ZIP 或 .docx 导入），也支持导入便携整档 .zip 进行跨实例迁移。',
      '3）撰写与预览：LaTeX 支持跨文件大纲、公式 KaTeX 实时预览、悬停提示与行内诊断；Word 支持 OnlyOffice 在线协同编辑、版本里程碑、段落 Diff 与非破坏式恢复。',
      '4）投稿导出与分享：LaTeX 支持「下载 PDF」「导出 Word」与干净「投稿打包」ZIP；Word 支持 PDF、DOCX 与返修包 ZIP；点击顶栏「分享」可邀请成员或生成免登录审阅链接。',
    ],
    itemsEn: [
      'Paper Studio is a collaborative Word + LaTeX academic writing platform for research teams, unifying drafting, PDF compilation, glossary checks, citation verification, rebuttal letters, streaming AI diffs, and MCP integration.',
      '1) Sign In & Bilingual UI: Click "Try Live Demo" on the landing page to explore immediately without sign-up, or log in via email or OIDC SSO. Switch between Chinese and English anytime in the top bar.',
      '2) Create or Import: Click "New Paper" to choose a Word journal template / upload .docx, or start a LaTeX project (blank, ACL/ICLR/IEEE/cn_thesis templates, ZIP, or .docx conversion), or import a portable .zip archive.',
      '3) Write & Preview: LaTeX provides cross-file outlines, live KaTeX math preview, hover cards, and inline build diagnostics. Word offers OnlyOffice collaborative editing, named milestones, paragraph diffs, and non-destructive rollback.',
      '4) Export & Share: Export LaTeX PDFs, converted Word files, or clean submission ZIPs; export Word PDFs, DOCX, and revision bundles; use the Share drawer to invite collaborators or create no-login PDF review links.',
    ],
  },
  {
    id: 'projects',
    title: '2. 项目管理、投稿计划与共享资产',
    titleEn: '2. Paper Projects, Submission Tracker & Shared Assets',
    items: [
      '列表与看板：支持表格列表与看板视图（支持跨阶段拖拽调整）；点击「列」可自定义显示写作阶段、负责人、投稿目标、学科领域、等级分区、投稿截止、标签与最后修改。',
      '检索与迁移：按 / 快捷键聚焦搜索，支持导出 CSV 项目清单，并支持导出/导入便携项目整档 .zip 完整迁移源码、文献与协作记录。',
      '投稿计划与月历：顶部「投稿计划」支持列表与截稿月历双视图，支持 Abstract / Full Paper / Rebuttal / Camera-Ready 多里程碑与 AoE (UTC-12) 截稿管理、导出 RFC 5545 .ics 订阅与站内提醒，支持一键复制项目；跨项目共享库支持搜索筛选并复用个人文献与 LaTeX 片段。',
    ],
    itemsEn: [
      'List & Board Views: Switch between table and drag-and-drop Kanban stage boards; customize columns for writing stage, owner, venue, field, rank, deadline, tags, and last modified.',
      'Search & Migration: Press / to focus search, export project inventories to CSV, and export/import portable .zip archives containing sources, bibliography, and collaboration history.',
      'Submission Calendar & Shared Assets: Track Abstract, Full Paper, Rebuttal, and Camera-Ready deadlines with AoE (UTC-12) support, export RFC 5545 .ics feeds, clone projects in one click, and search/reuse shared BibTeX entries and LaTeX snippets across projects.',
    ],
  },
  {
    id: 'latex',
    title: '3. LaTeX 论文工作台',
    titleEn: '3. LaTeX Paper Workbench',
    items: [
      '实时协同与建议模式：内置基于 Yjs CRDT 的多人实时同编（多色远程光标、个人独立 Ctrl+Z 撤销栈，断连自动降级 HTTP 乐观锁），并提供人工「建议模式（Track Changes）」供导师和审阅者提交行内增删改提案（严格不计入 AI 披露台账）。',
      '导航、截图识别与表格直粘：支持已打开文件 Tab 栏、Ctrl+P 快切、跨文件大纲（\\input/\\include）、全工程字数统计、截图转公式（含 KaTeX 预览）/三线表，以及 Excel/Word/网页表格本地直粘转 booktabs。',
      '悬停、定义跳转与三级诊断：光标入数学环境自动呈现 KaTeX 实时预览；悬停 \\cite/\\ref/\\includegraphics/术语表即时预览，支持 Ctrl+Click 跳转定义；三级编译诊断（错误/警告/溢出）与净字数分节浮层直达源码行，支持增强跨文件查找替换与 124 项符号面板。',
      '编译、返修高亮与投稿打包：支持 pdflatex / xelatex / lualatex（含 biber）与 SyncTeX 双向定位；支持里程碑打标、任意两里程碑 latexdiff 返修高亮 PDF、公开审阅 Diff 切换与划词批注、返修包三件套与干净投稿源码 ZIP，并支持图片资源改名联动更新 \\includegraphics 与远端 Git 推拉。',
    ],
    itemsEn: [
      'Real-Time Co-Editing & Track Changes: Built-in Yjs CRDT co-editing (colored cursors, per-user Ctrl+Z undo stacks, automatic HTTP optimistic-lock fallback) plus Human Track Changes (Suggesting Mode) for advisors and reviewers, strictly excluded from AI disclosure ledgers.',
      'Navigation, Screenshot OCR & Table Paste: Open file tabs, Ctrl+P quick switcher, cross-file outline (\\input/\\include), project-wide word counts, screenshot-to-LaTeX (equations with KaTeX preview & booktabs tables), and zero-latency Excel/Word/HTML table paste.',
      'Hover, Go-to-Definition & 3-Level Diagnostics: Automatic KaTeX preview inside math blocks; hover previews and Ctrl+Click go-to-definition for \\cite, \\ref, \\input, and labels; error/warning/badbox inline squiggles, net section word-count breakdown, cross-file find/replace, and a 124-symbol palette.',
      'Build, Latexdiff & Submission ZIP: pdflatex / xelatex / lualatex (+ biber) with SyncTeX; named milestones, any-two-version latexdiff highlight PDFs, public review diff-view & text-selection comments, 3-piece revision kits, clean submission ZIPs, image rename with \\includegraphics updates, and Git push/pull.',
    ],
  },
  {
    id: 'word',
    title: '4. Word 论文工作台',
    titleEn: '4. Word Paper Workbench',
    items: [
      '在线协同编辑：保留期刊模板页眉、分栏与可编辑数学公式，支持字数统计与修订跟踪。',
      '里程碑、段落 Diff 与恢复：点击「保存」生成服务端版本快照，在「版本」抽屉支持为里程碑命名、对比任意两版段落级 Diff、二步确认非破坏式恢复（自动保留当前快照），以及下载历史 .docx 或上传本地稿件覆盖。',
      '导出、体检与返修：顶部支持一键导出 PDF、保存并下载 Word、导出 Word 返修包 ZIP、运行投稿检查（jcip-preflight / cn-general / double-blind）以及处理来自公开审阅链接的页级批注。',
    ],
    itemsEn: [
      'Online Collaborative Editing: Preserves journal template headers, columns, and editable OMML equations with word counts and tracked changes.',
      'Milestones, Paragraph Diff & Rollback: Save server-side snapshots, label milestones, inspect paragraph-level diffs between any two versions, perform non-destructive two-step restores, and download or replace .docx revisions.',
      'Export, Preflight & Revision Kits: One-click PDF export, DOCX download, Word revision bundle ZIP, preflight checks (jcip-preflight / cn-general / double-blind), and page-anchored public review comments.',
    ],
  },
  {
    id: 'library-preflight',
    title: '5. 文献阅读器、术语表与回复信',
    titleEn: '5. Literature Reader, Glossary & Rebuttal',
    items: [
      '文献抽取、阅读器与核验：支持上传/拖拽论文 PDF 自动抽取 DOI/arXiv/标题并联网补全题录，支持文献全文 PDF 归档与分栏对照阅读；「真实性核验」通过 Crossref / OpenAlex / arXiv 校验标题、作者与撤稿状态，并支持 arXiv 预印本一键「升级正式版」与 Zotero 同步。',
      '术语表与出版级投稿体检：支持项目术语表与符号规范（从 .tex 自动扫描缩略语与自定义宏、编辑器补全悬停与一致性拦截）；submission-readiness 规则集确定性核查伦理/基金/数据声明、图表双向呼应与文献健康度，支持内联一键发起 AI 修复提案。',
      '审稿回复信与模拟同行评审：支持投稿前 AI 模拟审稿预演并勾选转入回复信或待办 Issue；支持审稿意见拆条跟踪、外部批注一键纳入、AI 流式起草建议回复，以及导出 DOCX / TeX / MD 三种格式回复信。',
    ],
    itemsEn: [
      'Extraction, PDF Reader & Verification: Drag-and-drop paper PDFs to extract DOIs/arXiv IDs/titles and enrich metadata; archive PDFs for split-pane reading; verify authenticity and retraction status via Crossref / OpenAlex / arXiv; upgrade arXiv preprints to published venues and sync with Zotero.',
      'Glossary & Publication Preflight: Maintain project terminology and notation conventions (auto-scanning acronyms/macros from .tex, editor autocomplete/hover, consistency checks) alongside deterministic submission-readiness checks for ethics/funding/data statements, figure/table cross-references, and inline AI fix proposals.',
      'Rebuttal & Simulated Peer Review: Run AI simulated peer reviews before submission and promote selected points into rebuttal items or Issues; break down reviewer points, draft responses with streaming AI, and export DOCX, TeX, or Markdown letters.',
    ],
  },
  {
    id: 'ai-collab',
    title: '6. AI 助手、MCP 接入、科研图表与管理',
    titleEn: '6. AI Assistant, MCP Integration, Charts & Admin',
    items: [
      '行内 AI Diff、7 出版商 AI Card 与 MCP：支持行内红删绿增 Diff（Tab/Alt+Y 采纳、Alt+N 拒绝、敏感数值二次确认）、选区悬浮微条、/ Slash 命令与流式润色/翻译；支持导出 IEEE/ACM/Elsevier/Springer/NeurIPS/中文学位论文/通用 7 套 AI 使用披露与 AI Card JSON；开放 PAT（ps_pat_...）与原生 MCP Server（POST /api/mcp），严格遵循 Proposal-Only 契约。',
      '10 类科研图表与 Vision 识图：支持热力图、箱线图、雷达图、小提琴图、森林图、水平分组柱状图等 10 类图表，支持图片截图识图还原数据表、300/600 DPI PNG 与矢量 PDF/SVG 发布，以及 Excalidraw 方法架构图画布。',
      '协同与站点管理：支持成员分级权限、编辑器在线协同头像（Presence）、免登录审阅链接、站内通知铃铛与 SMTP 邮件提醒；在 #/account 管理个人 AI/PAT，管理员在 #/admin 可配置 OIDC 单点登录、注册白名单与邀请码、AI 配额、模板库与数据健康体检/SQLite 热备。',
    ],
    itemsEn: [
      'Inline AI Diff, 7 Publisher AI Cards & MCP: Red/green inline diffs in LaTeX (Tab/Alt+Y accept, Alt+N reject, two-step confirmation for protected values), selection floating toolbar, / slash commands, and streaming edits; export 7 publisher AI disclosure templates & AI Card JSON; issue PAT tokens (ps_pat_...) for the native MCP Server (POST /api/mcp) under a strict Proposal-Only contract.',
      '10 Scientific Chart Types & Vision OCR: Generate heatmaps, boxplots, radar, violin, forest, grouped horizontal bar charts and more; extract data tables from screenshots via Vision OCR; export 300/600 DPI PNG and vector PDF/SVG, or draw method diagrams in Excalidraw.',
      'Collaboration & Administration: Role-based ACLs, presence avatars, guest review links, notification bell, and optional SMTP email alerts. Manage personal AI keys and PATs under #/account; site admins configure OIDC SSO, registration policies, AI budgets, templates, and SQLite hot backups under #/admin.',
    ],
  },
]

export function ManualPage() {
  const { isEn, locale, tr } = useI18n()
  return (
    <main id="main-content" tabIndex={-1} className="min-h-dvh bg-app text-fg" data-testid="manual-page">
      <header className="sticky top-0 z-sticky border-b border-border bg-panel/90 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-4xl items-center justify-between px-4">
          <a href="#/" className="flex items-center gap-2 text-sm font-semibold text-fg-strong">
            <BrandMark size="sm" className="size-6" />
            {isEn ? brandName(locale) : BRAND_NAME}
          </a>
          <div className="flex items-center gap-3 sm:gap-4 text-xs">
            <a href="#/changelog" className="text-fg-muted hover:text-fg">
              {tr('更新日志', 'Changelog')}
            </a>
            <a
              href="https://github.com/nghqqa/paper-studio/blob/main/docs/user-manual.md"
              target="_blank"
              rel="noreferrer"
              className="text-fg-muted hover:text-fg max-sm:hidden"
            >
              {tr('GitHub 原文', 'GitHub Source')}
            </a>
            <LanguageToggle />
            <a href="#/" className="inline-flex items-center gap-1 text-fg-muted hover:text-fg">
              <ArrowLeft className="size-3.5" aria-hidden />
              {tr('返回', 'Back')}
            </a>
          </div>
        </div>
      </header>
      <article className="mx-auto max-w-4xl px-4 py-10">
        <div className="flex items-center gap-2.5">
          <BookOpen className="size-6 text-primary" aria-hidden />
          <h1 className="text-2xl font-semibold text-fg-strong">{tr('研稿（Paper Studio）用户手册', 'Paper Studio User Manual')}</h1>
        </div>
        <p className="mt-2 text-xs text-fg-muted">
          {tr(`适用版本 ${DOC_VERSION} · Word + LaTeX 协同论文写作平台`, `Version ${DOC_VERSION} · Collaborative Word + LaTeX Academic Writing Platform`)}
        </p>
        <nav aria-label={tr('手册目录', 'Manual Contents')} className="mt-5 flex flex-wrap gap-2">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={`#manual-${s.id}`}
              onClick={(e) => {
                e.preventDefault()
                document.getElementById(`manual-${s.id}`)?.scrollIntoView({ behavior: 'smooth' })
              }}
              className="rounded-md border border-border bg-panel px-2.5 py-1 text-xs text-fg-muted hover:text-fg"
            >
              {isEn ? s.titleEn : s.title}
            </a>
          ))}
        </nav>
        <div className="mt-8 space-y-8">
          {SECTIONS.map((s) => (
            <section key={s.id} id={`manual-${s.id}`} className="scroll-mt-16 rounded-xl border border-border bg-panel p-5">
              <h2 className="text-base font-semibold text-fg-strong">{isEn ? s.titleEn : s.title}</h2>
              <ul className="mt-3 space-y-2">
                {(isEn ? s.itemsEn : s.items).map((p, i) => (
                  <li key={i} className="text-sm leading-7 text-fg-muted">
                    {p}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="mt-10 border-t border-border pt-4 text-xs text-fg-muted">
          {tr('完整 Markdown 版本同步维护于仓库', 'Full Markdown documentation is maintained in the repository at')}{' '}
          <code className="font-mono">docs/user-manual.md</code>
          {tr('。', '.')}
        </p>
      </article>
    </main>
  )
}
