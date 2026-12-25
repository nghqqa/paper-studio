import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  FileText,
  GraduationCap,
  Landmark,
  Mail,
  Menu,
  MessageSquare,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BrandMark } from '@/components/auth/AuthFrame'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { brandCopyright, brandTagline, brandTitle } from '@/lib/brand'
import { brandNameFull, useI18n } from '@/lib/i18n'
import { enterWorkspace } from '@/components/auth/session'
import { useStudio } from '@/store'
import paperLatexImg from '@/assets/lp/paper-latex.webp'
import paperWordImg from '@/assets/lp/paper-word.webp'
import paperProjectsImg from '@/assets/lp/paper-projects.webp'

/**
 * 产品落地页（anon 访客入口）：
 * - 克制交替底色（bg-panel / bg-sunken），兼容浅色与深色系统主题
 * - 面向研究生与导师使用清晰学术语言，工程与部署细节收折于「开发者与部署说明」
 * - 移动端提供完整折叠导航菜单，免注册体验与工作台入口清晰分层
 */

const FEATURES: ReadonlyArray<{
  icon: typeof FileText
  title: string
  titleEn: string
  desc: string
  descEn: string
}> = [
  {
    icon: FileText,
    title: '熟悉的 Word 期刊模板',
    titleEn: 'Native Word Templates',
    desc: '直接打开完整 DOCX 模板写作，公式、标题、页眉与分栏原样保留，改完随时导出标准稿件。',
    descEn: 'Write directly in full DOCX templates with equations, headings, headers, and columns preserved.',
  },
  {
    icon: BookOpenCheck,
    title: 'LaTeX 实时协同与编译预览',
    titleEn: 'Real-Time LaTeX & Preview',
    desc: '支持 Yjs 多人实时同编、多色光标与自动保存，内置实时 PDF 预览、行内 AI Diff、截图转公式/三线表与报错直达源码行。',
    descEn: 'Yjs CRDT real-time LaTeX co-editing with colored cursors, auto-save, live PDF preview, inline AI diffs, screenshot-to-LaTeX, and inline diagnostics.',
  },
  {
    icon: RefreshCw,
    title: '文献核验、图表与合规披露',
    titleEn: 'Citations, Figures & Compliance',
    desc: '导入 PDF 抽题录并核验真伪，内置 10 类科研图表、投稿就绪度体检、7 套出版商 AI Card 披露与模拟审稿回复信。',
    descEn: 'Extract and fact-check references, plot 10 chart types, run publication preflight checks, export 7 publisher AI disclosure cards, and manage rebuttals.',
  },
  {
    icon: MessageSquare,
    title: '批注、建议模式与安全协作',
    titleEn: 'Track Changes & Collaboration',
    desc: '按项目权限邀请合作者实时同编、使用人工建议模式（Track Changes）审改或按行批注，所有 AI 与人工建议均须作者确认。',
    descEn: 'Collaborate with per-project permissions, human Track Changes suggesting mode, and line comments — every AI or human edit requires author confirmation.',
  },
  {
    icon: Users,
    title: '论文与投稿计划',
    titleEn: 'Submission Planning',
    desc: '区分 Word 与 LaTeX 论文进度，集中跟踪目标期刊、截稿日历与跨项目共享文献片段。',
    descEn: 'Track Word & LaTeX manuscripts, target venues, deadline calendars, and reusable citation snippets in one place.',
  },
  {
    icon: Server,
    title: '数据自主、私有部署',
    titleEn: 'Self-Hosted Control',
    desc: '支持团队独立部署，文稿、历史版本与批注记录都留在自有服务器，管理员可维护专属模板。',
    descEn: 'Deploy on your own infrastructure so manuscripts, versions, and comments stay completely under your control.',
  },
]

const VIEW_POINTS: ReadonlyArray<[string, string]> = [
  ['内置中文学术 Word 模板，管理员可上传团队或目标期刊原件', 'Includes built-in academic Word templates and lets admins upload custom journal originals'],
  ['输入 LaTeX 即可插入并再次编辑原生 Word 数学公式', 'Converts LaTeX input into native editable Word equations'],
  ['支持保存重要版本里程碑、段落对比与随时回退', 'Named version milestones, paragraph comparisons, and safe rollback'],
  ['导出标准 DOCX，保留正文、公式、页眉与分栏版式', 'Exports standard DOCX preserving text, math, headers, and columns'],
]

const REVIEW_POINTS: ReadonlyArray<[string, string]> = [
  ['区分 Word 与 LaTeX 项目，列表和看板自由切换', 'Distinguishes Word & LaTeX manuscripts across list and Kanban views'],
  ['集中查看截稿月历，提前把握期刊与会议节点', 'Track submission deadlines clearly across journals and conferences'],
  ['按项目权限分配编辑、审阅或只读角色，共享常用文献', 'Assign editor, reviewer, or viewer roles and reuse shared citations across papers'],
  ['归档已完成论文，支持整项目打包迁移与误删恢复', 'Archive completed papers, export portable bundles, or restore from trash'],
]

const PERSONAS = [
  {
    icon: FileText,
    title: '学生 / 研究生',
    titleEn: 'Students & Researchers',
    desc: '自动保存与实时预览减少打断，报错直达源码行，专注把论文写顺',
    descEn: 'Auto-save, live PDF preview, and inline diagnostics help you stay in flow.',
  },
  {
    icon: GraduationCap,
    title: '导师',
    titleEn: 'Advisors',
    desc: '只读审阅不担心误改原稿，按行批注并跟踪每一轮修改答复',
    descEn: 'Review safely without altering source files, leaving line-level comments and replies.',
  },
  {
    icon: Users,
    title: '科研团队',
    titleEn: 'Research Teams',
    desc: '稿件、图表、文献与审稿记录收在同一处，进度透明可追溯',
    descEn: 'Keep manuscripts, figures, references, and review logs together and traceable.',
  },
  {
    icon: Server,
    title: '自部署团队',
    titleEn: 'Self-Hosters',
    desc: '开源可私有化运行，编译与存储都在自己掌握的服务器内',
    descEn: 'Open source and self-hosted: compilation and data remain on your own machine.',
  },
]

const FAQ: ReadonlyArray<[string, string, string, string]> = [
  [
    '研稿是做什么的？',
    '研稿面向科研团队，支持 Word 期刊模板、原生数学公式、LaTeX 多人实时协同与 PDF 预览，并统一管理论文项目、投稿计划和团队审阅协作。',
    'What is Paper Studio?',
    'Paper Studio is an academic writing and review workspace for research teams, supporting Word journal templates, editable equations, real-time collaborative LaTeX with PDF preview, submission tracking, and team review workflows.',
  ],
  [
    '哪些人适合用研稿？',
    '研究生、导师、个人作者与科研团队。作者负责写作和修订，合作者可按项目权限实时协同编辑、使用建议模式审改或只读批注，共同完成投稿前的迭代。',
    'Who is Paper Studio built for?',
    'Graduate students, advisors, independent authors, and research labs. Authors write and revise while collaborators co-edit in real time, propose edits in suggesting mode, or leave comments based on per-project permissions.',
  ],
  [
    '支持多人实时协同和导师审改吗？',
    '支持。LaTeX 工程内置基于 Yjs CRDT 的多人实时协同，支持多色远程光标与个人独立撤销栈，网络受限时自动平滑降级；同时提供人工「建议模式（Track Changes）」，审阅者与导师提交的增删改建议以行内对比呈现，需作者确认才写入正文，且严格排除在 AI 使用披露台账之外。',
    'Does it support real-time collaboration and advisor track changes?',
    'Yes. LaTeX projects include Yjs CRDT real-time co-editing with colored collaborator cursors, per-user undo stacks, and automatic HTTP fallback. Human Track Changes (Suggesting Mode) lets advisors and reviewers propose inline additions, edits, and deletions that require author confirmation and are strictly excluded from AI usage disclosure ledgers.',
  ],
  [
    '能保证论文录用吗？',
    '不能。研稿只提供写作、编译与批注协作工具，不构成学术评价或录用保证；论文质量与投稿决策由作者与导师把握。',
    'Does it guarantee paper acceptance?',
    'No. Paper Studio provides writing, typesetting, and collaboration tools—it does not evaluate scholarly merit or guarantee acceptance. Authors and advisors remain responsible for research quality and submission decisions.',
  ],
  [
    '我的论文数据安全吗？',
    '论文与批注数据存于部署方自有存储，项目按成员角色授权，LaTeX 编译运行在受限沙箱内。若启用远端 AI 服务，仅按部署方或个人配置发送选定内容，AI 绝不静默覆盖正文。',
    'Is my manuscript data safe?',
    'Manuscripts and comments stay on the deploying organization\'s storage with role-based access control and sandboxed LaTeX builds. If a remote AI provider is enabled, only selected content is sent per your settings and AI never silently overwrites manuscripts.',
  ],
  [
    '支持哪些内容？',
    '可以导入 DOCX、LaTeX ZIP 工程或便携项目归档，也可以选择内置中文学术 Word 模板、cn_thesis 硕博学位论文模板及 ACL、ICLR、IEEE 等 LaTeX 示例；内置行内 AI 差异对比与快捷命令、截图转公式/三线表与表格直粘、10 类科研图表与方法图、文献 PDF 抽取与真实性核验、Zotero 同步、项目术语表、投稿就绪度体检与 7 套出版商 AI Card 披露导出、模拟同行评审、多轮审稿回复、OIDC 单点登录及 MCP 开放接入。管理员可上传和管理团队模板。',
    'What formats and workflows are supported?',
    'Import DOCX files, LaTeX ZIP projects, or portable project archives, or start from built-in Chinese academic Word templates, cn_thesis thesis templates, and ACL/ICLR/IEEE LaTeX starters. Includes inline AI diff & slash commands, screenshot-to-LaTeX & rich table paste, 10 scientific charts & Excalidraw diagrams, PDF reference extraction & fact-checking, Zotero sync, project glossaries, submission preflight & 7 publisher AI Card exports, simulated peer review, multi-round rebuttal tools, OIDC SSO, and MCP integration. Admins can upload and manage team templates.',
  ],
]

function SectionHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <h2 className="text-balance text-2xl font-semibold tracking-tight text-fg-strong md:text-3xl">{title}</h2>
      {subtitle && <p className="mx-auto mt-3 max-w-xl text-balance text-sm leading-6 text-fg-muted md:text-base">{subtitle}</p>}
    </div>
  )
}

function ScreenshotFrame({
  src,
  alt,
  caption,
  eager = false,
}: {
  src: string
  alt: string
  caption?: string
  eager?: boolean
}) {
  return (
    <figure className="m-0">
      <div className="overflow-hidden rounded-xl border border-border bg-panel shadow-md dark:border-border-strong dark:shadow-2xl">
        <img
          src={src}
          alt={alt}
          width={1280}
          height={720}
          className="block aspect-video w-full bg-sunken object-cover object-top"
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : undefined}
          decoding="async"
        />
      </div>
      {caption && <figcaption className="mt-3 text-center text-xs text-fg-muted">{caption}</figcaption>}
    </figure>
  )
}

export function LandingPage() {
  const { locale, isEn, tr } = useI18n()
  const siteContact = useStudio((s) => s.siteContact)
  const demoMode = useStudio((s) => s.demoMode)
  const [demoBusy, setDemoBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const contactEmail = siteContact.email || import.meta.env.VITE_CONTACT_EMAIL || ''
  const contactWechat = siteContact.wechat || ''
  const contactNote = siteContact.note || ''

  useEffect(() => {
    document.title = brandTitle(locale)
  }, [locale])

  const onDemoEnter = async () => {
    setDemoBusy(true)
    try {
      const ok = await useStudio.getState().demoLogin()
      if (ok) await enterWorkspace('showcase-demo')
    } finally {
      setDemoBusy(false)
    }
  }

  return (
    <main className="min-h-dvh bg-panel text-fg">
      {/* 顶栏 */}
      <header className="sticky top-0 z-sticky border-b border-border bg-panel/95 backdrop-blur-md">
        <div className="mx-auto flex h-12 max-w-5xl items-center gap-2.5 px-4">
          <a href="#/" className="flex items-center gap-2 text-fg-strong hover:opacity-85">
            <BrandMark size="sm" />
            <span className="text-sm font-semibold">{isEn ? 'Paper Studio' : '研稿'}</span>
            {!isEn && <span className="text-xs text-fg-muted max-sm:hidden">· Paper Studio</span>}
          </a>
          <nav className="ml-auto flex items-center gap-2.5 sm:gap-4" aria-label={tr('页面导航', 'Site navigation')}>
            <a href="#features" className="text-sm text-fg-muted transition-colors hover:text-fg max-md:hidden">{tr('功能', 'Features')}</a>
            <a href="#scenes" className="text-sm text-fg-muted transition-colors hover:text-fg max-md:hidden">{tr('场景', 'Workflows')}</a>
            <a href="#faq" className="text-sm text-fg-muted transition-colors hover:text-fg max-md:hidden">{tr('常见问题', 'FAQ')}</a>
            <a href="#/changelog" className="text-sm text-fg-muted transition-colors hover:text-fg max-md:hidden" data-testid="landing-nav-changelog">{tr('更新日志', 'Changelog')}</a>
            <a href="https://github.com/nghqqa/paper-studio" target="_blank" rel="noreferrer" className="text-sm text-fg-muted transition-colors hover:text-fg max-lg:hidden">GitHub</a>
            <LanguageToggle />
            <a href="#/login" className="text-sm text-fg-muted transition-colors hover:text-fg max-sm:hidden">{tr('登录', 'Sign In')}</a>
            <Button asChild size="sm">
              <a href="#/login">{tr('进入工作台', 'Workspace')}</a>
            </Button>
            <button
              type="button"
              className="inline-flex size-8 items-center justify-center rounded-md border border-border text-fg hover:bg-hover md:hidden"
              aria-label={menuOpen ? tr('收起菜单', 'Close menu') : tr('展开菜单', 'Open menu')}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? <X className="size-4" aria-hidden /> : <Menu className="size-4" aria-hidden />}
            </button>
          </nav>
        </div>
        {menuOpen && (
          <nav className="border-t border-border bg-panel px-4 py-2 md:hidden" aria-label={tr('移动端菜单', 'Mobile menu')}>
            <div className="flex flex-col">
              <a href="#features" className="flex h-touch items-center text-sm text-fg hover:text-primary" onClick={() => setMenuOpen(false)}>{tr('功能', 'Features')}</a>
              <a href="#scenes" className="flex h-touch items-center text-sm text-fg hover:text-primary" onClick={() => setMenuOpen(false)}>{tr('场景', 'Workflows')}</a>
              <a href="#faq" className="flex h-touch items-center text-sm text-fg hover:text-primary" onClick={() => setMenuOpen(false)}>{tr('常见问题', 'FAQ')}</a>
              <a href="#/manual" className="flex h-touch items-center text-sm text-fg hover:text-primary" onClick={() => setMenuOpen(false)}>{tr('使用手册', 'User Manual')}</a>
              <a href="#/changelog" className="flex h-touch items-center text-sm text-fg hover:text-primary" onClick={() => setMenuOpen(false)}>{tr('更新日志', 'Changelog')}</a>
              <a href="https://github.com/nghqqa/paper-studio" target="_blank" rel="noreferrer" className="flex h-touch items-center text-sm text-fg-muted hover:text-fg" onClick={() => setMenuOpen(false)}>GitHub</a>
              <a href="#/login" className="mt-1 flex h-touch items-center border-t border-border text-sm font-medium text-primary hover:opacity-85" onClick={() => setMenuOpen(false)}>{tr('登录', 'Sign In')}</a>
            </div>
          </nav>
        )}
      </header>

      {/* 01 · Hero 首屏（bg-panel） */}
      <section className="bg-panel">
        <div className="mx-auto flex max-w-5xl flex-col items-center px-4 pb-12 pt-10 text-center sm:pt-14 md:pb-16 md:pt-16">
          <p className="text-xs font-medium tracking-wide text-primary">
            {tr('开源自托管 · 论文协作工作空间', 'Open-source & self-hosted · Academic workspace')}
          </p>
          <h1 className="mt-3 text-balance text-3xl font-semibold tracking-tight text-fg-strong sm:text-4xl md:text-5xl">
            {brandNameFull(locale)}
            <span className="mt-2 block text-lg font-normal text-fg-muted sm:text-xl md:text-2xl">
              {isEn
                ? brandTagline(locale)
                : '把 Word 期刊模板与 LaTeX 工程，收进同一个项目。'}
            </span>
          </h1>
          <p className="mt-4 max-w-xl text-balance text-sm leading-6 text-fg-muted sm:text-base">
            {isEn
              ? 'Keep equations, citations, advisor comments, submission deadlines, and version snapshots organized around a single manuscript.'
              : '公式、文献、导师批注、投稿计划与历史版本收于同一篇论文，自动化仅作辅助，最终内容由作者确认。'}
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            {demoMode ? (
              <>
                <Button
                  size="lg"
                  loading={demoBusy}
                  loadingLabel={tr('进入体验中…', 'Opening Demo…')}
                  onClick={() => void onDemoEnter()}
                  data-testid="landing-demo-btn"
                >
                  <Sparkles className="size-4" aria-hidden /> {tr('免注册一键体验', 'Try Live Demo')}
                </Button>
                <Button asChild variant="secondary" size="lg">
                  <a href="#/login">
                    {tr('开始使用', 'Get Started')} <ArrowRight className="size-4" aria-hidden />
                  </a>
                </Button>
              </>
            ) : (
              <>
                <Button asChild size="lg">
                  <a href="#/login">
                    {tr('开始使用', 'Get Started')} <ArrowRight className="size-4" aria-hidden />
                  </a>
                </Button>
                <Button asChild variant="secondary" size="lg">
                  <a href="#features">{tr('了解功能', 'Explore Features')}</a>
                </Button>
              </>
            )}
          </div>
          <div className="mt-10 w-full max-w-4xl">
            <ScreenshotFrame
              src={paperLatexImg}
              alt={tr('研稿 LaTeX 论文工作台：工程文件、源码和论文 PDF 预览', 'Paper Studio LaTeX Workspace: project files, source editor, and live PDF preview')}
              caption={tr('LaTeX 论文工作台 · 期刊模板与实时 PDF 预览', 'LaTeX Workspace · Journal & conference templates with live PDF preview')}
              eager
            />
          </div>
        </div>
      </section>

      {/* 02 · Word 期刊模板深介（bg-sunken） */}
      <section className="bg-sunken">
        <div className="mx-auto grid max-w-5xl items-center gap-8 px-4 py-14 md:grid-cols-2 md:gap-12 md:py-20">
          <ScreenshotFrame
            src={paperWordImg}
            alt={tr('研稿 Word 论文工作台：中文期刊模板与原生文档编辑', 'Paper Studio Word Workspace: journal templates and native document editing')}
          />
          <div>
            <h2 className="text-balance text-xl font-semibold text-fg-strong md:text-2xl">
              {tr('熟悉的 Word，完整的期刊模板', 'Familiar Word, Full Journal Templates')}
            </h2>
            <p className="mt-2.5 text-sm leading-6 text-fg-muted">
              {tr(
                '直接从期刊原件开始写作，正文、公式、标题和分栏都留在标准 DOCX 中。',
                'Start from authentic journal DOCX originals with equations, headings, and multi-column layouts preserved.',
              )}
            </p>
            <ul className="mt-5 space-y-2.5">
              {VIEW_POINTS.map(([zh, en]) => (
                <li key={zh} className="flex gap-2.5 text-sm leading-6 text-fg">
                  <CheckCircle2 className="mt-1 size-4 shrink-0 text-primary" aria-hidden />
                  <span>{isEn ? en : zh}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 03 · 六项核心能力（bg-panel） */}
      <section id="features" className="scroll-mt-14 bg-panel">
        <div className="mx-auto max-w-5xl px-4 py-14 md:py-20">
          <SectionHeading
            title={tr('写作、编译、批注，一个项目收拢', 'Write, Compile, and Review in One Project')}
            subtitle={tr(
              '从创建模板到导师审阅闭环，把精力留在研究本身，而不是来回切工具和整理文件。',
              'From starter templates to advisor review loops, spend less time juggling files and more time on research.',
            )}
          />
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-xl bg-sunken p-5">
                <f.icon className="size-5 text-primary" aria-hidden />
                <h3 className="mt-3 text-sm font-semibold text-fg-strong">{isEn ? f.titleEn : f.title}</h3>
                <p className="mt-1.5 text-sm leading-6 text-fg-muted">{isEn ? f.descEn : f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 04 · 项目与投稿计划深介（bg-sunken） */}
      <section className="bg-sunken">
        <div className="mx-auto grid max-w-5xl items-center gap-8 px-4 py-14 md:grid-cols-2 md:gap-12 md:py-20">
          <div className="md:order-2">
            <ScreenshotFrame
              src={paperProjectsImg}
              alt={tr('研稿论文项目列表：文档类型、所有者、投稿目标与截止日期', 'Paper Studio Project List: format, owner, target venue, and deadlines')}
            />
          </div>
          <div className="md:order-1">
            <h2 className="text-balance text-xl font-semibold text-fg-strong md:text-2xl">
              {tr('论文与投稿计划，一处管理', 'Papers & Submission Plans in One Place')}
            </h2>
            <p className="mt-2.5 text-pretty text-sm leading-6 text-fg-muted">
              {tr(
                '清楚列出每篇稿件的类型、负责人和截稿日期，团队安心衔接每轮审阅与返修。',
                'Keep formats, owners, and deadlines organized so your team can coordinate every review and revision round.',
              )}
            </p>
            <ul className="mt-5 space-y-2.5">
              {REVIEW_POINTS.map(([zh, en]) => (
                <li key={zh} className="flex gap-2.5 text-sm leading-6 text-fg">
                  <CheckCircle2 className="mt-1 size-4 shrink-0 text-primary" aria-hidden />
                  <span>{isEn ? en : zh}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 05 · 适用角色（bg-panel） */}
      <section id="scenes" className="scroll-mt-14 bg-panel">
        <div className="mx-auto max-w-5xl px-4 py-14 md:py-20">
          <SectionHeading
            title={tr('写作与审阅，各归其位', 'Built for Authors and Advisors Alike')}
            subtitle={tr(
              '学生专注写作不被打断，导师只读审阅不担心误改，每条批注与回复都有迹可循。',
              'Students stay in flow while advisors review safely in read-only mode, with every comment traceable.',
            )}
          />
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PERSONAS.map((p) => (
              <div key={p.title} className="rounded-xl bg-sunken p-5 text-center">
                <p.icon className="mx-auto size-5 text-primary" aria-hidden />
                <h3 className="mt-3 text-sm font-semibold text-fg-strong">{isEn ? p.titleEn : p.title}</h3>
                <p className="mt-1.5 text-xs leading-5 text-fg-muted">{isEn ? p.descEn : p.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 06 · 数据边界与开发者说明（bg-sunken） */}
      <section className="bg-sunken">
        <div className="mx-auto max-w-3xl px-4 py-12 md:py-16">
          <div className="flex flex-col items-center gap-4 text-center md:flex-row md:items-start md:text-left">
            <ShieldCheck className="size-8 shrink-0 text-primary" aria-hidden />
            <div>
              <h2 className="text-lg font-semibold text-fg-strong">
                {tr('私有部署，数据边界清晰', 'Self-Hosted with Clear Data Boundaries')}
              </h2>
              <p className="mt-1.5 max-w-[65ch] text-sm leading-6 text-fg-muted">
                {tr(
                  '论文、编译产物与批注记录保存在部署方自有存储，项目按成员角色授权。编译在本机或部署方配置的引擎上完成，数据去向完全由部署方掌控。',
                  'Manuscripts, build artifacts, and review logs remain on your own storage with per-project role permissions. Compilation runs locally or on your configured server.',
                )}
              </p>
            </div>
          </div>

          <details className="group mt-6 rounded-xl border border-border bg-panel px-5 py-3.5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-fg-strong [&::-webkit-details-marker]:hidden">
              <span>{tr('开发者与私有部署说明（协议、集成与架构）', 'Developer & Self-Hosting Details')}</span>
              <ChevronDown className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs leading-6 text-fg-muted">
              <p>
                {tr(
                  '开源协议: Apache-2.0。支持 Docker Compose 一键私有化部署、可选 Word 社区版引擎、企业 OIDC 单点登录、原生 MCP Server 开放接入、.ics 截稿订阅、latexdiff 返修包与 SQLite 一致性热备。',
                  'License: Apache-2.0. Supports Docker Compose self-hosting, optional ONLYOFFICE Word engine, enterprise OIDC SSO, native MCP Server, .ics deadline feeds, latexdiff revision kits, and consistent SQLite backups.',
                )}
              </p>
              <p className="flex flex-wrap gap-x-5 gap-y-1">
                <a href="https://github.com/nghqqa/paper-studio" target="_blank" rel="noreferrer" className="text-primary hover:underline">GitHub</a>
                <a href="https://github.com/nghqqa/paper-studio/releases" target="_blank" rel="noreferrer" className="text-primary hover:underline">{tr('版本发布', 'Releases')}</a>
                <a href="#/manual" className="text-primary hover:underline">{tr('使用手册', 'User Manual')}</a>
                <a href="#/changelog" className="text-primary hover:underline">{tr('更新日志', 'Changelog')}</a>
                <a href="/llms.txt" target="_blank" rel="noreferrer" className="text-primary hover:underline">llms.txt</a>
              </p>
            </div>
          </details>
        </div>
      </section>

      {/* 07 · FAQ（bg-panel） */}
      <section id="faq" className="scroll-mt-14 bg-panel">
        <div className="mx-auto max-w-3xl px-4 py-14 md:py-20">
          <SectionHeading title={tr('常见问题', 'Frequently Asked Questions')} />
          <div className="mt-8 divide-y divide-border border-y border-border">
            {FAQ.map(([q, a, qEn, aEn]) => (
              <details key={q} className="group py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-fg-strong [&::-webkit-details-marker]:hidden">
                  <span>{isEn ? qEn : q}</span>
                  <ChevronDown className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-180" aria-hidden />
                </summary>
                <p className="mt-3 text-sm leading-6 text-fg-muted">{isEn ? aEn : a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* 08 · 收尾 CTA（bg-sunken） */}
      <section className="bg-sunken">
        <div className="mx-auto flex max-w-5xl flex-col items-center px-4 py-14 text-center md:py-20">
          <GraduationCap className="size-8 text-primary" aria-hidden />
          <h2 className="mt-4 text-balance text-xl font-semibold text-fg-strong md:text-2xl">
            {tr('现在开始你的论文项目', 'Start Your Next Paper Today')}
          </h2>
          <p className="mt-2.5 max-w-lg text-balance text-sm text-fg-muted">
            {tr('登录或一键体验演示工作台，从内置期刊模板开始写作与审阅。', 'Open your workspace or launch the live demo with built-in journal templates.')}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg">
              <a href="#/login">
                {tr('进入工作台', 'Open Workspace')} <ArrowRight className="size-4" aria-hidden />
              </a>
            </Button>
            {demoMode && (
              <Button variant="secondary" size="lg" loading={demoBusy} loadingLabel={tr('进入体验中…', 'Opening Demo…')} onClick={() => void onDemoEnter()}>
                <Sparkles className="size-4" aria-hidden /> {tr('免注册一键体验', 'Try Live Demo')}
              </Button>
            )}
          </div>
        </div>
      </section>

      <footer className="border-t border-border bg-panel">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-8 gap-y-3 px-4 py-7 text-xs text-fg-muted">
          <span className="flex items-center gap-2">
            <BrandMark size="sm" className="size-5" />
            {brandCopyright(undefined, locale)}
          </span>
          <span className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href="#features" className="transition-colors hover:text-fg">{tr('功能', 'Features')}</a>
            <a href="#scenes" className="transition-colors hover:text-fg">{tr('场景', 'Workflows')}</a>
            <a href="#faq" className="transition-colors hover:text-fg">{tr('常见问题', 'FAQ')}</a>
            <a href="#/manual" className="transition-colors hover:text-fg" data-testid="landing-manual">{tr('使用手册', 'User Manual')}</a>
            <a href="#/changelog" className="transition-colors hover:text-fg" data-testid="landing-changelog">{tr('更新日志', 'Changelog')}</a>
            <a href="#/login" className="transition-colors hover:text-fg">{tr('登录', 'Sign In')}</a>
          </span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a href="#/legal/terms" className="transition-colors hover:text-fg">{tr('用户协议', 'Terms')}</a>
            <a href="#/legal/privacy" className="transition-colors hover:text-fg">{tr('隐私政策', 'Privacy')}</a>
            <a href="#/legal/copyright" className="transition-colors hover:text-fg">{tr('版权与免责声明', 'Copyright & Disclaimer')}</a>
          </span>
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a href="https://github.com/nghqqa/paper-studio" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 transition-colors hover:text-fg">GitHub</a>
            <a href="https://github.com/nghqqa/paper-studio/issues" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 transition-colors hover:text-fg">{tr('反馈与讨论', 'Issues & Feedback')}</a>
            {contactEmail && (
              <a href={`mailto:${contactEmail}`} className="flex items-center gap-1.5 transition-colors hover:text-fg">
                <Mail className="size-3.5" aria-hidden />
                {contactEmail}
              </a>
            )}
            {contactWechat && (
              <span className="flex items-center gap-1.5" title={tr('微信号', 'WeChat ID')}>
                <MessageSquare className="size-3.5" aria-hidden />
                {tr(`微信 ${contactWechat}`, `WeChat ${contactWechat}`)}
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <Landmark className="size-3.5" aria-hidden />
              {contactNote || tr('Apache-2.0 开源可自托管', 'Apache-2.0 Open Source · Self-Hosted')}
            </span>
          </span>
        </div>
      </footer>
    </main>
  )
}
