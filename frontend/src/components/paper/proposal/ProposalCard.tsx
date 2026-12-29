import { useMemo, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, FileWarning, Lock, Sparkles, X, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { proposalActionLabel, protectionLabel, type PaperProposal } from '@/lib/api/paperProposals'
import { useI18n } from '@/lib/i18n'
import { hasRecordedInsertAnchor, isInsertAnchor } from '../proposalApply'
import { computeDiff } from '../proposalDiff'
import { truncate } from './anchorUtils'
import { activeUnknownCitations, effectiveProtectionFlags } from './protectionCheck'

const REFINE_CHIPS: ReadonlyArray<{ zh: string; en: string }> = [
  { zh: '更简洁', en: 'More concise' },
  { zh: '更学术', en: 'More academic' },
  { zh: '保留原术语', en: 'Keep original terms' },
]

export function ProposalCard({
  p,
  activePath,
  expanded,
  onToggle,
  canEdit,
  busy = false,
  ackedText,
  onToggleAck,
  needsRelocate = false,
  batchChecked,
  onBatchCheck,
  showBatch,
  onLocate,
  onOpenTargetFile,
  onApply,
  onInsertAtCursor,
  onReject,
  onRefine,
  editing,
  onStartEdit,
  editedText,
  onEditedText,
  onCancelEdit,
  onApplyEdited,
}: {
  p: PaperProposal
  activePath?: string | null
  expanded: boolean
  onToggle(): void
  canEdit: boolean
  busy?: boolean
  ackedText?: string
  onToggleAck(candidateText: string): void
  needsRelocate?: boolean
  batchChecked: boolean
  onBatchCheck(): void
  showBatch: boolean
  onLocate(): void
  onOpenTargetFile?(): void
  onApply(): void
  onInsertAtCursor?(candidateText?: string): void
  onReject(): void
  onRefine?(instruction: string): void
  editing: boolean
  onStartEdit(): void
  editedText: string
  onEditedText(s: string): void
  onCancelEdit(): void
  onApplyEdited(): void
}) {
  const { tr, locale } = useI18n()
  const [refining, setRefining] = useState(false)
  const [refineText, setRefineText] = useState('')
  const candidateText = editing ? editedText : p.suggested_text
  const parts = useMemo(() => computeDiff(p.anchor.original_text, candidateText), [p.anchor.original_text, candidateText])
  const activeFlags = useMemo(() => effectiveProtectionFlags(p, candidateText), [p, candidateText])
  const unknownCites = useMemo(() => activeUnknownCitations(p, candidateText), [p, candidateText])
  const hasUnknownCites = unknownCites.length > 0 || activeFlags.includes('unknown_citations')
  const hasProtection = activeFlags.length > 0
  const acked = hasProtection && ackedText === candidateText
  const isInsert = isInsertAnchor({
    original_text: p.anchor.original_text,
    context_before: p.anchor.context_before,
    context_after: p.anchor.context_after,
    insert: p.anchor.insert ?? (p.action === 'writing' && p.anchor.original_text === ''),
    offset: p.anchor.offset,
    paragraph_index: p.anchor.paragraph_index,
    paragraph_text: p.anchor.paragraph_text,
  })
  const missingAnchor =
    isInsert &&
    !hasRecordedInsertAnchor(
      {
        original_text: p.anchor.original_text,
        context_before: p.anchor.context_before,
        context_after: p.anchor.context_after,
        offset: p.anchor.offset,
        paragraph_index: p.anchor.paragraph_index,
        paragraph_text: p.anchor.paragraph_text,
        inline_offset: p.anchor.inline_offset,
        inline_before: p.anchor.inline_before,
        inline_after: p.anchor.inline_after,
      },
      p.mode,
    )
  const showCursorInsertAction = isInsert && (missingAnchor || needsRelocate)
  const isOtherFile = Boolean(activePath && p.anchor.file && p.anchor.file !== activePath)
  const headerTitle = p.anchor.original_text
    ? truncate(p.anchor.original_text, 36)
    : tr(`【光标插入】${truncate(p.suggested_text, 28)}`, `[Insert] ${truncate(p.suggested_text, 28)}`)

  return (
    <li className="rounded-lg border border-line bg-panel text-xs shadow-sm transition-colors hover:border-border-strong" data-testid={`proposal-${p.proposal_id}`}>
      <div className="flex items-center gap-1.5 p-2">
        {showBatch && <input type="checkbox" className="shrink-0 accent-primary" checked={batchChecked} onChange={onBatchCheck} aria-label={tr('加入批量', 'Include in batch')} />}
        <button className="min-w-0 flex-1 text-left" onClick={onToggle}>
          <span className="block truncate font-medium text-fg-strong" title={p.anchor.original_text || p.suggested_text}>
            {headerTitle}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1 text-2xs text-fg-muted">
            {p.origin === 'human' ? (
              <span className="rounded bg-info-bg px-1 font-medium text-info-fg" data-testid={`proposal-origin-human-${p.proposal_id}`}>
                {tr('人工建议', 'Human')}
              </span>
            ) : p.origin === 'mcp' ? (
              <span className="rounded bg-sunken px-1 font-medium text-fg">MCP</span>
            ) : (
              <span className="rounded bg-sunken px-1 font-medium text-fg">{proposalActionLabel(p.action, locale)}</span>
            )}
            {p.parent_proposal_id && (
              <span className="rounded bg-primary-soft px-1 text-primary">{tr('微调迭代', 'Refined')}</span>
            )}
            <span>· {p.origin === 'human' ? (p.created_by || tr('协作者', 'Collaborator')) : (p.model || '—')}</span>
            <span className={isOtherFile ? 'rounded bg-warning-soft px-1 text-warning-foreground' : undefined}>
              · {p.anchor.file}
              {isOtherFile ? tr('（非当前文件）', ' (other file)') : ''}
            </span>
            {hasProtection && (
              <span
                className={
                  hasUnknownCites
                    ? 'inline-flex items-center gap-0.5 rounded bg-danger-bg px-1 font-medium text-danger-fg'
                    : 'inline-flex items-center gap-0.5 rounded bg-warning-soft px-1 text-warning-foreground'
                }
                data-testid={`proposal-flags-${p.proposal_id}`}
              >
                <FileWarning aria-hidden className="size-3" />
                {activeFlags.map((f) => protectionLabel(f, locale)).join(tr('、', ', '))}
              </span>
            )}
          </span>
        </button>
        <button className="shrink-0 rounded p-0.5 text-fg-muted transition-colors hover:bg-hover hover:text-fg" onClick={onToggle} aria-label={tr('展开差异', 'Toggle diff')}>
          {expanded ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
        </button>
      </div>
      {expanded && (
        <div className="border-t border-line px-2 py-2">
          {p.rationale && <div className="mb-1 text-2xs leading-4 text-fg-muted">{tr('理由：', 'Rationale: ')}{p.rationale}</div>}
          <div className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-sunken p-2 text-xs leading-5" data-testid={`proposal-diff-${p.proposal_id}`}>
            {parts.map((part, i) => {
              if (part.type === 'same') return <span key={i}>{part.text}</span>
              if (part.type === 'del') return <del key={i} className="bg-danger/10 text-danger">{part.text}</del>
              return <ins key={i} className="bg-ok/10 text-ok no-underline">{part.text}</ins>
            })}
          </div>
          {isOtherFile && (
            <div className="mt-1.5 flex items-center gap-2 rounded-md bg-info-bg/70 px-2 py-1 text-2xs text-info-fg" data-testid={`proposal-other-file-${p.proposal_id}`}>
              <span className="min-w-0 flex-1">
                {tr(`目标文件为 ${p.anchor.file}，当前打开的是 ${activePath}。`, `Target file is ${p.anchor.file}; currently viewing ${activePath}.`)}
              </span>
              {onOpenTargetFile && (
                <Button size="xs" variant="outline" onClick={onOpenTargetFile} data-testid={`proposal-open-target-${p.proposal_id}`}>
                  {tr('打开目标文件', 'Open Target File')}
                </Button>
              )}
            </div>
          )}
          {showCursorInsertAction && canEdit && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1.5 text-2xs text-warning-foreground" role="status" data-testid={`proposal-relocate-${p.proposal_id}`}>
              <span className="min-w-0 flex-1">
                {missingAnchor
                  ? tr('该历史写作提案缺少插入锚点，请将光标放到目标位置后手动插入：', 'Legacy writing proposal lacks an insertion anchor; place your cursor and insert:')
                  : tr('原插入位置已变化且无法唯一确认，请将光标移至目标位置后重新定位插入：', 'Original insertion point changed; move cursor to target and insert:')}
              </span>
              {onInsertAtCursor && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={hasProtection && !acked}
                  onClick={() => onInsertAtCursor(editing ? editedText : undefined)}
                  data-testid={`proposal-insert-cursor-${p.proposal_id}`}
                >
                  {tr('在当前光标处插入', 'Insert at Cursor')}
                </Button>
              )}
            </div>
          )}
          {hasUnknownCites && (
            <div
              className="mt-1.5 rounded-md border border-danger-dot/40 bg-danger-bg px-2 py-1.5 text-2xs text-danger-fg"
              role="alert"
              data-testid={`proposal-unknown-cites-${p.proposal_id}`}
            >
              <span className="font-semibold">
                {tr('疑似未入库/幻觉引文：', 'Suspected unverified/hallucinated citations: ')}
              </span>
              <span className="font-mono">{unknownCites.length > 0 ? unknownCites.join(', ') : tr('存在未知 \\cite 键', 'unknown \\cite key')}</span>
              <span className="ml-1 opacity-90">
                {tr('（项目文献库/.bib 中未找到，请先核实或导入再采纳）', '(not found in project .bib/library; verify or import before applying)')}
              </span>
            </div>
          )}
          {hasProtection && (
            <div className="mt-1.5 rounded-md bg-warning-soft px-2 py-1.5 text-warning-foreground" role="alert" data-testid={`proposal-protect-warn-${p.proposal_id}`}>
              <Lock aria-hidden className="mr-1 inline size-3" />
              {tr(
                `检测到${activeFlags.map((f) => protectionLabel(f, locale)).join('、')}——默认不改变实验数字、公式与引用。确认保留当前文本中的改动才能采纳：`,
                `Detected ${activeFlags.map((f) => protectionLabel(f, locale)).join(', ')} — confirm these changes for the current text before applying:`,
              )}
              <label className="ml-1 inline-flex items-center gap-0.5">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={acked}
                  onChange={() => onToggleAck(candidateText)}
                  data-testid={`proposal-ack-${p.proposal_id}`}
                />
                {tr('我已核对', 'Reviewed')}
              </label>
            </div>
          )}
          {editing ? (
            <div className="mt-1.5">
              <textarea
                className="h-24 w-full rounded-md border border-line bg-app p-2 text-xs"
                value={editedText}
                onChange={(e) => onEditedText(e.target.value)}
                data-testid={`proposal-edit-text-${p.proposal_id}`}
              />
              <div className="mt-1 flex gap-1">
                <Button
                  size="xs"
                  disabled={!editedText.trim() || (hasProtection && !acked)}
                  onClick={onApplyEdited}
                  data-testid={`proposal-apply-edited-${p.proposal_id}`}
                >
                  {tr('按编辑后文本采纳', 'Apply Edited')}
                </Button>
                <Button variant="ghost" size="xs" onClick={onCancelEdit}>
                  {tr('取消', 'Cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="xs" onClick={onLocate} data-testid={`proposal-locate-${p.proposal_id}`}>
                  {isInsert ? tr('定位插入点', 'Locate Insertion') : tr('定位原文', 'Locate')}
                </Button>
                {canEdit && (
                  <>
                    <Button size="xs" onClick={onApply} disabled={hasProtection && !acked} data-testid={`proposal-apply-${p.proposal_id}`}>
                      <CheckCircle2 aria-hidden className="size-3" /> {tr('采纳', 'Apply')}
                    </Button>
                    <Button variant="outline" size="xs" onClick={onStartEdit} data-testid={`proposal-edit-${p.proposal_id}`}>
                      {tr('编辑建议后采纳', 'Edit & Apply')}
                    </Button>
                    {onRefine && (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => setRefining((v) => !v)}
                        data-testid={`proposal-refine-${p.proposal_id}`}
                        title={tr('基于当前建议继续微调，生成新版本供对比', 'Refine this suggestion to generate a new revision')}
                      >
                        <Sparkles aria-hidden className="size-3" /> {tr('微调', 'Refine')}
                      </Button>
                    )}
                    <Button variant="ghost" size="xs" className="ml-auto" onClick={onReject} data-testid={`proposal-reject-${p.proposal_id}`}>
                      <XCircle aria-hidden className="size-3" /> {tr('拒绝', 'Reject')}
                    </Button>
                  </>
                )}
                {!canEdit && (
                  <span className="ml-auto inline-flex items-center gap-0.5 text-2xs text-fg-muted">
                    <X aria-hidden className="size-3" />
                    {tr('只读：不能采纳', 'Read-only: cannot apply')}
                  </span>
                )}
              </div>
              {refining && canEdit && onRefine && (
                <div className="space-y-1 rounded-md border border-line bg-sunken p-1.5" data-testid={`proposal-refine-box-${p.proposal_id}`}>
                  <div className="flex flex-wrap items-center gap-1">
                    {REFINE_CHIPS.map((chip) => {
                      const label = tr(chip.zh, chip.en)
                      return (
                        <button
                          key={chip.zh}
                          type="button"
                          disabled={busy}
                          className="rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg"
                          onClick={() => {
                            onRefine(label)
                            setRefining(false)
                          }}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      className="h-6 min-w-0 flex-1 rounded border border-line bg-panel px-1.5 text-2xs outline-none"
                      value={refineText}
                      onChange={(e) => setRefineText(e.target.value)}
                      placeholder={tr('微调指令（如：再精简 20%）', 'Refinement instruction (e.g., 20% shorter)')}
                      data-testid={`proposal-refine-input-${p.proposal_id}`}
                    />
                    <Button
                      size="xs"
                      disabled={busy || !refineText.trim()}
                      onClick={() => {
                        onRefine(refineText)
                        setRefineText('')
                        setRefining(false)
                      }}
                      data-testid={`proposal-refine-go-${p.proposal_id}`}
                    >
                      {tr('生成新版', 'Regenerate')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  )
}
