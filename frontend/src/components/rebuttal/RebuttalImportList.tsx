import { useRef } from 'react'
import { FileUp, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { RebuttalItem, RebuttalMode, RebuttalState, RebuttalStatus } from '@/lib/api/rebuttal'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { RebuttalPill, StatusBadge } from './RebuttalArchiveView'
import { FIELD_CLS, STATUSES, categoryLabel, statusLabel } from './rebuttalHelpers'

export function RebuttalImportList({
  state,
  items,
  visible,
  reviewers,
  canEdit,
  importing,
  loadFailed,
  importText,
  importMode,
  reviewer,
  status,
  onImportText,
  onImportMode,
  onImportPasted,
  onImportFile,
  onReviewer,
  onStatus,
  onRetry,
  onSelectItem,
}: {
  state: RebuttalState | null
  items: RebuttalItem[]
  visible: RebuttalItem[]
  reviewers: string[]
  canEdit: boolean
  importing: boolean
  loadFailed: boolean
  importText: string
  importMode: RebuttalMode
  reviewer: string
  status: RebuttalStatus | ''
  onImportText: (v: string) => void
  onImportMode: (m: RebuttalMode) => void
  onImportPasted: () => void
  onImportFile: (f: File | undefined) => void
  onReviewer: (r: string) => void
  onStatus: (s: RebuttalStatus | '') => void
  onRetry: () => void
  onSelectItem: (id: string) => void
}) {
  const { tr, locale } = useI18n()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  return (
    <div className="space-y-2">
      <div className="space-y-1 rounded-md border border-line p-2" data-testid="rebuttal-import">
        <textarea
          className={cn(FIELD_CLS, 'min-h-20 resize-y')}
          value={importText}
          disabled={!canEdit || importing}
          placeholder={tr('粘贴审稿意见全文（识别 Reviewer #/Comment N/1. 等结构，多审稿人自动分组）…', 'Paste full reviewer comments (detects Reviewer # / Comment N / 1. structure)…')}
          onChange={(e) => onImportText(e.target.value)}
          data-testid="rebuttal-import-text"
        />
        <div className="flex items-center gap-1">
          <RebuttalPill active={importMode === 'replace'} onClick={() => onImportMode('replace')} testid="rebuttal-mode-replace" title={tr('替换现有条目并进入下一轮', 'Replace existing items and start next round')}>
            {tr('替换', 'Replace')}
          </RebuttalPill>
          <RebuttalPill active={importMode === 'append'} onClick={() => onImportMode('append')} testid="rebuttal-mode-append" title={tr('保留现有条目，追加导入', 'Keep existing items and append')}>
            {tr('追加', 'Append')}
          </RebuttalPill>
          <span className="flex-1" />
          <Button
            variant="ghost"
            size="xs"
            disabled={!canEdit || importing}
            onClick={() => fileInputRef.current?.click()}
            title={tr('上传 .txt / .md / .pdf（扫描件无文字层将明确报错）', 'Upload .txt / .md / .pdf (scanned PDFs without text layer will error)')}
            data-testid="rebuttal-import-file"
          >
            <FileUp aria-hidden className="size-3.5" />
            {tr('上传', 'Upload')}
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={!canEdit || importing || !importText.trim()}
            onClick={onImportPasted}
            data-testid="rebuttal-import-submit"
          >
            {importing ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
            {tr('拆条导入', 'Parse & Import')}
          </Button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.md,.markdown,.pdf"
          className="hidden"
          onChange={(e) => {
            onImportFile(e.target.files?.[0])
            e.target.value = ''
          }}
          data-testid="rebuttal-file-input"
        />
      </div>

      {state?.warnings && state.warnings.length > 0 && (
        <p className="rounded-md bg-info-bg px-2 py-1.5 text-2xs text-info-fg">{state.warnings.join(tr('；', '; '))}</p>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={tr('筛选', 'Filter')}>
          <RebuttalPill active={reviewer === ''} onClick={() => onReviewer('')} testid="rebuttal-reviewer-all">
            {tr('全部审稿人', 'All Reviewers')}
          </RebuttalPill>
          {reviewers.map((r) => (
            <RebuttalPill key={r} active={reviewer === r} onClick={() => onReviewer(r)}>
              {r}
            </RebuttalPill>
          ))}
          <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />
          <RebuttalPill active={status === ''} onClick={() => onStatus('')} testid="rebuttal-status-all">
            {tr('全部状态', 'All Statuses')}
          </RebuttalPill>
          {STATUSES.map((st) => (
            <RebuttalPill key={st} active={status === st} onClick={() => onStatus(st)} testid={`rebuttal-filter-${st}`}>
              {statusLabel(st, locale)}
            </RebuttalPill>
          ))}
        </div>
      )}

      {state === null && !loadFailed && <p className="p-2 text-fg-muted">{tr('加载中…', 'Loading…')}</p>}
      {loadFailed && items.length === 0 && (
        <div className="flex items-center gap-2 p-2">
          <span className="text-fg-muted">{tr('加载失败。', 'Failed to load.')}</span>
          <Button variant="outline" size="xs" onClick={onRetry} data-testid="rebuttal-retry">
            {tr('重试', 'Retry')}
          </Button>
        </div>
      )}
      {items.length === 0 && state !== null && (
        <div className="px-2 py-6 text-center text-fg-muted" data-testid="rebuttal-empty">
          {tr('暂无审稿意见条目——粘贴或上传评审意见开始。', 'No reviewer comments yet — paste or upload reviews to start.')}
        </div>
      )}

      <ul className="space-y-1.5">
        {visible.map((it) => (
          <li key={it.id}>
            <button
              type="button"
              className="w-full rounded-lg border border-line bg-panel p-2 text-left transition-colors hover:border-border-strong"
              onClick={() => onSelectItem(it.id)}
              data-testid={`rebuttal-item-${it.id}`}
            >
              <span className="mb-1 flex items-center gap-1.5">
                <span className="rounded bg-primary-soft px-1.5 py-0.5 text-2xs text-primary">{it.reviewer}</span>
                <span className="rounded bg-sunken px-1.5 py-0.5 text-2xs text-fg-muted">
                  {categoryLabel(it.category, locale)}
                </span>
                <span className="ml-auto">
                  <StatusBadge status={it.status} />
                </span>
              </span>
              <span className="line-clamp-2 text-fg-muted">{it.text}</span>
              {it.response && <span className="mt-1 block line-clamp-1 text-fg">{tr('回复：', 'Reply: ')}{it.response}</span>}
            </button>
          </li>
        ))}
      </ul>
      {items.length > 0 && visible.length === 0 && (
        <p className="px-2 py-4 text-center text-fg-muted" data-testid="rebuttal-filter-empty">
          {tr('当前筛选下暂无条目。', 'No items match the current filter.')}
        </p>
      )}
    </div>
  )
}
