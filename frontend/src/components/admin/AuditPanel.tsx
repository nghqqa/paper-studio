import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { fmtDateTime } from '@/lib/format'

/** 后端 `ts` 为 epoch 秒（org_audit._out → datetime.timestamp()） */
const tsDate = (ts: number) => new Date(ts * 1000)
import type { ColumnDef } from '@tanstack/react-table'
import { Construction, Download, ScrollText, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { EmptyState, NOT_IMPLEMENTED_TITLE } from '@/components/ui/empty-state'
import { Field, FieldControl, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsDesktop } from '@/hooks/useMisc'
import { api, isNotImplemented } from '@/lib/api'
import { getLocale, tr, useI18n, type Locale } from '@/lib/i18n'
import { ROLE_LABEL, roleLabel, type Role } from '@/lib/types'
import { cn } from '@/lib/utils'
import { auditCsvUrl, ORG_AUDIT_PAGE } from '@/store/admin'
import { useStudio } from '@/store'
import type { OrgAuditEvent, OrgAuditKind, OrgAuditQuery } from '@/types/org'

export const AUDIT_KIND_LABEL: Record<OrgAuditKind, string> = {
  'auth.login': '登录',
  'case.created': '新建项目',
  'case.deleted': '删除项目',
  'case.status': '状态变更',
  'member.changed': '成员变更',
  'admin.user': '成员管理',
  'template.created': '添加模板',
  'template.removed': '移除模板',
  'template.restored': '恢复模板',
  'template.updated': '编辑模板',
  'template.replaced': '替换模板版本',
  'share.created': '创建分享',
  'share.revoked': '撤销分享',
  'share.confirmed': '客户确认',
  'export.downloaded': '下载产物',
  'ai.sent': 'AI 外发',
  'deliver.filed': '标记已递交',
  'oa.round': 'OA 轮次',
  'deadline.done': '期限完成',
  'deadline.undone': '撤销期限完成',
  'deadline.override': '期限改期',
  'deadline.nudge': '催办期限',
  'comment.assign': '指派批注',
}
const AUDIT_KIND_LABEL_EN: Record<OrgAuditKind, string> = {
  'auth.login': 'Sign In',
  'case.created': 'Paper Created',
  'case.deleted': 'Paper Deleted',
  'case.status': 'Status Changed',
  'member.changed': 'Member Changed',
  'admin.user': 'User Admin',
  'template.created': 'Template Added',
  'template.removed': 'Template Removed',
  'template.restored': 'Template Restored',
  'template.updated': 'Template Edited',
  'template.replaced': 'Template Replaced',
  'share.created': 'Share Created',
  'share.revoked': 'Share Revoked',
  'share.confirmed': 'Review Approved',
  'export.downloaded': 'Export Downloaded',
  'ai.sent': 'AI Request',
  'deliver.filed': 'Marked Filed',
  'oa.round': 'OA Round',
  'deadline.done': 'Deadline Done',
  'deadline.undone': 'Deadline Reopened',
  'deadline.override': 'Deadline Rescheduled',
  'deadline.nudge': 'Deadline Nudged',
  'comment.assign': 'Comment Assigned',
}
const KINDS = Object.keys(AUDIT_KIND_LABEL) as OrgAuditKind[]
const ANY = '__any'

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
const SHARE_SCOPE_LABEL: Record<string, string> = {
  read: '只读',
  comment: '可批注',
}
const SHARE_SCOPE_LABEL_EN: Record<string, string> = {
  read: 'View Only',
  comment: 'Can Comment',
}
const FMT_LABEL: Record<string, string> = {
  docx: 'Word',
  pdf: 'PDF',
  'bundle.zip': '归档包',
}
const FMT_LABEL_EN: Record<string, string> = {
  docx: 'Word',
  pdf: 'PDF',
  'bundle.zip': 'Archive ZIP',
}

/** 各事件 data → 一句人话（生产者字段见 backend/app/domain/org_audit.py 头注）；token / job_id / sha / user_id 等内部标识不展示 */
export function describeAudit(e: OrgAuditEvent, locale: Locale = getLocale()): string {
  const isEn = locale === 'en'
  const d = e.data
  switch (e.kind) {
    case 'auth.login':
      return str(d.email)
    case 'case.created':
    case 'case.deleted':
      return str(d.title)
    case 'template.created':
    case 'template.removed':
    case 'template.restored':
      return [str(d.name), d.format === 'docx' ? 'Word' : 'LaTeX'].filter(Boolean).join(' · ')
    case 'template.updated': {
      const ch = (d.changes ?? {}) as Record<string, unknown>
      const fieldLabel: Record<string, string> = isEn
        ? {
            name: 'Name', desc: 'Description', language: 'Language', kind: 'Type', venue: 'Venue', year: 'Year',
            main: 'Main file', engine: 'Engine',
          }
        : {
            name: '名称', desc: '说明', language: '语言', kind: '类型', venue: '投稿目标', year: '年份',
            main: '主文件', engine: '编译引擎',
          }
      const bits = Object.keys(ch).map((k) => isEn ? `${fieldLabel[k] ?? k} "${str(ch[k])}"` : `${fieldLabel[k] ?? k}「${str(ch[k])}」`)
      return [str(d.name), d.format === 'docx' ? 'Word' : 'LaTeX', bits.join(isEn ? ', ' : '、')].filter(Boolean).join(' · ')
    }
    case 'template.replaced':
      return [str(d.name), d.format === 'docx' ? 'Word' : 'LaTeX', str(d.version) && (isEn ? `v${str(d.version)}` : `第 ${str(d.version)} 版`)].filter(Boolean).join(' · ')
    case 'member.changed': {
      const role = str(d.role)
      const who = str(d.email)
      const label = role in ROLE_LABEL ? roleLabel(role as Role, locale) : role
      if (!role) return who ? tr(`移除 ${who}`, `Remove ${who}`, locale) : tr('移除成员', 'Remove member', locale)
      return who ? `${who} → ${label}` : label
    }
    case 'admin.user': {
      const who = str(d.email)
      const ch = (d.changes ?? {}) as Record<string, unknown>
      const bits = [
        ch.is_superuser === true && tr('授予超管', 'Grant Admin', locale),
        ch.is_superuser === false && tr('撤销超管', 'Revoke Admin', locale),
        ch.is_active === false && tr('禁用账号', 'Disable Account', locale),
        ch.is_active === true && tr('启用账号', 'Enable Account', locale),
        ch.title != null && (isEn ? `Title "${str(ch.title)}"` : `头衔「${str(ch.title)}」`),
      ].filter(Boolean)
      return [who, bits.join(isEn ? ', ' : '、')].filter(Boolean).join(' → ')
    }
    case 'share.created': {
      const scope = str(d.scope)
      const scopeTxt = isEn ? (SHARE_SCOPE_LABEL_EN[scope] ?? scope) : (SHARE_SCOPE_LABEL[scope] ?? scope)
      const expiryTxt = d.expires_at
        ? (isEn ? `Expires ${fmtDateTime(Number(d.expires_at))}` : `${fmtDateTime(Number(d.expires_at))} 到期`)
        : tr('长期有效', 'Never expires', locale)
      return [scopeTxt, expiryTxt].filter(Boolean).join(' · ')
    }
    case 'share.revoked':
      return ''
    case 'share.confirmed': {
      const bits = [
        str(d.name) && (isEn ? `Approved by ${str(d.name)}` : `确认人 ${str(d.name)}`),
        str(d.version) && (isEn ? `v${str(d.version)}` : `第 ${str(d.version)} 版`),
        str(d.note),
      ]
      return bits.filter(Boolean).join(' · ')
    }
    case 'export.downloaded': {
      const fmt = str(d.fmt)
      return (isEn ? FMT_LABEL_EN[fmt] : FMT_LABEL[fmt]) ?? fmt
    }
    case 'ai.sent': {
      const bits = [
        str(d.scenario),
        str(d.model),
        str(d.chars) && (isEn ? `${str(d.chars)} chars` : `${str(d.chars)} 字`),
        d.truncated === true && tr('已截断', 'Truncated', locale),
      ]
      return bits.filter(Boolean).join(' · ')
    }
    default:
      return ''
  }
}

/** 表单值 → OrgAuditQuery（空串不传；R-ADM-03 同一 query 同时用于列表与 CSV） */
export function auditQueryFrom(f: { actor: string; pid: string; from: string; to: string; kind: string }): OrgAuditQuery {
  return {
    actor: f.actor.trim() || undefined,
    pid: f.pid.trim() || undefined,
    from: f.from || undefined,
    to: f.to || undefined,
    kind: f.kind && f.kind !== ANY ? (f.kind as OrgAuditKind) : undefined,
  }
}

/**
 * 审计 tab（21 §4.6 / R-ADM-03）：筛选 actor / 案 / 时间 / 类型 → api.orgAudit(q)；「导出 CSV」用同一 q 打开 /api/admin/audit.csv。
 * 1440 DataTable；375 卡片列表。501 → EmptyState。
 */
export function AuditPanel() {
  const { locale, isEn, tr } = useI18n()
  const visibleKinds = KINDS.filter((k) => !/^(deadline\.|oa\.|deliver\.|case\.status|share\.confirmed)/.test(k))
  const labelFor = (kind: OrgAuditKind) => (isEn ? AUDIT_KIND_LABEL_EN[kind] : AUDIT_KIND_LABEL[kind]) ?? kind
  const kindLabel = (kind: OrgAuditKind) => (!visibleKinds.includes(kind) ? tr('历史操作', 'Legacy Event') : labelFor(kind))
  const details = (event: OrgAuditEvent) => (!visibleKinds.includes(event.kind) ? tr('历史操作记录', 'Legacy audit record') : describeAudit(event, locale))
  const desktop = useIsDesktop()
  const projects = useStudio((s) => s.projects)
  const titleOf = (e: OrgAuditEvent): string => projects.find((p) => p.id === e.pid)?.title || str(e.data.title) || e.pid || ''

  /* 机构审计走 TanStack Query：key=query 对象天然「最后发起者落地」替代 orgAuditReqSeq；扩窗/改筛 keepPreviousData 保旧列不闪空 */
  const [query, setQuery] = useState<OrgAuditQuery>({ limit: ORG_AUDIT_PAGE })
  const auditQ = useQuery({
    queryKey: ['orgAudit', query],
    queryFn: () => api.orgAudit(query),
    placeholderData: keepPreviousData,
  })
  const items = auditQ.data?.items ?? []
  const total = auditQ.data?.total ?? 0
  const loading = auditQ.isFetching
  const unavailable = auditQ.error != null && isNotImplemented(auditQ.error)
  useEffect(() => {
    if (auditQ.error && !isNotImplemented(auditQ.error)) useStudio.getState().toast(auditQ.error instanceof Error ? auditQ.error.message : String(auditQ.error), 'error')
  }, [auditQ.error])

  const [form, setForm] = useState({ actor: '', pid: '', from: '', to: '', kind: ANY })

  const apply = (e: FormEvent) => {
    e.preventDefault()
    setQuery({ ...auditQueryFrom(form), limit: ORG_AUDIT_PAGE })
  }
  const reset = () => {
    setForm({ actor: '', pid: '', from: '', to: '', kind: ANY })
    setQuery({ limit: ORG_AUDIT_PAGE })
  }
  const csvHref = auditCsvUrl(query)

  const columns = useMemo<ColumnDef<OrgAuditEvent, unknown>[]>(
    () => [
      { id: 'ts', accessorKey: 'ts', header: tr('时间', 'Time', locale), size: 150, cell: ({ row }) => <time dateTime={tsDate(row.original.ts).toISOString()} className="tabular-nums text-fg-muted">{fmtDateTime(row.original.ts)}</time> },
      {
        id: 'kind',
        accessorKey: 'kind',
        header: tr('类型', 'Type', locale),
        size: 120,
        cell: ({ row }) => <Badge tone="outline">{kindLabel(row.original.kind)}</Badge>,
      },
      { id: 'actor', header: tr('操作者', 'Actor', locale), size: 140, accessorFn: (r) => r.actor?.display_name ?? '', cell: ({ row }) => row.original.actor ? <span className="truncate" title={row.original.actor.display_name}>{row.original.actor.display_name}</span> : <span className="text-fg-muted">{tr('系统', 'System', locale)}</span> },
      { id: 'pid', header: tr('项目', 'Project', locale), size: 200, accessorFn: (r) => titleOf(r), cell: ({ row }) => {
        const e = row.original
        if (!e.pid) return <span className="text-fg-muted">—</span>
        // 项目已删除（不在 store 且 data.title 缺失）⇒ 灰色占位，不再渲染空文本链接
        if (!projects.some((p) => p.id === e.pid) && !str(e.data.title)) return <span className="text-fg-muted" title={e.pid}>{tr('项目已删除', 'Deleted project', locale)}</span>
        return <a href={`#/p/${e.pid}`} className="block truncate text-primary underline-offset-2 hover:underline" title={titleOf(e)}>{titleOf(e)}</a>
      } },
      { id: 'data', header: tr('详情', 'Details', locale), enableSorting: false, cell: ({ row }) => <span className="block truncate text-xs text-fg-muted" title={details(row.original)}>{details(row.original) || '—'}</span> },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- titleOf 只依赖 projects，文案依赖 locale
    [projects, locale],
  )

  if (unavailable) {
    return (
      <EmptyState
        icon={Construction}
        title={tr(NOT_IMPLEMENTED_TITLE, 'Feature in Development')}
        reason={tr('机构审计接口（GET /api/admin/audit）尚未提供（501）。', 'Audit log API (GET /api/admin/audit) is not implemented (501).')}
        data-testid="admin-audit-unavailable"
      />
    )
  }

  const empty = <EmptyState icon={ScrollText} title={tr('没有匹配的审计事件', 'No Matching Audit Events')} reason={tr('放宽筛选或清除条件后再试。', 'Broaden filters or reset to view all events.')} size="sm" data-testid="admin-audit-empty" />

  return (
    <div className="grid gap-4" data-testid="admin-audit-panel">
      <form className={cn('grid gap-3 rounded-md border border-border bg-panel p-4', desktop ? 'grid-cols-[1fr_1fr_1fr_1fr_1fr_auto] items-end' : 'grid-cols-1')} onSubmit={apply} aria-label={tr('审计筛选', 'Audit filters')} data-testid="audit-filter-form">
        <Field>
          <FieldLabel>{tr('操作者', 'Actor')}</FieldLabel>
          <FieldControl>
            <Input value={form.actor} placeholder={tr('姓名', 'Name')} onChange={(e) => setForm({ ...form, actor: e.target.value })} data-testid="audit-actor" />
          </FieldControl>
        </Field>
        <Field>
          <FieldLabel>{tr('项目', 'Project')}</FieldLabel>
          <FieldControl>
            <Input value={form.pid} placeholder={tr('项目标识（可从列表选）', 'Project ID (or pick)')} list="audit-pid-options" onChange={(e) => setForm({ ...form, pid: e.target.value })} data-testid="audit-pid" />
          </FieldControl>
          <datalist id="audit-pid-options">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title || p.id}
              </option>
            ))}
          </datalist>
        </Field>
        <Field>
          <FieldLabel>{tr('起始日期', 'From')}</FieldLabel>
          <FieldControl>
            <Input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} data-testid="audit-from" />
          </FieldControl>
        </Field>
        <Field>
          <FieldLabel>{tr('截止日期', 'To')}</FieldLabel>
          <FieldControl>
            <Input type="date" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} data-testid="audit-to" />
          </FieldControl>
        </Field>
        <Field>
          <FieldLabel>{tr('类型', 'Type')}</FieldLabel>
          <FieldControl>
            <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v })}>
              <SelectTrigger size={desktop ? 'md' : 'lg'} data-testid="audit-kind" aria-label={tr('事件类型', 'Event type')}>
                <SelectValue placeholder={tr('全部类型', 'All Types')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{tr('全部类型', 'All Types')}</SelectItem>
                {visibleKinds.map((k) => (
                  <SelectItem key={k} value={k}>{labelFor(k)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldControl>
        </Field>
        <div className={cn('flex items-center gap-2', !desktop && '[&>button]:flex-1')}>
          <Button type="submit" variant="secondary" size="md" disabled={loading} data-testid="audit-apply">
            <Search aria-hidden /> {tr('筛选', 'Filter')}
          </Button>
          <Button type="button" variant="ghost" size="md" onClick={reset} disabled={loading}>
            {tr('清除', 'Reset')}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs tabular-nums text-fg-muted" data-testid="audit-total">
          {tr(`共 ${total} 条${items.length < total ? `，显示最近 ${items.length} 条` : ''}`, `${total} total${items.length < total ? ` · showing latest ${items.length}` : ''}`)}
        </span>
        <Button asChild variant="secondary" size={desktop ? 'sm' : 'md'} className="ml-auto">
          <a href={csvHref} download data-testid="audit-export-csv">
            <Download aria-hidden /> {tr('导出 CSV', 'Export CSV')}
          </a>
        </Button>
        {items.length < total && (
          <Button
            variant="ghost"
            size="sm"
            loading={loading}
            loadingLabel={tr('正在加载', 'Loading')}
            onClick={() => setQuery((q) => ({ ...q, limit: (q.limit ?? ORG_AUDIT_PAGE) + ORG_AUDIT_PAGE }))}
            data-testid="audit-load-more"
          >
            {tr('加载更多', 'Load More')}
          </Button>
        )}
      </div>

      {loading && items.length === 0 ? (
        <div className="grid gap-2" aria-busy data-testid="admin-audit-loading">
          <Skeleton className="h-row" />
          <Skeleton className="h-row" />
          <Skeleton className="h-row" />
        </div>
      ) : desktop ? (
        <DataTable columns={columns} data={items} getRowId={(r) => r.id} empty={empty} className="rounded-md border border-border bg-panel" data-testid="audit-table" />
      ) : items.length === 0 ? (
        empty
      ) : (
        <ul className="grid min-w-0 gap-2" data-testid="audit-cards">
          {items.map((e) => (
            <li key={e.id} className="grid min-w-0 gap-2 rounded-md border border-border bg-panel p-4 text-sm" data-testid={`row-${e.id}`}>
              <div className="flex min-w-0 items-center gap-2">
                <Badge tone="neutral">{kindLabel(e.kind)}</Badge>
                <span className="min-w-0 truncate font-medium text-fg-strong" title={e.actor?.display_name ?? tr('系统', 'System')}>{e.actor?.display_name ?? tr('系统', 'System')}</span>
                <time dateTime={tsDate(e.ts).toISOString()} className="ml-auto shrink-0 text-xs tabular-nums text-fg-muted">{fmtDateTime(e.ts)}</time>
              </div>
              {(e.pid || details(e)) && (
                <div className="grid min-w-0 gap-1 text-xs text-fg-muted">
                  {e.pid && (projects.some((p) => p.id === e.pid) || str(e.data.title)
                    ? <a href={`#/p/${e.pid}`} className="inline-flex min-h-touch items-center text-link underline-offset-2 hover:underline">
                        <span className="line-clamp-1">{titleOf(e)}</span>
                      </a>
                    : <span className="inline-flex min-h-touch items-center text-fg-muted" title={e.pid}>{tr('项目已删除', 'Deleted project')}</span>
                  )}
                  {details(e) && <span className="line-clamp-2">{details(e)}</span>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
