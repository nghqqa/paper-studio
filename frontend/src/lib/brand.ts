import { brandName, brandNameFull, getLocale, type Locale } from './i18n'

/**
 * 品牌 sole source of truth（w21 品牌统一）：
 * 产品名 / 副题 / 描述集中在此，前端展示面一律从本文件引用，防漂移。
 * 注意：旧名「知撰」仅允许残留在专利项目内部业务文案与历史文档中（见 w21 报告残留清单）。
 */

export const BRAND_NAME = '研稿'
export const BRAND_NAME_FULL = '研稿 · Paper Studio'
export const BRAND_NAME_EN = 'Paper Studio'

/** 一句定位（登录页 / 元信息共用） */
export const BRAND_TAGLINE = '面向科研团队的论文写作与审阅工作空间'

/** 元信息描述（index.html / og 同口径；如实反映当前能力） */
export const BRAND_DESCRIPTION =
  '研稿 · Paper Studio 是开源自托管科研论文协同写作平台，集原生 LaTeX 多人实时协同（Yjs）、人工建议模式（Track Changes）、Word 期刊模板、行内 AI 审改与 7 出版商 AI Card 披露、截图转公式/三线表、文献核验、科研图表、审稿回复信与 MCP 接入于一体。'

/** 浏览器标题（无页面级 title 时的缺省） */
export const BRAND_TITLE = `${BRAND_NAME_FULL} — 开源自托管 LaTeX/Word 论文写作与审阅工作空间`

export function brandTagline(locale: Locale = getLocale()): string {
  return locale === 'en' ? 'Collaborative academic writing & review workspace for research teams' : BRAND_TAGLINE
}

export function brandDescription(locale: Locale = getLocale()): string {
  return locale === 'en'
    ? 'Paper Studio is an open-source, self-hosted collaborative academic writing platform unifying native LaTeX (with Yjs CRDT real-time co-editing & Track Changes), native Word journal templates, inline AI diffs, 7 publisher AI Card disclosures, screenshot-to-LaTeX, citation verification, scientific figures, rebuttal tools, and MCP integration.'
    : BRAND_DESCRIPTION
}

export function brandTitle(locale: Locale = getLocale()): string {
  return locale === 'en' ? 'Paper Studio — Self-Hosted LaTeX & Word Academic Writing Workspace' : BRAND_TITLE
}

/** 版权行 */
export const brandCopyright = (year: number = new Date().getFullYear(), locale: Locale = getLocale()) =>
  `© ${year} ${brandNameFull(locale)}`

/** 页面级标题统一拼接：`<页面> · 研稿` / `<Page> · Paper Studio` */
export const pageTitle = (page: string | null | undefined, locale: Locale = getLocale()): string =>
  page ? `${page} · ${brandName(locale)}` : brandName(locale)

/** 当前能力清单（登录页/入口页如实展示，不宣传未实现能力） */
export const BRAND_CAPABILITIES: ReadonlyArray<{ title: string; desc: string }> = [
  { title: 'Word 期刊模板', desc: '直接使用完整 DOCX 模板，保留标题、摘要、页眉和分栏，支持版本里程碑、段落 Diff 与返修包导出。' },
  { title: 'LaTeX 实时协同与预览', desc: '基于 Yjs CRDT 多人实时协同编辑、个人独立撤销与人工建议模式，内置沙箱编译、KaTeX 公式预览、行内 AI Diff、截图转公式/三线表与干净投稿打包。' },
  { title: '文献、图表与投稿合规', desc: '支持 PDF 题录抽取、Crossref/OpenAlex 真实性核验、10 类科研图表与方法图、投稿就绪度体检、7 出版商 AI Card 披露、模拟评审与多轮回复信。' },
  { title: '批注与协作', desc: '按项目分配写作与审阅权限，支持按行批注、在线协同头像、免登录审阅、AI 流式 Diff 建议与 MCP 接入。' },
  { title: '项目与投稿计划', desc: '按 Word / LaTeX 管理论文看板、截稿月历与 .ics 订阅，跨项目复用共享文献与常用片段库。' },
  { title: '模板库与私有部署', desc: '管理员维护团队模板、OIDC 单点登录与热备体检，论文、历史版本与协作记录留在部署方空间。' },
]

export const BRAND_CAPABILITIES_EN: ReadonlyArray<{ title: string; desc: string }> = [
  { title: 'Word Journal Templates', desc: 'Write directly in full DOCX templates preserving titles, abstracts, headers, and columns, with milestones, paragraph diffs, and revision kits.' },
  { title: 'Real-Time LaTeX & Preview', desc: 'Yjs CRDT real-time LaTeX co-editing with per-user undo and Track Changes, sandboxed PDF builds, KaTeX preview, inline AI diffs, screenshot-to-LaTeX, and clean submission ZIPs.' },
  { title: 'Citations, Figures & Compliance', desc: 'PDF reference extraction, Crossref/OpenAlex verification, 10 scientific charts & diagrams, submission preflight, 7 publisher AI Card exports, simulated peer review, and rebuttal letters.' },
  { title: 'Annotations & Collaboration', desc: 'Role-based permissions for writing and review, inline comments, presence avatars, guest review links, streaming AI diff proposals, and MCP access.' },
  { title: 'Papers & Submission Tracking', desc: 'Manage Word & LaTeX manuscripts with Kanban boards, deadline calendars (.ics), and cross-project shared references & snippets.' },
  { title: 'Templates & Self-Hosting', desc: 'Manage institutional templates, OIDC SSO, and health backups while keeping manuscripts, versions, and audit logs on your own server.' },
]

export function brandCapabilities(locale: Locale = getLocale()): ReadonlyArray<{ title: string; desc: string }> {
  return locale === 'en' ? BRAND_CAPABILITIES_EN : BRAND_CAPABILITIES
}

/** 四步上手流程（登录页品牌区） */
export const BRAND_FLOW: ReadonlyArray<string> = [
  '选择期刊模板，创建或导入论文',
  'Word 直接写作，LaTeX 编译预览',
  '邀请团队协作，处理批注与修订',
  '保存版本，导出稿件准备投稿',
]

export const BRAND_FLOW_EN: ReadonlyArray<string> = [
  'Pick a journal template, create or import a paper',
  'Write in native Word or compile LaTeX with live PDF preview',
  'Invite collaborators, review comments and revisions',
  'Snapshot versions and export submission-ready packages',
]

export function brandFlow(locale: Locale = getLocale()): ReadonlyArray<string> {
  return locale === 'en' ? BRAND_FLOW_EN : BRAND_FLOW
}
