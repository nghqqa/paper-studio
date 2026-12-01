import type { RebuttalRoundDetail, RebuttalStatus } from '@/lib/api/rebuttal'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { statusLabel } from './rebuttalHelpers'

export function StatusBadge({ status }: { status: RebuttalStatus }) {
  const { locale } = useI18n()
  const label = statusLabel(status, locale)
  if (status === 'addressed') return <span className="rounded bg-ok/10 px-1.5 py-0.5 text-2xs text-ok">{label}</span>
  if (status === 'drafted') return <span className="rounded bg-primary-soft px-1.5 py-0.5 text-2xs text-primary">{label}</span>
  return <span className="rounded bg-sunken px-1.5 py-0.5 text-2xs text-fg-muted">{label}</span>
}

export function RebuttalPill({
  active,
  onClick,
  children,
  testid,
  title,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  testid?: string
  title?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      data-testid={testid}
      className={cn(
        'rounded-full px-2 py-0.5 text-2xs transition-colors',
        active ? 'bg-primary-soft font-medium text-primary' : 'text-fg-muted hover:bg-hover hover:text-fg',
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export function RebuttalArchiveView({ roundDetail }: { roundDetail: RebuttalRoundDetail }) {
  const { tr } = useI18n()
  return (
    <div className="space-y-2" data-testid="rebuttal-round-readonly">
      <p className="text-2xs text-fg-muted">{tr(`第 ${roundDetail.round} 轮归档（只读；不提供恢复到当前）`, `Round ${roundDetail.round} Archive (Read-only)`)}</p>
      {roundDetail.items.map((it) => (
        <div key={it.id} className="rounded-md border border-line p-2">
          <div className="flex items-center gap-1">
            <span className="font-mono text-2xs text-fg-muted">{it.id}</span>
            <span className="text-2xs text-fg-muted">{it.reviewer}</span>
            <StatusBadge status={it.status} />
          </div>
          <p className="mt-1 whitespace-pre-wrap leading-5">{it.text}</p>
          {it.response && <p className="mt-1 whitespace-pre-wrap rounded bg-sunken p-1.5 leading-5">{it.response}</p>}
          {it.edits_summary && <p className="mt-1 text-2xs text-fg-muted">Changes: {it.edits_summary}</p>}
          {(it.comment_ids?.length || it.snapshot) && (
            <p className="mt-1 text-2xs text-fg-muted">
              {tr('锚点：', 'Anchors: ')}
              {it.comment_ids?.length ? tr(`批注 ${it.comment_ids.length} 条`, `${it.comment_ids.length} comment(s)`) : ''}
              {it.comment_ids?.length && it.snapshot ? tr('；', '; ') : ''}
              {it.snapshot ? tr(`快照 ${it.snapshot.type} ${it.snapshot.vid || it.snapshot.sha.slice(0, 12)}`, `Snapshot ${it.snapshot.type} ${it.snapshot.vid || it.snapshot.sha.slice(0, 12)}`) : ''}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}
