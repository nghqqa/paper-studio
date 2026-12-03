import { Button } from '@/components/ui/button'
import type { LatexBuildInfo } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { shortId } from '../hooks/useLatexSession'

export function LatexStatusBar({
  active,
  fileLoading = false,
  dirty,
  building,
  canceling = false,
  latest,
  staleNow,
  onJumpToLine,
}: {
  active: string | null
  fileLoading?: boolean
  dirty: boolean
  building: boolean
  canceling?: boolean
  latest: LatexBuildInfo | undefined
  staleNow: boolean
  onJumpToLine: (line: number) => void
}) {
  const { tr } = useI18n()
  return (
    <footer className="flex min-h-6 shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 overflow-hidden border-t border-line px-3 py-0.5 text-xs text-fg-muted" data-testid="latex-statusbar">
      <span className="min-w-0 truncate">
        {active ?? (fileLoading ? tr('加载中…', 'Loading…') : '—')}
        {dirty && <span className="text-warning">{tr(' · 未保存', ' · Unsaved')}</span>}
        {building && (canceling ? tr(' · 取消中…', ' · Canceling…') : tr(' · 编译中', ' · Building'))}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="h-5 px-1.5 text-xs"
        disabled={!active || fileLoading}
        data-testid="latex-goto-line"
        onClick={() => {
          const raw = window.prompt(tr('跳转到行：', 'Go to line:'))
          if (raw == null) return
          const n = Number.parseInt(raw, 10)
          if (Number.isFinite(n)) onJumpToLine(n)
        }}
      >
        {tr('转到行', 'Go to line')}
      </Button>
      <span className="ml-auto min-w-0 truncate">
        {latest ? (
          <>
            {tr(
              `最近构建 ${shortId(latest.build_id)} · ${latest.status === 'ok' ? '成功' : latest.status === 'canceled' ? '已取消' : '失败'}`,
              `Latest build ${shortId(latest.build_id)} · ${latest.status === 'ok' ? 'Succeeded' : latest.status === 'canceled' ? 'Canceled' : 'Failed'}`,
            )}
            {latest.status === 'ok' ? ` · ${latest.duration_ms}ms` : ''}
            {staleNow && tr(' · 源码已变化，预览可能过期', ' · Source edited, preview may be stale')}
          </>
        ) : (
          tr('尚未编译', 'Not built yet')
        )}
      </span>
    </footer>
  )
}
