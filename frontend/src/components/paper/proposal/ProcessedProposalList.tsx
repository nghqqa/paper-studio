import { Loader2, RotateCcw, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { proposalActionLabel, proposalStatusLabel, type PaperProposal } from '@/lib/api/paperProposals'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { truncate } from './anchorUtils'

function StatusChip({ p }: { p: PaperProposal }) {
  const { locale } = useI18n()
  // rejected / undone / empty（模型未给正文，只给了说明）走中性的 sunken 配色；只有 failed 才是红色
  const cls =
    p.status === 'applied'
      ? 'bg-ok/10 text-ok'
      : p.status === 'rejected'
        ? 'bg-sunken text-fg-muted'
        : p.status === 'stale'
          ? 'bg-warning/10 text-warning'
          : p.status === 'failed'
            ? 'bg-danger/10 text-danger'
            : 'bg-sunken text-fg-muted'
  return <span className={cn('rounded px-1 text-2xs', cls)} data-testid={`proposal-status-${p.proposal_id}`}>{proposalStatusLabel(p.status, locale)}</span>
}

export function ProcessedProposalList({
  processed,
  canEdit,
  mode,
  verifyingId,
  hasVerifyFix,
  onUndo,
  onVerify,
}: {
  processed: PaperProposal[]
  canEdit: boolean
  mode: 'latex' | 'word'
  verifyingId: string | null
  hasVerifyFix: boolean
  onUndo: (p: PaperProposal) => void
  onVerify: (proposalId: string) => void
}) {
  const { tr, locale } = useI18n()
  const dateLocale = locale === 'en' ? 'en-US' : 'zh-CN'
  if (processed.length === 0) return null
  return (
    <details className="mt-2" data-testid="proposal-processed">
      <summary className="cursor-pointer text-xs text-fg-muted">{tr(`已处理记录（${processed.length}）`, `History (${processed.length})`)}</summary>
      <ul className="mt-1 space-y-1">
        {processed.map((p) => (
          <li key={p.proposal_id} className="rounded-md border border-line bg-panel p-1.5 text-xs">
            <div className="flex items-center gap-1.5">
              <StatusChip p={p} />
              <span className="truncate text-fg-muted" title={p.anchor.original_text}>
                {truncate(p.anchor.original_text)}
              </span>
              {p.status === 'applied' && canEdit && (
                <Button variant="ghost" size="xs" className="ml-auto h-5 px-1" onClick={() => onUndo(p)} data-testid={`proposal-undo-${p.proposal_id}`}>
                  <Undo2 aria-hidden className="size-3" /> {tr('撤销', 'Undo')}
                </Button>
              )}
            </div>
            {p.status === 'failed' && p.error && <div className="mt-0.5 text-danger">{p.error}</div>}
            {p.status === 'empty' && p.rationale && (
              <div className="mt-0.5 text-fg-muted" data-testid={`proposal-empty-reason-${p.proposal_id}`}>
                {tr('模型未生成正文：', 'No output from the model: ')}
                {p.rationale}
              </div>
            )}
            <div className="mt-0.5 text-2xs text-fg-muted">
              {new Date(p.created_at * 1000).toLocaleString(dateLocale)} · {proposalActionLabel(p.action, locale)} · {p.model || '—'}
              {p.applied_at && tr(` · 采纳于 ${new Date(p.applied_at * 1000).toLocaleTimeString(dateLocale)}`, ` · Applied at ${new Date(p.applied_at * 1000).toLocaleTimeString(dateLocale)}`)}
            </div>
            {mode === 'latex' && p.status === 'applied' && p.error_context && (
              <div className="mt-1 border-t border-line pt-1" data-testid={`proposal-verify-${p.proposal_id}`}>
                <div className="flex items-center gap-1.5">
                  <span className="text-2xs font-medium text-fg-muted">{tr('修复验证', 'Fix Verification')}</span>
                  {(p.verifications ?? []).slice(-1).map((v, i) => (
                    <span key={i} className={cn('rounded px-1 text-2xs', v.resolved ? 'bg-ok/10 text-ok' : 'bg-warning/10 text-warning')}>
                      {v.resolved ? tr('✓ 错误已消失', '✓ Fixed') : tr('⚠ 仍报错', '⚠ Still Failing')}
                    </span>
                  ))}
                  {(p.verifications?.length ?? 0) > 1 && (
                    <span className="text-2xs text-fg-muted">{tr(`共 ${p.verifications!.length} 次`, `${p.verifications!.length} runs`)}</span>
                  )}
                  {hasVerifyFix && canEdit && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="ml-auto h-5 px-1"
                      disabled={verifyingId === p.proposal_id}
                      onClick={() => onVerify(p.proposal_id)}
                      data-testid={`proposal-reverify-${p.proposal_id}`}
                    >
                      {verifyingId === p.proposal_id ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <RotateCcw aria-hidden className="size-3" />}
                      {tr('再次验证', 'Re-verify')}
                    </Button>
                  )}
                </div>
                {(p.verifications ?? []).slice(-3).map((v, i) => (
                  <div key={i} className="mt-0.5 text-2xs text-fg-muted">
                    {new Date(v.at * 1000).toLocaleTimeString(dateLocale)} · {v.resolved ? tr('编译通过，目标错误消失', 'Build passed; target error resolved') : tr('编译仍失败', 'Build still failing')} · {tr('构建', 'Build')}{' '}
                    {v.build_id.slice(-6)}
                    {v.issue_resolved && tr(' · Issue 已解决', ' · Issue resolved')}
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}
