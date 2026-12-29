import { ArrowLeft, Loader2, LocateFixed, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { RebuttalItem, RebuttalStatus } from '@/lib/api/rebuttal'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { RebuttalAnchorPicker } from './RebuttalAnchorPicker'
import { RebuttalPill } from './RebuttalArchiveView'
import { FIELD_CLS, type ItemForm, STATUSES, categoryLabel, statusLabel } from './rebuttalHelpers'

export function RebuttalItemDetail({
  pid,
  mode,
  selected,
  form,
  canEdit,
  activeFile,
  cursorLine,
  aiEnabled,
  aiBusy,
  streamingDraft,
  useSnapshotDiff = true,
  onToggleSnapshotDiff,
  snapshotDiffPreview = null,
  diffLoading = false,
  onPullSnapshotDiff,
  dirty,
  saving,
  onBack,
  onJump,
  onPatchForm,
  onSwitchStatus,
  onLinkCursor,
  onRunDraft,
  onCancelDraft,
  onAdoptDraft,
  onSaveItem,
  onReload,
}: {
  pid: string
  mode: 'latex' | 'word'
  selected: RebuttalItem
  form: ItemForm
  canEdit: boolean
  activeFile: string | null
  cursorLine: number | null
  aiEnabled: boolean
  aiBusy: boolean
  streamingDraft?: string | null
  useSnapshotDiff?: boolean
  onToggleSnapshotDiff?: (v: boolean) => void
  snapshotDiffPreview?: { diff: string; truncated: boolean } | null
  diffLoading?: boolean
  onPullSnapshotDiff?: () => void
  dirty: boolean
  saving: boolean
  onBack: () => void
  onJump: (file: string, line: number) => void
  onPatchForm: (patch: Partial<ItemForm>) => void
  onSwitchStatus: (st: RebuttalStatus) => void
  onLinkCursor: () => void
  onRunDraft: () => void
  onCancelDraft?: () => void
  onAdoptDraft: () => void
  onSaveItem: () => void
  onReload: () => void
}) {
  const { tr, locale } = useI18n()
  return (
    <div className="space-y-2" data-testid="rebuttal-detail">
      <button type="button" className="flex items-center gap-1 text-2xs text-fg-muted hover:text-fg" onClick={onBack} data-testid="rebuttal-back">
        <ArrowLeft aria-hidden className="size-3" /> {tr('返回列表', 'Back to list')}
      </button>
      <p className="flex items-center gap-1.5">
        <span className="rounded bg-primary-soft px-1.5 py-0.5 text-2xs text-primary">{selected.reviewer}</span>
        <span className="rounded bg-sunken px-1.5 py-0.5 text-2xs text-fg-muted">
          {categoryLabel(selected.category, locale)}
        </span>
        <span className="ml-auto text-2xs text-fg-muted">{selected.id}</span>
      </p>
      <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-2 leading-5 text-fg-muted">
        {selected.text}
      </blockquote>

      <div className="flex items-center gap-1">
        <span className="text-2xs text-fg-muted">{tr('状态', 'Status')}</span>
        {STATUSES.map((st) => (
          <RebuttalPill key={st} active={form.status === st} onClick={() => onSwitchStatus(st)} testid={`rebuttal-status-${st}`}>
            {statusLabel(st, locale)}
          </RebuttalPill>
        ))}
      </div>

      <label className="block space-y-1">
        <span className="text-2xs text-fg-muted">{tr('作者回复', 'Author Response')}</span>
        <textarea
          className={cn(FIELD_CLS, 'max-h-56 min-h-24 resize-y')}
          value={form.response}
          disabled={!canEdit}
          placeholder={tr('针对该条意见的回复（礼貌、逐点、可核查）…', 'Response to this comment (polite, point-by-point, verifiable)…')}
          onChange={(e) => onPatchForm({ response: e.target.value })}
          data-testid="rebuttal-response-input"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-2xs text-fg-muted">{tr('修改摘要', 'Changes Summary')}</span>
        <input
          className={FIELD_CLS}
          value={form.editsSummary}
          disabled={!canEdit}
          placeholder={tr('对应修改了什么（用于导出信中的 Changes）', 'Summary of manuscript edits (for exported Changes section)')}
          onChange={(e) => onPatchForm({ editsSummary: e.target.value })}
          data-testid="rebuttal-edits-input"
        />
      </label>

      <div className="space-y-1">
        <span className="text-2xs text-fg-muted">{tr('修改位置', 'Revision Location')}</span>
        <div className="grid grid-cols-2 gap-1">
          <input
            className={FIELD_CLS}
            value={form.location.file ?? ''}
            disabled={!canEdit}
            placeholder={tr('位置（如 main.tex 或 第2节）', 'Location (e.g. main.tex or Sec. 2)')}
            onChange={(e) => onPatchForm({ location: { ...form.location, file: e.target.value || null } })}
            data-testid="rebuttal-loc-file"
          />
          <input
            className={FIELD_CLS}
            type="number"
            min={1}
            value={form.location.line ?? ''}
            disabled={!canEdit}
            placeholder={tr('行号', 'Line')}
            onChange={(e) => onPatchForm({ location: { ...form.location, line: e.target.value ? Number(e.target.value) : null } })}
            data-testid="rebuttal-loc-line"
          />
          <input
            className={FIELD_CLS}
            value={form.location.section ?? ''}
            disabled={!canEdit}
            placeholder={tr('章节 / 小节', 'Section / Subsection')}
            onChange={(e) => onPatchForm({ location: { ...form.location, section: e.target.value || null } })}
            data-testid="rebuttal-loc-section"
          />
          <input
            className={FIELD_CLS}
            value={form.location.label ?? ''}
            disabled={!canEdit}
            placeholder={tr('图表 / 公式标记', 'Figure / Equation label')}
            onChange={(e) => onPatchForm({ location: { ...form.location, label: e.target.value || null } })}
            data-testid="rebuttal-loc-label"
          />
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="xs"
            disabled={!canEdit || !activeFile || cursorLine == null}
            onClick={onLinkCursor}
            title={activeFile ? tr(`关联当前光标：${activeFile} 第 ${cursorLine} 行`, `Link cursor: ${activeFile} line ${cursorLine}`) : tr('先在编辑器中打开文件', 'Open a file in the editor first')}
            data-testid="rebuttal-link-cursor"
          >
            <LocateFixed aria-hidden className="size-3.5" />
            {tr('关联当前光标位置', 'Link Cursor Position')}
          </Button>
          {form.location.file && form.location.line ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onJump(form.location.file as string, form.location.line as number)}
              data-testid="rebuttal-jump"
            >
              {tr('跳转', 'Jump')}
            </Button>
          ) : null}
        </div>
      </div>

      <RebuttalAnchorPicker pid={pid} mode={mode} item={selected} canEdit={canEdit} onChanged={onReload} />

      <div className="space-y-1 rounded-md border border-line p-2" data-testid="rebuttal-ai-area">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="soft"
            size="xs"
            disabled={!canEdit || !aiEnabled || aiBusy}
            onClick={onRunDraft}
            title={aiEnabled ? tr('生成 AI 回复建议（仅写入草稿建议，不改动你的回复）', 'Generate AI draft response (preview only; will not overwrite your response)') : tr('团队已禁用 AI 功能', 'AI features are disabled by your team')}
            data-testid="rebuttal-ai-draft"
          >
            {aiBusy ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <Sparkles aria-hidden className="size-3.5" />}
            {tr('AI 起草回复', 'AI Draft Reply')}
          </Button>
          {selected.snapshot && onPullSnapshotDiff && (
            <Button
              variant="outline"
              size="xs"
              disabled={diffLoading}
              onClick={onPullSnapshotDiff}
              data-testid="rebuttal-pull-diff"
            >
              {diffLoading ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
              {tr('拉取改动 Diff', 'Pull Snapshot Diff')}
            </Button>
          )}
          {selected.snapshot && onToggleSnapshotDiff && (
            <label className="inline-flex cursor-pointer items-center gap-1 text-2xs text-fg-muted">
              <input
                type="checkbox"
                checked={useSnapshotDiff}
                onChange={(e) => onToggleSnapshotDiff(e.target.checked)}
                data-testid="rebuttal-use-diff-toggle"
              />
              {tr('结合快照 Diff 起草', 'Use snapshot diff')}
            </label>
          )}
          {aiBusy && onCancelDraft && (
            <Button variant="ghost" size="xs" onClick={onCancelDraft} data-testid="rebuttal-ai-stop">
              {tr('停止', 'Stop')}
            </Button>
          )}
          {!aiEnabled && <span className="text-2xs text-fg-muted">{tr('团队已禁用 AI', 'AI disabled by org')}</span>}
        </div>
        {snapshotDiffPreview && snapshotDiffPreview.diff && (
          <pre
            className="max-h-36 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-2 font-mono text-2xs text-fg-muted"
            data-testid="rebuttal-snapshot-diff-preview"
          >
            {snapshotDiffPreview.diff}
          </pre>
        )}
        {aiBusy && streamingDraft !== null && streamingDraft !== undefined && (
          <p className="whitespace-pre-wrap rounded-md bg-sunken p-2 leading-5 text-fg-muted" data-testid="rebuttal-ai-streaming">
            {streamingDraft || tr('正在起草回复…', 'Drafting response…')}
          </p>
        )}
        {selected.ai_draft && (
          <div className="space-y-1">
            <p className="whitespace-pre-wrap rounded-md bg-sunken p-2 leading-5 text-fg-muted" data-testid="rebuttal-ai-preview">
              {selected.ai_draft.response_draft}
              {selected.ai_draft.edits_summary_draft ? (
                <>
                  {'\n'}
                  <span className="text-2xs">{tr('修改摘要建议：', 'Suggested changes summary: ')}{selected.ai_draft.edits_summary_draft}</span>
                </>
              ) : null}
            </p>
            <Button
              variant="outline"
              size="xs"
              disabled={!canEdit}
              onClick={onAdoptDraft}
              title={tr('把 AI 草稿填入上方回复框，确认修改后再保存', 'Fill AI draft into response box above; review and save')}
              data-testid="rebuttal-adopt-ai"
            >
              {tr('采纳 AI 草稿填入回复框', 'Use AI Draft')}
            </Button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-1">
        {dirty && <span className="text-2xs text-fg-muted">{tr('未保存', 'Unsaved')}</span>}
        <Button variant="primary" size="xs" disabled={!canEdit || !dirty || saving} onClick={onSaveItem} data-testid="rebuttal-save">
          {saving ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
          {tr('保存回复', 'Save Reply')}
        </Button>
      </div>
    </div>
  )
}
