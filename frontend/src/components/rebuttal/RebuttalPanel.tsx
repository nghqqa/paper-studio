import { useMemo, useState } from 'react'
import { Download, Loader2, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { RebuttalArchiveView } from './RebuttalArchiveView'
import { RebuttalImportList } from './RebuttalImportList'
import { RebuttalItemDetail } from './RebuttalItemDetail'
import { RebuttalSimulateView } from './RebuttalSimulateView'
import { EXPORTS } from './rebuttalHelpers'
import { useRebuttalState } from './useRebuttalState'

type BudgetPresetId = 'none' | 'openreview' | 'neurips' | 'cvpr'

const BUDGET_PRESETS: Record<BudgetPresetId, { chars: number; labelZh: string; labelEn: string }> = {
  none: { chars: 0, labelZh: '无预算限制', labelEn: 'No limit' },
  openreview: { chars: 5000, labelZh: 'OpenReview (5000 字符)', labelEn: 'OpenReview (5,000 chars)' },
  neurips: { chars: 6000, labelZh: 'NeurIPS / ICLR (6000 字符)', labelEn: 'NeurIPS / ICLR (6,000 chars)' },
  cvpr: { chars: 4500, labelZh: 'CVPR 1 页 (≈4500 字符)', labelEn: 'CVPR 1-Page (~4,500 chars)' },
}

function countWords(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (text.match(/[A-Za-z0-9]+/g) ?? []).length
  return cjk + latin
}

export function RebuttalPanel({
  pid,
  canEdit,
  activeFile,
  cursorLine,
  onJump,
  mode = 'latex',
}: {
  pid: string
  canEdit: boolean
  activeFile: string | null
  cursorLine: number | null
  onJump: (file: string, line: number) => void
  /** B3：word 模式不调 /comments、无源码跳转，快照锚点改挂 Word 版本列表。 */
  mode?: 'latex' | 'word'
}) {
  const { tr } = useI18n()
  const rb = useRebuttalState({ pid, canEdit, activeFile, cursorLine })
  const [simulateOpen, setSimulateOpen] = useState(false)
  const [budgetPreset, setBudgetPreset] = useState<BudgetPresetId>('none')

  const budgetStats = useMemo(() => {
    let totalChars = 0
    let totalWords = 0
    const byReviewer = new Map<string, number>()
    for (const it of rb.items) {
      const resp = rb.selected && rb.form && it.id === rb.selected.id ? rb.form.response : it.response
      const len = (resp ?? '').trim().length
      totalChars += len
      totalWords += countWords(resp ?? '')
      byReviewer.set(it.reviewer, (byReviewer.get(it.reviewer) ?? 0) + len)
    }
    return { totalChars, totalWords, byReviewer: [...byReviewer.entries()] }
  }, [rb.items, rb.selected, rb.form])

  const budgetLimit = BUDGET_PRESETS[budgetPreset].chars
  const overBudget = budgetLimit > 0 && budgetStats.totalChars > budgetLimit
  const budgetRatio = budgetLimit > 0 ? Math.min(100, Math.round((budgetStats.totalChars / budgetLimit) * 100)) : 0

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel" data-testid="rebuttal-panel">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-fg" data-testid="rebuttal-progress">
            {tr('回复信', 'Rebuttal')}{' '}
            {rb.items.length > 0 && (
              <span className="text-fg-muted">
                {tr(
                  `已修改 ${rb.addressed} / 总 ${rb.items.length} 条${rb.state && rb.state.round > 0 ? ` · 第 ${rb.state.round} 轮` : ''}`,
                  `${rb.addressed} / ${rb.items.length} addressed${rb.state && rb.state.round > 0 ? ` · Round ${rb.state.round}` : ''}`,
                )}
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            variant={simulateOpen ? 'primary' : 'ghost'}
            size="sm"
            className="h-6 gap-0.5 px-1.5 text-2xs"
            onClick={() => setSimulateOpen((v) => !v)}
            data-testid="rebuttal-simulate-toggle"
            title={tr('投稿前 AI 模拟审稿（预演）', 'Pre-submission simulated peer review')}
          >
            <Sparkles aria-hidden className="size-3" />
            {tr('模拟审稿', 'Simulate')}
          </Button>
          {EXPORTS.map(({ fmt, label }) => (
            <Button
              key={fmt}
              variant="ghost"
              size="sm"
              className="h-6 gap-0.5 px-1.5 text-2xs"
              disabled={rb.items.length === 0 || rb.exportFmt !== null}
              onClick={() => void rb.doExport(fmt)}
              aria-label={tr(`导出 ${label} 回复信`, `Export rebuttal as ${label}`)}
              title={tr(`导出 ${label} 回复信`, `Export rebuttal as ${label}`)}
              data-testid={`rebuttal-export-${fmt}`}
            >
              {rb.exportFmt === fmt ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <Download aria-hidden className="size-3" />}
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-2 text-xs">
        {rb.banner && (
          <p role="alert" className="mb-2 rounded-md bg-danger/10 px-2 py-1.5 text-2xs text-danger" data-testid="rebuttal-error">
            {rb.banner}
          </p>
        )}
        {rb.notice && (
          <p className="mb-2 rounded-md bg-info-bg px-2 py-1.5 text-2xs text-info-fg" data-testid="rebuttal-notice">
            {rb.notice}
          </p>
        )}

        {rb.items.length > 0 && (
          <div className="mb-2 space-y-1.5 rounded-md border border-line bg-sunken/70 p-2 text-2xs" data-testid="rebuttal-budget-bar">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="rebuttal-budget-select" className="text-fg-muted">
                {tr('篇幅预算', 'Length Budget')}
              </label>
              <select
                id="rebuttal-budget-select"
                value={budgetPreset}
                onChange={(e) => setBudgetPreset(e.target.value as BudgetPresetId)}
                className="rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-fg"
                data-testid="rebuttal-budget-preset"
              >
                {(Object.keys(BUDGET_PRESETS) as BudgetPresetId[]).map((k) => (
                  <option key={k} value={k}>
                    {tr(BUDGET_PRESETS[k].labelZh, BUDGET_PRESETS[k].labelEn)}
                  </option>
                ))}
              </select>
              <span
                className={cn('ml-auto tabular-nums font-medium', overBudget ? 'text-danger' : 'text-fg')}
                data-testid="rebuttal-budget-summary"
              >
                {budgetLimit > 0
                  ? tr(
                      `${budgetStats.totalChars} / ${budgetLimit} 字符（${budgetStats.totalWords} 词）`,
                      `${budgetStats.totalChars} / ${budgetLimit} chars (${budgetStats.totalWords} words)`,
                    )
                  : tr(
                      `共 ${budgetStats.totalChars} 字符 · ${budgetStats.totalWords} 词`,
                      `${budgetStats.totalChars} chars · ${budgetStats.totalWords} words`,
                    )}
              </span>
            </div>
            {budgetLimit > 0 && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel">
                <div
                  className={cn(
                    'h-full transition-all',
                    overBudget ? 'bg-danger' : budgetRatio >= 85 ? 'bg-warning' : 'bg-primary',
                  )}
                  style={{ width: `${budgetRatio}%` }}
                />
              </div>
            )}
            {overBudget && (
              <p className="text-danger" role="status" data-testid="rebuttal-budget-over">
                {tr(
                  `已超出预算 ${budgetStats.totalChars - budgetLimit} 字符，建议精简表述`,
                  `Over budget by ${budgetStats.totalChars - budgetLimit} chars; consider tightening replies`,
                )}
              </p>
            )}
            {budgetStats.byReviewer.length > 0 && (
              <div className="flex flex-wrap gap-1.5 text-fg-muted" data-testid="rebuttal-budget-reviewers">
                {budgetStats.byReviewer.map(([rev, chars]) => (
                  <span key={rev} className="rounded bg-panel px-1.5 py-0.5 tabular-nums">
                    {rev}: {chars}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {(rb.rounds.length > 0 || rb.viewRound !== 'current') && (
          <div className="mb-2 flex flex-wrap items-center gap-1" data-testid="rebuttal-rounds">
            <button
              type="button"
              className={cn('rounded px-1.5 py-0.5 text-2xs', rb.viewRound === 'current' ? 'bg-primary-soft text-primary' : 'bg-sunken text-fg-muted hover:text-fg')}
              onClick={() => void rb.openRound('current')}
              data-testid="rebuttal-round-current"
            >
              {tr(`第 ${rb.state?.round ?? 1} 轮（当前）`, `Round ${rb.state?.round ?? 1} (Current)`)}
            </button>
            {rb.rounds.map((r) => (
              <button
                key={r.round}
                type="button"
                className={cn('rounded px-1.5 py-0.5 text-2xs', rb.viewRound === r.round ? 'bg-primary-soft text-primary' : 'bg-sunken text-fg-muted hover:text-fg')}
                onClick={() => void rb.openRound(r.round)}
                title={tr(`第 ${r.round} 轮归档（${r.items} 条，只读）`, `Round ${r.round} Archive (${r.items} items, read-only)`)}
                data-testid={`rebuttal-round-${r.round}`}
              >
                {tr(`第 ${r.round} 轮`, `Round ${r.round}`)}
              </button>
            ))}
          </div>
        )}

        {simulateOpen ? (
          <RebuttalSimulateView
            pid={pid}
            canEdit={canEdit}
            mode={mode}
            activeFile={activeFile}
            onImportedToRebuttal={async () => {
              await rb.load()
              setSimulateOpen(false)
            }}
          />
        ) : rb.viewRound !== 'current' && rb.roundDetail ? (
          <RebuttalArchiveView roundDetail={rb.roundDetail} />
        ) : rb.selected && rb.form ? (
          <RebuttalItemDetail
            pid={pid}
            mode={mode}
            selected={rb.selected}
            form={rb.form}
            canEdit={canEdit}
            activeFile={activeFile}
            cursorLine={cursorLine}
            aiEnabled={rb.aiEnabled}
            aiBusy={rb.aiBusy && rb.draftItemId === rb.selected.id}
            streamingDraft={rb.draftItemId === rb.selected.id ? rb.streamingDraft : null}
            useSnapshotDiff={rb.useSnapshotDiff}
            onToggleSnapshotDiff={rb.setUseSnapshotDiff}
            snapshotDiffPreview={rb.snapshotDiffPreview?.itemId === rb.selected.id ? rb.snapshotDiffPreview : null}
            diffLoading={rb.diffLoading}
            onPullSnapshotDiff={() => void rb.pullSnapshotDiff()}
            dirty={rb.dirty}
            saving={rb.saving}
            onBack={() => rb.setActiveId(null)}
            onJump={onJump}
            onPatchForm={rb.patchForm}
            onSwitchStatus={(st) => void rb.switchStatus(st)}
            onLinkCursor={rb.linkCursor}
            onRunDraft={() => void rb.runDraft()}
            onCancelDraft={rb.cancelDraft}
            onAdoptDraft={rb.adoptDraft}
            onSaveItem={() => void rb.saveItem()}
            onReload={() => void rb.load()}
          />
        ) : (
          <RebuttalImportList
            state={rb.state}
            items={rb.items}
            visible={rb.visible}
            reviewers={rb.reviewers}
            canEdit={canEdit}
            importing={rb.importing}
            loadFailed={rb.loadFailed}
            importText={rb.importText}
            importMode={rb.importMode}
            reviewer={rb.reviewer}
            status={rb.status}
            onImportText={rb.setImportText}
            onImportMode={rb.setImportMode}
            onImportPasted={rb.importPasted}
            onImportFile={rb.importFile}
            onReviewer={rb.setReviewer}
            onStatus={rb.setStatus}
            onRetry={() => void rb.load()}
            onSelectItem={(id) => rb.setActiveId(id)}
          />
        )}
      </div>
    </div>
  )
}
