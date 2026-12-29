import { useEffect, useMemo, useRef, useState } from 'react'
import { BookMarked, BookOpen, Bug, CheckCheck, GraduationCap, Info, RotateCcw, ShieldCheck, Sparkles, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { libraryApi, type LibraryEntry } from '@/lib/api/library'
import type { FixVerification, PaperProposal, ProposalAction } from '@/lib/api/paperProposals'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { AiDisclosurePanel } from './proposal/AiDisclosurePanel'
import { type SelectionSnapshot } from './proposal/anchorUtils'
import { AssistantQuickActions } from './proposal/AssistantQuickActions'
import { InstructionBar } from './proposal/InstructionBar'
import { ProcessedProposalList } from './proposal/ProcessedProposalList'
import { ProposalCard } from './proposal/ProposalCard'
import { useProposalActions, type WordCursorAnchor } from './proposal/useProposalActions'
import type { AnchorLike, ApplyOutcome } from './proposalApply'

export type { SelectionSnapshot }

function tokenizeMatchText(text: string): string[] {
  const low = (text || '').toLowerCase()
  const out: string[] = []
  const ascii = low.match(/[a-z0-9]{3,}/g) ?? []
  for (const w of ascii) out.push(w)
  const cjkRuns = low.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      out.push(run.slice(i, i + 2))
    }
  }
  return out
}

export function matchRelevantEntries(entries: LibraryEntry[], queryText: string, limit = 6): LibraryEntry[] {
  const qTokens = Array.from(new Set(tokenizeMatchText(queryText)))
  if (qTokens.length === 0 || entries.length === 0) return []
  const scored: Array<{ entry: LibraryEntry; score: number }> = []
  for (const entry of entries) {
    const hay = [
      entry.citation_key,
      entry.title,
      (entry.authors ?? []).join(' '),
      entry.venue ?? '',
      entry.abstract ?? '',
      (entry.tags ?? []).join(' '),
    ]
      .join(' ')
      .toLowerCase()
    if (!hay.trim()) continue
    let score = 0
    for (const tok of qTokens) {
      if (hay.includes(tok)) score += tok.length >= 4 ? 2 : 1
    }
    if (score > 0) scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((s) => s.entry)
}

interface Props {
  pid: string
  canEdit: boolean
  activePath: string | null
  dirty: boolean
  saving: boolean
  getSelection: () => SelectionSnapshot | null
  captureCursorAnchor?: () => Promise<WordCursorAnchor | null>
  selectionChars?: number
  applyProposal: (anchor: AnchorLike, suggested: string, opts?: { forceCursor?: boolean }) => ApplyOutcome | Promise<ApplyOutcome>
  revertProposal: (anchor: AnchorLike, appliedText: string) => ApplyOutcome | Promise<ApplyOutcome>
  applyFileProposal?: (anchor: AnchorLike, suggested: string) => Promise<ApplyOutcome>
  revertFileProposal?: (anchor: AnchorLike, appliedText: string) => Promise<ApplyOutcome>
  onOpenFile?: (file: string) => Promise<unknown>
  locateProposal: (anchor: AnchorLike & { file: string }) => void
  onFocusProposal?: (proposal: PaperProposal) => void
  onProposalsChange?: (proposals: PaperProposal[]) => void
  onFixLatestError?: () => void
  hasBuildError?: boolean
  reloadSignal?: number
  headerNote?: string
  mode?: 'latex' | 'word'
  hideSectionOption?: boolean
  verifyFix?: (proposalId: string) => Promise<FixVerification>
  pendingPrompt?: { id: number; action: ProposalAction; instruction: string } | null
  onPendingPromptConsumed?: () => void
}

export function ProposalPanel({
  pid,
  canEdit,
  activePath,
  dirty,
  saving,
  getSelection,
  captureCursorAnchor,
  selectionChars,
  applyProposal,
  revertProposal,
  applyFileProposal,
  revertFileProposal,
  onOpenFile,
  locateProposal,
  onFocusProposal,
  onProposalsChange,
  onFixLatestError,
  hasBuildError = false,
  reloadSignal = 0,
  headerNote,
  mode = 'latex',
  hideSectionOption = false,
  verifyFix,
  pendingPrompt = null,
  onPendingPromptConsumed,
}: Props) {
  const { tr } = useI18n()
  const [scopeAll, setScopeAll] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editedText, setEditedText] = useState('')
  const [bottomMode, setBottomMode] = useState<'custom' | 'writing'>('custom')
  const [writingFocus, setWritingFocus] = useState(0)
  const [disclosureOpen, setDisclosureOpen] = useState(false)
  const [useSection, setUseSection] = useState(false)
  const [useGlossary, setUseGlossary] = useState(false)
  const [citeKeys, setCiteKeys] = useState<string[]>([])
  const [citePickerOpen, setCitePickerOpen] = useState(false)
  const [citeSearch, setCiteSearch] = useState('')
  const [libEntries, setLibEntries] = useState<LibraryEntry[] | null>(null)

  const ensureLibEntries = async (): Promise<LibraryEntry[]> => {
    if (libEntries !== null) return libEntries
    try {
      const r = await libraryApi.get(pid)
      setLibEntries(r.entries)
      return r.entries
    } catch {
      setLibEntries([])
      return []
    }
  }

  const toggleCitePicker = () => {
    const next = !citePickerOpen
    setCitePickerOpen(next)
    if (next && libEntries === null) {
      void ensureLibEntries()
    }
  }

  const toggleCiteKey = (key: string) => {
    setCiteKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : prev.length < 6 ? [...prev, key] : prev,
    )
  }

  const filteredLibEntries = useMemo(() => {
    const list = libEntries ?? []
    const q = citeSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((e) => {
      const hay = `${e.citation_key} ${e.title} ${(e.authors ?? []).join(' ')} ${e.year ?? ''} ${e.venue ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [libEntries, citeSearch])

  const act = useProposalActions({
    pid,
    activePath,
    reloadSignal,
    mode,
    hideSectionOption,
    getSelection,
    captureCursorAnchor,
    applyProposal,
    revertProposal,
    applyFileProposal,
    revertFileProposal,
    onOpenFile,
    verifyFix,
    onProposalsChange,
  })

  const visible = useMemo(() => {
    const all = act.proposals ?? []
    return scopeAll ? all : all.filter((p) => p.anchor.file === activePath)
  }, [act.proposals, scopeAll, activePath])

  const lastPromptIdRef = useRef<number>(0)
  useEffect(() => {
    if (!pendingPrompt || !canEdit || pendingPrompt.id === lastPromptIdRef.current) return
    lastPromptIdRef.current = pendingPrompt.id
    onPendingPromptConsumed?.()
    const hasSel = Boolean(getSelection()?.text.trim())
    const effAction: ProposalAction =
      mode === 'word' && pendingPrompt.action !== 'writing' && !hasSel ? 'writing' : pendingPrompt.action
    void act.generate(effAction, pendingPrompt.instruction, false, { useGlossary, citeKeys })
  }, [pendingPrompt, canEdit, mode, getSelection, act, useGlossary, citeKeys, onPendingPromptConsumed])

  const pending = visible.filter((p) => p.status === 'pending')
  // empty（模型未给正文、只给了说明）与 failed 同属已结束的记录：进历史列表，但按中性样式展示
  const processed = visible.filter((p) => ['applied', 'rejected', 'undone', 'stale', 'failed', 'empty'].includes(p.status))

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="proposal-panel">
      <div className="flex h-panel-header shrink-0 items-center gap-2 border-b border-line bg-panel px-2.5 text-xs">
        <span className="grid size-5 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
          <Sparkles aria-hidden className="size-3" />
        </span>
        <span className="font-semibold text-fg-strong">{tr('论文助手', 'Paper Assistant')}</span>
        {pending.length > 0 && (
          <span className="rounded-full bg-primary-soft px-1.5 py-px text-2xs font-medium text-primary">
            {tr(`${pending.length} 待审阅`, `${pending.length} pending`)}
          </span>
        )}
        <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={() => void act.refresh()} aria-label={tr('刷新提案', 'Refresh proposals')} data-testid="proposal-refresh">
          <RotateCcw aria-hidden className="size-3" />
        </Button>
      </div>
      {headerNote && (
        <div className="shrink-0 border-b border-line px-2.5 py-1.5 text-2xs leading-4 text-fg-muted">{headerNote}</div>
      )}

      <AssistantQuickActions
        showHeroTitle={pending.length === 0 && processed.length === 0}
        canEdit={canEdit}
        busy={act.busy}
        readingBusy={act.readingBusy}
        activeTask={act.activeTask}
        hideSectionOption={hideSectionOption}
        reading={act.reading}
        readingError={act.readingError}
        writingActive={bottomMode === 'writing'}
        selectionChars={selectionChars}
        useSection={useSection}
        onRunReading={() => void act.runReading(useSection)}
        onStopReading={act.cancelReading}
        onStartWriting={() => {
          setBottomMode('writing')
          setWritingFocus((v) => v + 1)
          act.showNotice(tr('已切至「论文写作」模式，请在下方输入框输入写作要求并回车', 'Switched to Write Draft — enter your prompt in the input box below'), 'info')
        }}
        onGenerate={(a) => void act.generate(a, undefined, useSection, { useGlossary, citeKeys })}
        onClearReading={() => {
          act.cancelReading()
          act.setReading(null)
        }}
      />

      {act.error && (
        <div role="alert" className="shrink-0 border-b border-danger-dot/30 bg-danger-bg px-2.5 py-1.5 text-xs text-danger-fg" data-testid="proposal-error">
          {act.error}
        </div>
      )}
      {act.notice && (
        <div
          key={act.noticeTone === 'warn' ? act.noticeNonce : 'info'}
          role="status"
          data-tone={act.noticeTone}
          data-nonce={act.noticeNonce}
          className={cn(
            'flex shrink-0 items-start gap-1.5 border-b px-2.5 py-1.5 text-xs',
            act.noticeTone === 'warn'
              ? 'animate-notice-nudge border-warn-dot/30 bg-warn-bg text-warn-fg'
              : 'border-line bg-info-bg/70 text-info-fg',
          )}
          data-testid="proposal-notice"
        >
          {act.noticeTone === 'warn'
            ? <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            : <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
          <span className="min-w-0 flex-1">{act.notice}</span>
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-2.5 py-1 text-2xs text-fg-muted">
        <label className="flex cursor-pointer items-center gap-1" title={tr('勾选后注入项目术语与符号表约定', 'Include project glossary & notation rules')}>
          <input
            type="checkbox"
            className="accent-primary"
            checked={useGlossary}
            disabled={act.busy || act.readingBusy}
            onChange={(e) => setUseGlossary(e.target.checked)}
            data-testid="proposal-use-glossary"
          />
          {tr('遵循术语表', 'Use Glossary')}
        </label>
        <button
          type="button"
          onClick={toggleCitePicker}
          className={cn(
            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-2xs transition-colors',
            citeKeys.length > 0 ? 'border-primary/40 bg-primary/10 text-primary' : 'border-line bg-app text-fg-muted hover:text-fg',
          )}
          data-testid="proposal-cite-picker-toggle"
        >
          <BookMarked aria-hidden className="size-3" /> {tr(`引用文献 (${citeKeys.length}/6)`, `Cite (${citeKeys.length}/6)`)}
        </button>
        <button
          type="button"
          disabled={act.busy || act.readingBusy}
          onClick={() => {
            void (async () => {
              const entries = await ensureLibEntries()
              const sel = getSelection()
              const selCtx = sel?.doc
                ? sel.doc.slice(Math.max(0, sel.from - 300), Math.min(sel.doc.length, sel.to + 300))
                : ''
              const queryText = [sel?.text ?? '', selCtx, citeSearch].filter(Boolean).join(' ')
              const matched = matchRelevantEntries(entries, queryText, 6)
              if (matched.length > 0) {
                setCiteKeys(matched.map((e) => e.citation_key))
                setCitePickerOpen(true)
                act.showNotice(
                  tr(`已自动匹配 ${matched.length} 篇相关文献并勾选`, `Auto-matched and selected ${matched.length} relevant references`),
                  'info',
                )
              } else {
                setCitePickerOpen(true)
                act.showNotice(
                  tr('未找到与当前选区强匹配的文献，请在文献选择器中输入关键词检索', 'No strong match for current selection; search by keyword below'),
                  'info',
                )
              }
            })()
          }}
          className="inline-flex items-center gap-1 rounded border border-line bg-app px-1.5 py-0.5 text-2xs text-fg-muted transition-colors hover:text-fg disabled:opacity-50"
          title={tr('按当前选区与上下文词频自动勾出最多 6 篇最相关文献', 'Auto-select up to 6 most relevant references for the current selection')}
          data-testid="proposal-cite-automatch"
        >
          <Sparkles aria-hidden className="size-3" /> {tr('自动匹配相关文献', 'Auto-Match')}
        </button>
      </div>
      {citePickerOpen && (
        <div className="shrink-0 border-b border-line bg-sunken p-2 text-2xs" data-testid="proposal-cite-picker">
          {libEntries === null ? (
            <span className="text-fg-muted">{tr('正在加载文献库…', 'Loading library…')}</span>
          ) : libEntries.length === 0 ? (
            <span className="text-fg-muted">{tr('当前项目文献库为空，请先在「文献」面板导入。', 'Library is empty; import entries in the References panel first.')}</span>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input
                  type="search"
                  value={citeSearch}
                  onChange={(e) => setCiteSearch(e.target.value)}
                  placeholder={tr('按标题、作者、年份或 key 搜索全部文献…', 'Search all entries by title, author, year, or key…')}
                  className="h-6 min-w-0 flex-1 rounded border border-line bg-panel px-1.5 text-2xs text-fg outline-none focus:border-primary"
                  data-testid="proposal-cite-search"
                />
                <span className="shrink-0 text-2xs text-fg-muted tabular">
                  {filteredLibEntries.length}/{libEntries.length}
                </span>
                {citeKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCiteKeys([])}
                    className="shrink-0 text-2xs text-fg-muted underline hover:text-fg"
                  >
                    {tr('清空', 'Clear')}
                  </button>
                )}
              </div>
              {filteredLibEntries.length === 0 ? (
                <div className="py-1 text-fg-muted">{tr('没有匹配的文献条目', 'No matching references')}</div>
              ) : (
                <ul className="max-h-36 space-y-1 overflow-auto">
                  {filteredLibEntries.map((e) => (
                    <li key={e.reference_id}>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={citeKeys.includes(e.citation_key)}
                          onChange={() => toggleCiteKey(e.citation_key)}
                        />
                        <code className="shrink-0 font-mono text-primary">{e.citation_key}</code>
                        {e.year && <span className="shrink-0 text-fg-muted">({e.year})</span>}
                        <span className="truncate text-fg-muted">{e.title}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {act.busy && act.streamingPreview !== null && (
        <div className="shrink-0 border-b border-line bg-sunken px-2.5 py-2 text-xs" data-testid="proposal-streaming">
          <div className="mb-1 flex items-center justify-between gap-2 text-2xs text-fg-muted">
            <span className="font-medium text-primary">{tr('AI 正在生成建议…', 'Generating suggestion…')}</span>
            <button
              type="button"
              className="rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-hover hover:text-fg"
              onClick={act.cancelGenerate}
              data-testid="proposal-stream-stop"
            >
              {tr('停止', 'Stop')}
            </button>
          </div>
          <div className="max-h-28 overflow-auto whitespace-pre-wrap text-xs leading-5 text-fg">
            {act.streamingPreview || tr('正在组织学术表述…', 'Drafting academic phrasing…')}
          </div>
        </div>
      )}


      <div className="flex shrink-0 items-center border-b border-line px-2.5 py-1.5">
        <div className="inline-flex rounded-md bg-sunken p-0.5" role="group" aria-label={tr('提案范围', 'Proposal scope')}>
          <button
            type="button"
            className={cn('rounded-sm px-2 py-0.5 text-2xs transition-colors', !scopeAll ? 'bg-panel font-medium text-fg-strong shadow-sm' : 'text-fg-muted hover:text-fg')}
            onClick={() => setScopeAll(false)}
          >
            {tr('当前文件', 'Current File')}
          </button>
          <button
            type="button"
            className={cn('rounded-sm px-2 py-0.5 text-2xs transition-colors', scopeAll ? 'bg-panel font-medium text-fg-strong shadow-sm' : 'text-fg-muted hover:text-fg')}
            onClick={() => setScopeAll(true)}
          >
            {tr('全部文件', 'All Files')}
          </button>
        </div>
        {saving && <span className="ml-auto text-2xs text-fg-muted">{tr('保存中…', 'Saving…')}</span>}
        {!saving && dirty && <span className="ml-auto text-2xs text-warning">{tr('待保存', 'Unsaved')}</span>}
        <button
          type="button"
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-2xs transition-colors',
            !saving && !dirty ? 'ml-auto' : 'ml-2',
            disclosureOpen ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-line bg-panel text-fg-muted hover:text-fg-strong',
          )}
          onClick={() => setDisclosureOpen((v) => !v)}
          data-testid="ai-disclosure-btn"
          title={tr('基于提案审计台账生成可投稿的 AI 使用披露声明', 'Generate a submission-ready AI usage disclosure from the proposal log')}
        >
          <ShieldCheck aria-hidden className="size-3" /> {tr('AI 披露声明', 'AI Disclosure')}
        </button>
      </div>

      <AiDisclosurePanel
        pid={pid}
        open={disclosureOpen}
        proposals={act.proposals}
        onClose={() => setDisclosureOpen(false)}
        onError={act.setError}
      />

      <div className="min-h-0 flex-1 overflow-auto p-2" data-testid="proposal-list">
        {act.proposals === null && <div className="p-2 text-xs text-fg-muted">{tr('加载中…', 'Loading…')}</div>}
        {act.proposals !== null && pending.length === 0 && processed.length === 0 && (
          <div className="space-y-2 p-2" data-testid="proposal-empty-state">
            <div className="text-xs leading-5 text-fg-muted">
              {tr('暂无提案——在编辑器选中一段文字，点上方能力卡或下方输入指令生成。', 'No proposals yet — select text in the editor and choose a quick action above or enter an instruction below.')}
              {dirty && tr('（当前文件有未保存修改，生成锚点以编辑器当前内容为准）', ' (Current file has unsaved changes; anchors use current editor content)')}
            </div>
            <div className="grid gap-1.5" data-testid="proposal-empty-scenarios">
              {!hideSectionOption && canEdit && (
                <button
                  type="button"
                  disabled={act.busy || act.readingBusy}
                  onClick={() => {
                    setUseSection(true)
                    void act.generate('academic', undefined, true, { useGlossary, citeKeys })
                  }}
                  className="flex items-start gap-2 rounded-lg border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-hover disabled:opacity-50"
                  data-testid="empty-scenario-academic"
                >
                  <GraduationCap aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-fg-strong">{tr('检查当前节学术语域', 'Check section academic register')}</span>
                    <span className="block text-2xs text-fg-muted">{tr('自动对光标所在章节生成学术化润色提案', 'Propose academic tone edits for the active section')}</span>
                  </span>
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  disabled={act.busy || act.readingBusy}
                  onClick={() => {
                    void (async () => {
                      let keys = citeKeys
                      if (keys.length === 0) {
                        const r = await libraryApi.get(pid).catch(() => ({ entries: [] as LibraryEntry[] }))
                        keys = r.entries.slice(0, 6).map((e) => e.citation_key)
                        if (keys.length > 0) setCiteKeys(keys)
                      }
                      const prompt = keys.length > 0
                        ? tr(
                            '请基于所选项目文献起草一段紧凑的 Related Work 对比综述，并正确插入 \\cite{}。',
                            'Draft a concise Related Work synthesis citing the selected project references with \\cite{}.',
                          )
                        : tr(
                            '请起草一段规范的 Related Work 研究现状对比框架（使用 [cite] 占位提示待补文献）。',
                            'Draft a structured Related Work comparison paragraph (use [cite] placeholders where references are needed).',
                          )
                      setBottomMode('writing')
                      void act.generate('writing', prompt, false, { useGlossary, citeKeys: keys })
                    })()
                  }}
                  className="flex items-start gap-2 rounded-lg border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-hover disabled:opacity-50"
                  data-testid="empty-scenario-related-work"
                >
                  <BookOpen aria-hidden className="mt-0.5 size-3.5 shrink-0 text-violet-fg" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-fg-strong">{tr('基于项目文献起草 Related Work', 'Draft Related Work from references')}</span>
                    <span className="block text-2xs text-fg-muted">{tr('自动挂载最多 6 篇文献键，生成可采纳写作提案', 'Attach up to 6 library keys to draft a reviewable paragraph')}</span>
                  </span>
                </button>
              )}
              {mode === 'latex' && canEdit && (
                <button
                  type="button"
                  disabled={act.busy || act.readingBusy || (!onFixLatestError && !hasBuildError)}
                  onClick={() => {
                    if (onFixLatestError) onFixLatestError()
                    else act.showNotice(tr('当前未检测到编译报错', 'No build errors detected'), 'info')
                  }}
                  className="flex items-start gap-2 rounded-lg border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-hover disabled:opacity-50"
                  data-testid="empty-scenario-fix-error"
                >
                  <Bug aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-fg-strong">{tr('解释并修复最近编译报错', 'Explain & fix latest build error')}</span>
                    <span className="block text-2xs text-fg-muted">
                      {hasBuildError
                        ? tr('定位最新诊断行并生成可验证的修复提案', 'Locate latest diagnostic and generate a verifiable fix')
                        : tr('编译出现报错后可在此一键诊断修复', 'One-click fix once a build reports an error')}
                    </span>
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={act.busy || act.readingBusy}
                onClick={() => void act.runReading(!hideSectionOption)}
                className="flex items-start gap-2 rounded-lg border border-line bg-panel px-2.5 py-2 text-left transition-colors hover:border-border-strong hover:bg-hover disabled:opacity-50"
                data-testid="empty-scenario-read"
              >
                <Sparkles aria-hidden className="mt-0.5 size-3.5 shrink-0 text-info-fg" />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-fg-strong">{tr('诊断当前节逻辑与清晰度', 'Review section logic & clarity')}</span>
                  <span className="block text-2xs text-fg-muted">{tr('只读精读分析，不直接改写正文', 'Read-only deep analysis without altering your draft')}</span>
                </span>
              </button>
            </div>
          </div>
        )}
        {pending.length > 1 && (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 text-xs">
            <input
              type="checkbox"
              className="accent-primary"
              checked={act.batchSel.size === pending.length && act.batchSel.size > 0}
              onChange={(e) => act.setBatchSel(e.target.checked ? new Set(pending.map((p) => p.proposal_id)) : new Set())}
              aria-label={tr('全选待审阅', 'Select all pending')}
            />
            <span>
              {tr(`全选（${act.batchSel.size}/${pending.length}）`, `Select all (${act.batchSel.size}/${pending.length})`)}
            </span>
            <Button
              size="xs"
              className="ml-auto"
              disabled={act.busy || act.readingBusy || !canEdit || act.batchSel.size === 0}
              onClick={() => void act.doBatch(pending)}
              data-testid="proposal-batch"
            >
              <CheckCheck aria-hidden className="size-3" /> {tr('批量采纳（自动跳过冲突）', 'Apply Selected (Skip Conflicts)')}
            </Button>
          </div>
        )}
        <ul className="space-y-1.5">
          {pending.map((p) => (
            <ProposalCard
              key={p.proposal_id}
              p={p}
              activePath={activePath}
              expanded={act.expanded === p.proposal_id}
              onToggle={() => {
                const next = act.expanded === p.proposal_id ? null : p.proposal_id
                act.setExpanded(next)
                if (next && onFocusProposal) onFocusProposal(p)
              }}
              canEdit={canEdit}
              busy={act.busy || act.readingBusy}
              ackedText={act.protectedAck.get(p.proposal_id)}
              onToggleAck={(candidateText) => act.toggleProtectedAck(p.proposal_id, candidateText)}
              needsRelocate={act.relocatePromptIds.has(p.proposal_id)}
              batchChecked={act.batchSel.has(p.proposal_id)}
              onBatchCheck={() =>
                act.setBatchSel((prev) => {
                  const next = new Set(prev)
                  if (next.has(p.proposal_id)) next.delete(p.proposal_id)
                  else next.add(p.proposal_id)
                  return next
                })
              }
              showBatch={pending.length > 1}
              onLocate={() => {
                if (onFocusProposal) {
                  onFocusProposal(p)
                  return
                }
                locateProposal({
                  file: p.anchor.file,
                  base_sha: p.anchor.base_sha,
                  offset: p.anchor.offset,
                  original_text: p.anchor.original_text,
                  context_before: p.anchor.context_before,
                  context_after: p.anchor.context_after,
                  insert: p.anchor.insert ?? (p.action === 'writing' && p.anchor.original_text === ''),
                  paragraph_index: p.anchor.paragraph_index,
                  paragraph_text: p.anchor.paragraph_text,
                  inline_offset: p.anchor.inline_offset,
                  inline_before: p.anchor.inline_before,
                  inline_after: p.anchor.inline_after,
                  project_id: p.project_id ?? pid,
                })
              }}
              onOpenTargetFile={onOpenFile ? () => void onOpenFile(p.anchor.file) : undefined}
              onApply={() => void act.doApply(p)}
              onInsertAtCursor={(candidateText) => {
                void act.doApply(p, candidateText, { forceCursor: true }).then((ok) => {
                  if (ok && editingId === p.proposal_id) setEditingId(null)
                })
              }}
              onReject={() => void act.doReject(p)}
              onRefine={(inst) => void act.refine(p, inst, { useGlossary, citeKeys })}
              editing={editingId === p.proposal_id}
              onStartEdit={() => {
                setEditingId(p.proposal_id)
                setEditedText(p.suggested_text)
              }}
              editedText={editedText}
              onEditedText={setEditedText}
              onCancelEdit={() => setEditingId(null)}
              onApplyEdited={() => {
                void act.doApply(p, editedText).then((ok) => {
                  if (ok) setEditingId(null)
                })
              }}
            />
          ))}
        </ul>
        <ProcessedProposalList
          processed={processed}
          canEdit={canEdit}
          mode={mode}
          verifyingId={act.verifyingId}
          hasVerifyFix={Boolean(verifyFix)}
          onUndo={(p) => void act.doUndo(p)}
          onVerify={(id) => void act.runVerify(id)}
        />
      </div>

      <InstructionBar
        busy={act.busy || act.readingBusy}
        canEdit={canEdit}
        mode={bottomMode}
        onMode={setBottomMode}
        focusSignal={writingFocus}
        section={
          !hideSectionOption ? (
            <label
              className="flex cursor-pointer items-center gap-1 text-2xs text-fg-muted"
              title={tr('开启后，所有改写/互译动作将自动作用于光标所在章节（≤8000 字）', 'When enabled, rewrite/translate actions apply to the section at the cursor (≤8,000 chars)')}
            >
              <input
                type="checkbox"
                className="accent-primary"
                checked={useSection}
                disabled={act.busy || act.readingBusy}
                onChange={(e) => setUseSection(e.target.checked)}
                data-testid="proposal-gen-section"
              />
              {tr('作用于当前章节', 'Current Section')}
            </label>
          ) : null
        }
        onSend={(text, m) => void act.generate(m === 'writing' ? 'writing' : 'custom', text, useSection, { useGlossary, citeKeys })}
      />
    </div>
  )
}
