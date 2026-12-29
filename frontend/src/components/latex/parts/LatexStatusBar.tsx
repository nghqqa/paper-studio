import { useEffect, useRef, useState } from 'react'
import { BarChart3, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { LatexBuildInfo } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import type { WholeDocBreakdown } from '../editorEnhancements'
import { shortId } from '../hooks/useLatexSession'

export function LatexStatusBar({
  active,
  fileLoading = false,
  dirty,
  building,
  canceling = false,
  latest,
  staleNow,
  wordBreakdown = null,
  onJumpToLine,
  onJumpSection,
}: {
  active: string | null
  fileLoading?: boolean
  dirty: boolean
  building: boolean
  canceling?: boolean
  latest: LatexBuildInfo | undefined
  staleNow: boolean
  wordBreakdown?: WholeDocBreakdown | null
  onJumpToLine: (line: number) => void
  onJumpSection?: (file: string, line: number) => void
}) {
  const { tr } = useI18n()
  const [statsOpen, setStatsOpen] = useState(false)
  const popRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!statsOpen) return
    const onDocDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setStatsOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStatsOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [statsOpen])

  return (
    <footer className="relative flex min-h-6 shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-line px-3 py-0.5 text-xs text-fg-muted" data-testid="latex-statusbar">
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
      {wordBreakdown && (
        <div className="relative" ref={popRef}>
          <button
            type="button"
            className="inline-flex h-5 items-center gap-1 rounded px-1.5 tabular-nums text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg"
            onClick={() => setStatsOpen((v) => !v)}
            title={tr('点击查看分节净字数与图表/公式统计', 'Click to view per-section net word count & float/equation stats')}
            data-testid="latex-wordcount-trigger"
          >
            <BarChart3 aria-hidden className="size-3" />
            <span>
              {tr(
                `净字数 ${wordBreakdown.totalCjk} 字 · ${wordBreakdown.totalWords} 词`,
                `Net ${wordBreakdown.totalCjk} CJK · ${wordBreakdown.totalWords} words`,
              )}
            </span>
          </button>
          {statsOpen && (
            <div
              role="dialog"
              aria-label={tr('学术净字数统计', 'Academic Net Word Count')}
              className="absolute bottom-7 left-0 z-popover w-80 max-w-[90vw] rounded-md border border-line bg-panel p-3 text-xs text-fg shadow-lg"
              data-testid="latex-wordcount-popover"
            >
              <div className="mb-2 flex items-center justify-between border-b border-line pb-1.5">
                <span className="font-medium text-fg-strong">
                  {tr('学术净字数统计', 'Academic Net Word Count')}
                </span>
                <button
                  type="button"
                  onClick={() => setStatsOpen(false)}
                  className="rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"
                  aria-label={tr('关闭', 'Close')}
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 rounded bg-sunken p-2 tabular-nums">
                <div>
                  <div className="text-2xs text-fg-muted">{tr('整篇净字数', 'Whole Paper (Net)')}</div>
                  <div className="font-medium text-fg-strong" data-testid="latex-wc-total">
                    {tr(`${wordBreakdown.totalCjk} 字 · ${wordBreakdown.totalWords} 词`, `${wordBreakdown.totalCjk} CJK · ${wordBreakdown.totalWords} words`)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs text-fg-muted">{tr('Abstract 摘要', 'Abstract')}</div>
                  <div className="font-medium text-fg-strong" data-testid="latex-wc-abstract">
                    {wordBreakdown.hasAbstract
                      ? tr(`${wordBreakdown.abstractCjk} 字 · ${wordBreakdown.abstractWords} 词`, `${wordBreakdown.abstractCjk} CJK · ${wordBreakdown.abstractWords} words`)
                      : tr('未检测到', 'Not detected')}
                  </div>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3 tabular-nums text-2xs text-fg-muted" data-testid="latex-wc-objects">
                <span>{tr(`公式 ${wordBreakdown.counts.equations}`, `Equations ${wordBreakdown.counts.equations}`)}</span>
                <span>{tr(`图 ${wordBreakdown.counts.figures}`, `Figures ${wordBreakdown.counts.figures}`)}</span>
                <span>{tr(`表 ${wordBreakdown.counts.tables}`, `Tables ${wordBreakdown.counts.tables}`)}</span>
                <span className="ml-auto">{tr(`${wordBreakdown.fileCount} 文件`, `${wordBreakdown.fileCount} files`)}</span>
              </div>
              {wordBreakdown.sections.length > 0 && (
                <div className="mt-2 border-t border-line pt-2">
                  <div className="mb-1 text-2xs font-medium text-fg-muted">
                    {tr('各章节净词数分布', 'Per-Section Breakdown')}
                  </div>
                  <div className="max-h-44 space-y-1 overflow-auto" data-testid="latex-wc-sections">
                    {wordBreakdown.sections.map((sec, idx) => (
                      <button
                        key={`${sec.file}:${sec.line}:${idx}`}
                        type="button"
                        onClick={() => {
                          onJumpSection?.(sec.file, sec.line)
                          setStatsOpen(false)
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors hover:bg-hover"
                      >
                        <span className="min-w-0 truncate text-fg">{sec.title}</span>
                        <span className="shrink-0 tabular-nums text-2xs text-fg-muted">
                          {sec.cjk > 0
                            ? tr(`${sec.cjk} 字 / ${sec.words} 词`, `${sec.cjk} CJK / ${sec.words} w`)
                            : tr(`${sec.words} 词`, `${sec.words} w`)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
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
