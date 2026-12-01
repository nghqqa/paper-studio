import { getLocale, tr, type Locale } from '@/lib/i18n'
import type { ProjectSummary } from '@/lib/types'

export const PAPER_STAGES = [
  { id: 'unset', label: '未设置阶段', labelEn: 'No Stage' },
  { id: 'draft', label: '草稿', labelEn: 'Draft' },
  { id: 'internal_review', label: '内部审阅', labelEn: 'Internal Review' },
  { id: 'ready', label: '待投稿', labelEn: 'Ready to Submit' },
  { id: 'submitted', label: '审稿中', labelEn: 'Under Review' },
  { id: 'revision', label: '返修', labelEn: 'Revision' },
  { id: 'accepted', label: '已录用', labelEn: 'Accepted' },
] as const
export type PaperStage = typeof PAPER_STAGES[number]['id']
export type PaperSort = 'recent' | 'oldest' | 'deadline' | 'title'
export type PaperGroup = 'none' | 'stage' | 'venue' | 'format'

export const PAPER_SORTS: readonly { id: PaperSort; label: string; labelEn: string }[] = [
  { id: 'recent', label: '最近修改', labelEn: 'Last Modified' },
  { id: 'oldest', label: '最早修改', labelEn: 'Oldest First' },
  { id: 'deadline', label: '投稿截止', labelEn: 'Deadline' },
  { id: 'title', label: '论文名称', labelEn: 'Title' },
]

export const PAPER_GROUPS: readonly { id: PaperGroup; label: string; labelEn: string }[] = [
  { id: 'none', label: '不分组', labelEn: 'No grouping' },
  { id: 'stage', label: '按写作阶段', labelEn: 'By Stage' },
  { id: 'venue', label: '按投稿目标', labelEn: 'By Venue' },
  { id: 'format', label: '按文档类型', labelEn: 'By Format' },
]

export function paperStage(row: ProjectSummary): PaperStage {
  return PAPER_STAGES.find((s) => s.id === row.submission?.stage)?.id ?? 'unset'
}

export const stageLabel = (stage: PaperStage, locale: Locale = getLocale()) => {
  const entry = PAPER_STAGES.find((s) => s.id === stage)!
  return locale === 'en' ? entry.labelEn : entry.label
}

export const paperStages = (locale: Locale = getLocale()) =>
  PAPER_STAGES.map((s) => ({ id: s.id, label: locale === 'en' ? s.labelEn : s.label }))

export const paperSortLabel = (sort: PaperSort, locale: Locale = getLocale()) => {
  const entry = PAPER_SORTS.find((s) => s.id === sort)!
  return locale === 'en' ? entry.labelEn : entry.label
}

export const paperGroupLabel = (group: PaperGroup, locale: Locale = getLocale()) => {
  const entry = PAPER_GROUPS.find((g) => g.id === group)!
  return locale === 'en' ? entry.labelEn : entry.label
}

export const formatLabel = (row: ProjectSummary, _locale: Locale = getLocale()) =>
  row.source_format === 'docx' ? 'Word' : row.source_format === 'latex' ? 'LaTeX' : 'Markdown'

export function paperTags(row: ProjectSummary): string[] {
  return [...new Set((row.submission?.keywords ?? '').split(/[,，;；、]/).map((s) => s.trim()).filter(Boolean))]
}

export const paperOwner = (row: ProjectSummary, authOff: boolean, locale: Locale = getLocale()) =>
  row.owner?.display_name || row.owner?.email || (authOff || row.my_role === 'owner' ? tr('我', 'Me', locale) : tr('未设置', 'Unassigned', locale))

export const paperOwnerKey = (row: ProjectSummary, authOff: boolean) =>
  row.owner?.user_id || (authOff ? 'local' : row.my_role === 'owner' ? 'self' : 'unassigned')

/** Calendar-day arithmetic: no UTC/local-midnight or daylight-saving drift. */
export function deadlineDays(value: string | undefined, now = new Date()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '')
  if (!match) return null
  const [year, month, day] = match.slice(1).map(Number)
  const utc = Date.UTC(year, month - 1, day)
  const date = new Date(utc)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return Math.round((utc - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000)
}

export function sortPaperRows(rows: ProjectSummary[], sort: PaperSort, locale: Locale = getLocale()): ProjectSummary[] {
  return [...rows].sort((a, b) => {
    const tie = () => b.mtime - a.mtime || a.id.localeCompare(b.id)
    if (sort === 'title') return a.title.localeCompare(b.title, locale === 'en' ? 'en' : 'zh-CN') || tie()
    if (sort === 'deadline') {
      const date = (r: ProjectSummary) => deadlineDays(r.submission?.deadline) == null ? '9999-99-99' : r.submission!.deadline!
      return date(a).localeCompare(date(b)) || tie()
    }
    return sort === 'oldest' ? -tie() : tie()
  })
}

export function groupPaperRows(rows: ProjectSummary[], group: PaperGroup, locale: Locale = getLocale()): [string, ProjectSummary[]][] {
  if (group === 'none') return [['', rows]]
  const grouped = new Map<string, ProjectSummary[]>()
  for (const row of rows) {
    const key =
      group === 'stage'
        ? stageLabel(paperStage(row), locale)
        : group === 'venue'
          ? row.submission?.venue || tr('未设置投稿目标', 'No Venue', locale)
          : formatLabel(row, locale)
    grouped.set(key, [...(grouped.get(key) ?? []), row])
  }
  return [...grouped.entries()]
}
