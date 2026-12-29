import { getLocale, type Locale } from '@/lib/i18n'
import { postSse, req, type SseOptions } from './net'

/** 论文 AI 修改提案 API（v0.4）。生成/列表/状态流转；落地在编辑器（前端事务 / Word 插件桥）。 */

/** empty：模型没给正文但给了说明（如提示补充写作指令）——中性终态，不算失败、不可再流转 */
export type ProposalStatus = 'generating' | 'pending' | 'applied' | 'rejected' | 'stale' | 'failed' | 'undone' | 'empty'
export type ProposalOrigin = 'ai' | 'human' | 'mcp'
export type ProposalAction =
  | 'polish'
  | 'academic'
  | 'condense'
  | 'expand'
  | 'custom'
  | 'deai'
  | 'writing'
  | 'translate_en'
  | 'translate_zh'

export interface ProposalAnchor {
  file: string
  base_sha: string
  offset: number | null
  context_before: string
  context_after: string
  original_text: string
  insert?: boolean
  paragraph_index?: number | null
  paragraph_text?: string
  inline_offset?: number | null
  inline_before?: string
  inline_after?: string
}

/** 编译错误快照（从 Issues/诊断条「AI 修复提案」带入，verify-fix 的对照口径）。 */
export interface ProposalErrorContext {
  file: string
  line: number | null
  message: string
}

/** 一次修复验证记录（接受修改→重编译→确认错误消失；append 可回看）。 */
export interface FixVerification {
  at: number
  build_id: string
  build_status: string
  before: { file?: string; line?: number | null; message?: string }[]
  after: { file?: string; line?: number | null; message?: string }[]
  resolved: boolean
  issue_resolved: boolean
}

export interface PaperProposal {
  proposal_id: string
  project_id?: string | null
  mode: 'latex' | 'word'
  origin?: ProposalOrigin
  action: ProposalAction
  instruction: string | null
  anchor: ProposalAnchor
  suggested_text: string
  rationale: string
  model: string
  created_by: string | null
  created_at: number
  updated_at: number
  status: ProposalStatus
  protection_flags: string[]
  unknown_citations?: string[]
  error: string | null
  applied_at: number | null
  applied_text: string | null
  applied_by: string | null
  error_context?: ProposalErrorContext | null
  linked_issue_id?: string | null
  verifications?: FixVerification[]
  parent_proposal_id?: string | null
}

export const PROPOSAL_ACTION_LABELS: Record<ProposalAction, string> = {
  polish: '润色',
  deai: '去AI味',
  writing: '写作',
  academic: '学术化',
  condense: '凝练',
  expand: '扩写',
  translate_en: '中译英',
  translate_zh: '英译中',
  custom: '自定义',
}

export const PROPOSAL_ACTION_LABELS_EN: Record<ProposalAction, string> = {
  polish: 'Polish',
  deai: 'De-AI',
  writing: 'Write',
  academic: 'Academic',
  condense: 'Condense',
  expand: 'Expand',
  translate_en: 'ZH → EN',
  translate_zh: 'EN → ZH',
  custom: 'Custom',
}

export function proposalActionLabel(action: ProposalAction, locale: Locale = getLocale()): string {
  return locale === 'en' ? PROPOSAL_ACTION_LABELS_EN[action] : PROPOSAL_ACTION_LABELS[action]
}

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  generating: '生成中',
  pending: '待审阅',
  applied: '已采纳',
  rejected: '已拒绝',
  stale: '原文已变化',
  failed: '生成失败',
  undone: '已撤销',
  empty: '未生成',
}

export const PROPOSAL_STATUS_LABELS_EN: Record<ProposalStatus, string> = {
  generating: 'Generating',
  pending: 'Pending',
  applied: 'Applied',
  rejected: 'Rejected',
  stale: 'Stale',
  failed: 'Failed',
  undone: 'Undone',
  empty: 'No output',
}

export function proposalStatusLabel(status: ProposalStatus, locale: Locale = getLocale()): string {
  return locale === 'en' ? PROPOSAL_STATUS_LABELS_EN[status] : PROPOSAL_STATUS_LABELS[status]
}

export const PROTECTION_LABELS: Record<string, string> = {
  numbers: '数值改动',
  units: '单位改动',
  citations: '引用键改动',
  unknown_citations: '未入库/疑似幻觉引文',
  math: '公式改动',
  refs: 'ref/label 改动',
}

export const PROTECTION_LABELS_EN: Record<string, string> = {
  numbers: 'numbers changed',
  units: 'units changed',
  citations: 'citation keys changed',
  unknown_citations: 'unknown/unverified citations',
  math: 'equations changed',
  refs: 'ref/label changed',
}

export function protectionLabel(flag: string, locale: Locale = getLocale()): string {
  return (locale === 'en' ? PROTECTION_LABELS_EN[flag] : PROTECTION_LABELS[flag]) ?? flag
}

export interface AiDisclosureSummary {
  used_ai: boolean
  total_proposals: number
  applied_count: number
  human_edited_count: number
  rejected_count: number
  undone_count: number
  pending_count: number
  protected_applied_count: number
  protected_by_flag: Record<string, number>
  by_action: Record<string, number>
  models: string[]
  files: string[]
  time_range: { start: string; end: string } | null
  generated_at: string
}

export type DisclosureTemplate =
  | 'generic'
  | 'ieee'
  | 'acm'
  | 'elsevier'
  | 'springer'
  | 'neurips'
  | 'cn_thesis'

export type DisclosureFormat = 'markdown' | 'latex' | 'ai_card_json'

export interface AiDisclosureResponse {
  lang: 'zh' | 'en'
  format: DisclosureFormat
  template?: DisclosureTemplate
  filename: string
  summary: AiDisclosureSummary
  card?: Record<string, unknown>
  content: string
}

export interface GenerateProposalInput {
  mode: 'latex' | 'word'
  file: string
  base_sha: string
  original_text: string
  offset?: number
  context_before?: string
  context_after?: string
  paragraph_index?: number
  paragraph_text?: string
  inline_offset?: number
  inline_before?: string
  inline_after?: string
  action: ProposalAction
  instruction?: string
  error_context?: ProposalErrorContext
  linked_issue_id?: string
  parent_proposal_id?: string
  previous_suggestion?: string
  use_glossary?: boolean
  cite_keys?: string[]
}

export interface CreateHumanProposalInput {
  mode: 'latex' | 'word'
  file: string
  base_sha: string
  original_text: string
  suggested_text: string
  offset?: number
  context_before?: string
  context_after?: string
  rationale?: string
  insert?: boolean
}

export const paperProposalApi = {
  createHuman: (pid: string, body: CreateHumanProposalInput) =>
    req<{ proposal: PaperProposal }>(`/api/projects/${encodeURIComponent(pid)}/paper-proposals/human`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  generate: (pid: string, body: GenerateProposalInput) =>
    req<{ proposal: PaperProposal }>(`/api/projects/${encodeURIComponent(pid)}/paper-proposals/generate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  generateStream: (pid: string, body: GenerateProposalInput, opts?: SseOptions) =>
    postSse<{ proposal: PaperProposal }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-proposals/generate/stream`,
      body,
      opts,
    ),
  list: (pid: string, params?: { status?: string; file?: string }) => {
    const q = new URLSearchParams()
    if (params?.status) q.set('status', params.status)
    if (params?.file) q.set('file', params.file)
    const qs = q.toString()
    return req<{ proposals: PaperProposal[] }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-proposals${qs ? `?${qs}` : ''}`,
    )
  },
  setStatus: (pid: string, proposalId: string, status: 'applied' | 'rejected' | 'stale' | 'undone', appliedText?: string) =>
    req<{ proposal: PaperProposal }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-proposals/${encodeURIComponent(proposalId)}/status`,
      { method: 'POST', body: JSON.stringify({ status, applied_text: appliedText ?? null }) },
    ),
  /** 修复验证闭环：重编译并对照 error_context 判定目标错误是否消失（服务端同步跑构建）。 */
  verifyFix: (pid: string, proposalId: string) =>
    req<{ verification: FixVerification; proposal: PaperProposal }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-proposals/${encodeURIComponent(proposalId)}/verify-fix`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  /** 只读生成 AI 使用披露声明（基于项目真实提案台账，支持 7 种出版商模板 × Markdown/LaTeX/AI Card JSON）。 */
  disclosure: (
    pid: string,
    params?: { lang?: 'zh' | 'en'; format?: DisclosureFormat; template?: DisclosureTemplate },
  ) => {
    const q = new URLSearchParams()
    if (params?.lang) q.set('lang', params.lang)
    if (params?.format) q.set('format', params.format)
    if (params?.template) q.set('template', params.template)
    const qs = q.toString()
    return req<AiDisclosureResponse>(
      `/api/projects/${encodeURIComponent(pid)}/paper-proposals/disclosure${qs ? `?${qs}` : ''}`,
    )
  },
}

/** 论文精读（只读分析，不产生提案、不修改文档）。 */
export const assistantApi = {
  read: (pid: string, body: { mode: 'latex' | 'word'; file: string; text: string; question?: string }) =>
    req<{ answer: string; model: string; chars: number }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-assistant/read`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  readStream: (
    pid: string,
    body: { mode: 'latex' | 'word'; file: string; text: string; question?: string },
    opts?: SseOptions,
  ) =>
    postSse<{ answer: string; model: string; chars: number }>(
      `/api/projects/${encodeURIComponent(pid)}/paper-assistant/read/stream`,
      body,
      opts,
    ),
}
