import { Button } from '@/components/ui/button'
import type { LatexBuildInfo } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { shortId } from '../hooks/useLatexSession'

export function LatexStatusBar({
  active,
  dirty,
  building,
  latest,
  staleNow,
  onJumpToLine,
}: {
  active: string | null
  dirty: boolean
  building: boolean
  latest: LatexBuildInfo | undefined
  staleNow: boolean
  onJumpToLine: (line: number) => void
}) {
  const { tr } = useI18n()
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line px-3 text-xs text-fg-muted" data-testid="latex-statusbar">
      <span className="min-w-0 truncate">
        {active ?? '—'}
        {dirty && <span className="text-warning">{tr(' · 未保存', ' · Unsaved')}</span>}
        {building && tr(' · 编译中', ' · Building')}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="h-5 px-1.5 text-xs"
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
      <span className="ml-auto shrink-0">
        {latest ? (
          <>
            {tr(
              `最近构建 ${shortId(latest.build_id)} · ${latest.status === 'ok' ? '成功' : '失败'}`,
              `Latest build ${shortId(latest.build_id)} · ${latest.status === 'ok' ? 'Succeeded' : 'Failed'}`,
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
