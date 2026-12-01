import { AlertTriangle, CheckCircle2, CircleAlert, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { CitationVerifyItem, LibraryEntry } from '@/lib/api/library'
import { useI18n } from '@/lib/i18n'

export function FactCheckBadge({ item }: { item?: CitationVerifyItem }) {
  const { tr } = useI18n()
  if (!item) return null
  if (item.status === 'verified') {
    return (
      <span
        className="inline-flex items-center gap-0.5 rounded bg-ok/10 px-1 text-ok"
        title={item.reason}
        data-testid={`factcheck-badge-${item.citation_key}`}
      >
        <ShieldCheck aria-hidden className="size-3" /> {tr('源已核验', 'Verified')}
      </span>
    )
  }
  if (item.status === 'retracted') {
    return (
      <span
        className="inline-flex items-center gap-0.5 rounded bg-danger/10 px-1 text-danger"
        title={item.reason}
        data-testid={`factcheck-badge-${item.citation_key}`}
      >
        <ShieldAlert aria-hidden className="size-3" /> {tr('权威源撤稿', 'Retracted')}
      </span>
    )
  }
  if (item.status === 'mismatch') {
    const detail = item.diffs.map((d) => `${d.field}: ${d.local} → ${d.remote}`).join('; ')
    return (
      <span
        className="inline-flex items-center gap-0.5 rounded bg-warning/15 px-1 text-warning"
        title={`${item.reason}${detail ? ` (${detail})` : ''}`}
        data-testid={`factcheck-badge-${item.citation_key}`}
      >
        <AlertTriangle aria-hidden className="size-3" /> {tr('字段偏差', 'Mismatch')}
      </span>
    )
  }
  if (item.status === 'unverified') {
    return (
      <span
        className="inline-flex items-center gap-0.5 rounded bg-danger/10 px-1 text-danger"
        title={item.reason}
        data-testid={`factcheck-badge-${item.citation_key}`}
      >
        <CircleAlert aria-hidden className="size-3" /> {tr('未检出', 'Not Found')}
      </span>
    )
  }
  return (
    <span
      className="inline-flex items-center gap-0.5 rounded bg-sunken px-1 text-fg-muted"
      title={item.reason}
      data-testid={`factcheck-badge-${item.citation_key}`}
    >
      {tr('核验异常', 'Check Error')}
    </span>
  )
}

export function VerifiedBadge({ entry, factCheck }: { entry: LibraryEntry; factCheck?: CitationVerifyItem }) {
  const { tr } = useI18n()
  if (entry.retraction?.status === 'retracted') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded bg-danger/10 px-1 text-danger" title={tr('来源记录显示已撤稿', 'Source records indicate retraction')}>
        <ShieldAlert aria-hidden className="size-3" /> {tr('已撤稿', 'Retracted')}
      </span>
    )
  }
  if (entry.verified === 'verified') {
    return (
      <span className="inline-flex items-center gap-0.5 text-ok" title={tr('字段已人工确认', 'Fields manually confirmed')}>
        <CheckCircle2 aria-hidden className="size-3" />
      </span>
    )
  }
  if (factCheck?.status === 'verified') return null
  return (
    <span className="text-fg-muted" title={tr('未验证：仅表示尚未经外部来源/人工确认，不代表文献不存在', 'Unverified: not yet checked externally or confirmed manually; does not imply non-existence')}>
      {tr('未验证', 'Unverified')}
    </span>
  )
}
