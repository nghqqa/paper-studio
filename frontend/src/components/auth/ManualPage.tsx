import { ArrowLeft, BookOpen } from 'lucide-react'
import { BrandMark } from '@/components/auth/AuthFrame'
import { BRAND_NAME } from '@/lib/brand'

/**
 * 在线用户手册页（#/manual）：匿名与登录态均可达，落地页与工作空间页脚可直达。
 * 内容与 docs/user-manual.md 保持同步（对应线上 v1.4.2）。
 */

const DOC_VERSION = 'v1.4.2'

const SECTIONS: { id: string; title: string; items: string[] }[] = [
  {
    id: 'overview',
    title: '1. 平台定位与五分钟上手',
    items: [
      '研稿（Paper Studio）是面向科研团队与高校师生的 Word + LaTeX 协同论文写作平台，将正文写作、编译预览、术语检查、文献核验、回复信、AI 流式辅助与 MCP 接入整合在同一工作空间。',
      '1）登录与双语界面：访问首页点击「免注册一键体验」即可直接进入演示工作区，或使用邮箱/企业 OIDC 单点登录；顶栏支持一键切换中英双语界面。',
      '2）创建或导入项目：点击「新建项目」选择 Word 论文（中文期刊模板或上传 .docx）或 LaTeX 工程（空白 / 期刊与 cn_thesis 硕博学位论文模板 / ZIP 或 .docx 导入），也支持导入便携整档 .zip 进行跨实例迁移。',
      '3）撰写与预览：LaTeX 支持跨文件大纲、公式 KaTeX 实时预览、悬停提示与行内诊断；Word 支持 OnlyOffice 在线协同编辑、版本里程碑、段落 Diff 与非破坏式恢复。',
      '4）投稿导出与分享：LaTeX 支持「下载 PDF」「导出 Word」与干净「投稿打包」ZIP；Word 支持 PDF、DOCX 与返修包 ZIP；点击顶栏「分享」可邀请成员或生成免登录审阅链接。',
    ],
  },
  {
    id: 'projects',
    title: '2. 项目管理、投稿计划与共享资产',
    items: [
      '列表与看板：支持表格列表与看板视图（支持跨阶段拖拽调整）；点击「列」可自定义显示写作阶段、负责人、投稿目标、学科领域、等级分区、投稿截止、标签与最后修改。',
      '检索与迁移：按 / 快捷键聚焦搜索，支持导出 CSV 项目清单，并支持导出/导入便携项目整档 .zip 完整迁移源码、文献与协作记录。',
      '投稿计划与月历：顶部「投稿计划」支持列表与截稿月历双视图，自动高亮临近截止论文，支持导出 RFC 5545 .ics 日历订阅与站内截稿提醒；跨项目共享库支持复用个人文献与常用 LaTeX 片段。',
    ],
  },
  {
    id: 'latex',
    title: '3. LaTeX 论文工作台',
    items: [
      '导航与效率增强：支持已打开文件 Tab 栏、Ctrl+P 快速切换文件、跨文件大纲（\\input/\\include）、全工程字数统计、Ctrl+/ 行注释切换、环境/章节折叠与剪贴板/拖放上传插图。',
      '公式、悬停与行内诊断：光标入数学环境自动呈现 KaTeX 实时预览；悬停 \\cite/\\ref/\\includegraphics/术语表即时展示题录、公式或图注上下文与缩略图；编译诊断直接以波浪线标示源码行并可触发 AI 修复，多人保存冲突提供对比合并弹窗。',
      '搜索、符号与三线表：提供跨文件「搜索」、当前文件「查找替换」（Ctrl+F / Ctrl+H）、124 个 LaTeX 符号面板以及 CSV/TSV 三线表（booktabs）生成器（列极值自动加粗或下划线）。',
      '编译、返修高亮与投稿打包：支持 pdflatex / xelatex / lualatex（含 biber）与 SyncTeX 双向定位；支持里程碑打标、latexdiff 返修高亮 PDF、返修包三件套（终稿 PDF + Diff PDF + 回复信）以及干净投稿源码 ZIP（去 % 注释保 \\% 与代码环境、附 .bbl、裁剪未引用图片），并支持远端 Git 推拉。',
    ],
  },
  {
    id: 'word',
    title: '4. Word 论文工作台',
    items: [
      '在线协同编辑：保留期刊模板页眉、分栏与可编辑数学公式，支持字数统计与修订跟踪。',
      '里程碑、段落 Diff 与恢复：点击「保存」生成服务端版本快照，在「版本」抽屉支持为里程碑命名、对比任意两版段落级 Diff、二步确认非破坏式恢复（自动保留当前快照），以及下载历史 .docx 或上传本地稿件覆盖。',
      '导出、体检与返修：顶部支持一键导出 PDF、保存并下载 Word、导出 Word 返修包 ZIP、运行投稿检查（jcip-preflight / cn-general / double-blind）以及处理来自公开审阅链接的页级批注。',
    ],
  },
  {
    id: 'library-preflight',
    title: '5. 文献阅读器、术语表与回复信',
    items: [
      '文献抽取、阅读器与核验：支持上传/拖拽论文 PDF 自动抽取 DOI/arXiv/标题并联网补全题录，支持文献全文 PDF 归档与分栏对照阅读；「真实性核验」通过 Crossref / OpenAlex / arXiv 校验标题、作者与撤稿状态，并支持 arXiv 预印本一键「升级正式版」与 Zotero 同步。',
      '术语表与投稿体检：支持项目术语表与符号规范（从 .tex 自动扫描缩略语与自定义宏、编辑器补全悬停与一致性拦截）；LaTeX 新增 submission-readiness（投稿就绪度体检）及未使用图片/连字符检查。',
      '审稿回复信（Rebuttal）：支持审稿意见拆条跟踪、外部批注一键转 Issue 或纳入回复信、AI 流式起草建议回复，以及导出 DOCX / TeX / MD 三种格式回复信。',
    ],
  },
  {
    id: 'ai-collab',
    title: '6. AI 助手、MCP 接入、科研图表与管理',
    items: [
      'AI 流式助手与 MCP 开放接入：支持 SSE 流式生成、中英学术互译、多轮微调（refine）、文献精读与真实文献卡片引用注入；开放个人访问令牌（PAT）与原生 MCP Server（POST /api/mcp），外部智能体与 AI 修改均严格遵循 Proposal-Only Diff 提案制，并支持一键生成中英双语 AI 使用披露声明。',
      '10 类科研图表与 Vision 识图：支持热力图、箱线图、雷达图、小提琴图、森林图、水平分组柱状图等 10 类图表，支持图片截图识图还原数据表、300/600 DPI PNG 与矢量 PDF/SVG 发布，以及 Excalidraw 方法架构图画布。',
      '协同与站点管理：支持成员分级权限、编辑器在线协同头像（Presence）、免登录审阅链接（含脱敏修订摘要与下载/复制策略）与站内通知铃铛；在 #/account 管理个人 AI/PAT，管理员在 #/admin 可配置 OIDC 单点登录、注册控制、AI 配额、模板库与数据健康体检/SQLite 热备。',
    ],
  },
]

export function ManualPage() {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-dvh bg-app text-fg" data-testid="manual-page">
      <header className="sticky top-0 z-sticky border-b border-border bg-panel/90 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-4xl items-center justify-between px-4">
          <a href="#/" className="flex items-center gap-2 text-sm font-semibold text-fg-strong">
            <BrandMark size="sm" className="size-6" />
            {BRAND_NAME}
          </a>
          <div className="flex items-center gap-4 text-xs">
            <a href="#/changelog" className="text-fg-muted hover:text-fg">
              更新日志
            </a>
            <a
              href="https://github.com/nghqqa/paper-studio/blob/main/docs/user-manual.md"
              target="_blank"
              rel="noreferrer"
              className="text-fg-muted hover:text-fg"
            >
              GitHub 原文
            </a>
            <a href="#/" className="inline-flex items-center gap-1 text-fg-muted hover:text-fg">
              <ArrowLeft className="size-3.5" aria-hidden />
              返回
            </a>
          </div>
        </div>
      </header>
      <article className="mx-auto max-w-4xl px-4 py-10">
        <div className="flex items-center gap-2.5">
          <BookOpen className="size-6 text-primary" aria-hidden />
          <h1 className="text-2xl font-semibold text-fg-strong">研稿（Paper Studio）用户手册</h1>
        </div>
        <p className="mt-2 text-xs text-fg-muted">适用版本 {DOC_VERSION} · Word + LaTeX 协同论文写作平台</p>
        <nav aria-label="手册目录" className="mt-5 flex flex-wrap gap-2">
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
              {s.title}
            </a>
          ))}
        </nav>
        <div className="mt-8 space-y-8">
          {SECTIONS.map((s) => (
            <section key={s.id} id={`manual-${s.id}`} className="scroll-mt-16 rounded-xl border border-border bg-panel p-5">
              <h2 className="text-base font-semibold text-fg-strong">{s.title}</h2>
              <ul className="mt-3 space-y-2">
                {s.items.map((p, i) => (
                  <li key={i} className="text-sm leading-7 text-fg-muted">
                    {p}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="mt-10 border-t border-border pt-4 text-xs text-fg-muted">
          完整 Markdown 版本同步维护于仓库 <code className="font-mono">docs/user-manual.md</code>。
        </p>
      </article>
    </main>
  )
}
