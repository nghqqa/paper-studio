import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { autocompletion, closeBrackets, closeBracketsKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, StreamLanguage, type StreamParser, syntaxHighlighting } from '@codemirror/language'
import { stexMath } from '@codemirror/legacy-modes/mode/stex'
import { search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { drawSelection, EditorView as EV, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { ySyncAnnotation, type YSyncConfig } from 'y-codemirror.next'
import type * as Y from 'yjs'
import { applyToText, applyToView, type AnchorLike, locateAnchor, revertInText, revertInView } from '@/components/paper/proposalApply'
import type { GlossaryEntry } from '@/lib/api/glossary'
import { latexApi, type LatexDiagnostic, type LatexFileInfo } from '@/lib/api/latex'
import type { CreateHumanProposalInput, PaperProposal, ProposalAction } from '@/lib/api/paperProposals'
import { tr } from '@/lib/i18n'
import { type CiteCandidate, makeCiteSource, makeRefSource } from '../citeCompletions'
import type { LatexCollabSession } from '../latexCollabClient'
import {
  createInlineDiffExtension,
  focusInlineDiffInView,
  type InlineStreamingPreview,
  setInlineDiffEffect,
  setInlineStreamingEffect,
} from '../latexInlineDiff'
import { createSelectionToolbarExtension, makeSlashCommandSource } from '../latexQuickAssist'
import { createTrackChangesExtension, type SuggestionDraft } from '../latexTrackChanges'
import {
  computeWholeDocBreakdown,
  computeWholeDocStats,
  diagnosticsField,
  diagnosticsHoverExtension,
  extractMathAtCursor,
  latexFoldService,
  latexGoToDefinitionExtension,
  latexHighlightStyle,
  latexHoverTooltipExtension,
  makeGlossarySource,
  makeLatexCommandSource,
  type MathPreview,
  setDiagnosticsEffect,
  toggleLatexComment,
  wrapSelectionCommand,
} from '../editorEnhancements'
import type { ProjectContentIndex } from '../editorSearch'
import type { SaveBuildController } from '../saveBuild'

/**
 * 挂载 yCollab 前严格对齐 EditorView.state.doc 与 ytext：
 * - 先卸载旧 collabComp（若已挂载），避免对齐事务经 ySync 反向写回 ytext；
 * - 若 view 正文与 ytext 不一致，先用带 ySyncAnnotation 标记的事务替换整个文档；
 * - 再挂载 collabExtension 并移除 CM6 本地 history()（由 Y.UndoManager 接管撤销栈）。
 */
export function mountCollabAligned(
  view: EditorView,
  ytext: Y.Text,
  collabComp: Compartment,
  historyComp: Compartment,
  collabExtension: Extension,
): string {
  view.dispatch({
    effects: [collabComp.reconfigure([])],
  })
  const yTextStr = ytext.toString()
  const curDoc = view.state.doc.toString()
  if (curDoc !== yTextStr) {
    view.dispatch({
      changes: { from: 0, to: curDoc.length, insert: yTextStr },
      annotations: [ySyncAnnotation.of(null as unknown as YSyncConfig)],
    })
  }
  view.dispatch({
    effects: [
      collabComp.reconfigure([collabExtension]),
      historyComp.reconfigure([]),
    ],
  })
  return yTextStr
}

export function useLatexEditorState({
  pid,
  ctrl,
  active,
  fileLoading = false,
  reloadTick,
  canEdit,
  main,
  files,
  diagList,
  openFile,
  citeDataRef,
  glossaryRef,
  contentIndex,
  indexStamp = 0,
  onSearchOpen,
  onLocateFlash,
  onProposeFixFromDiag,
  inlineProposals = [],
  inlineStreaming = null,
  inlineFocusedId = null,
  inlineBusy = false,
  onInlineAccept,
  onInlineReject,
  onInlineRefine,
  onInlineFocus,
  onInlineCancelStream,
  onSelectionAiTrigger,
  onSlashCite,
  onSlashTable,
  onSlashFix,
  collabExtension = null,
  collabSession = null,
  collabLive = false,
  onCollabDocAligned,
  onCollabLocalEdit,
  trackChanges = false,
  onHumanSuggestion,
  onOpenSuggestionDraft,
}: {
  pid: string
  ctrl: SaveBuildController
  active: string | null
  fileLoading?: boolean
  reloadTick: number
  canEdit: boolean
  main: string
  files: LatexFileInfo[]
  diagList: LatexDiagnostic[]
  openFile: (rel: string) => Promise<unknown>
  citeDataRef: MutableRefObject<{ cites: CiteCandidate[] }>
  glossaryRef?: MutableRefObject<GlossaryEntry[]>
  contentIndex: ProjectContentIndex
  indexStamp?: number
  onSearchOpen: () => void
  onLocateFlash: (msg: string) => void
  onProposeFixFromDiag?: (diag: LatexDiagnostic) => void
  inlineProposals?: PaperProposal[]
  inlineStreaming?: InlineStreamingPreview | null
  inlineFocusedId?: string | null
  inlineBusy?: boolean
  onInlineAccept?: (proposal: PaperProposal, opts?: { confirmedProtection?: boolean }) => void
  onInlineReject?: (proposal: PaperProposal) => void
  onInlineRefine?: (proposal: PaperProposal, instruction: string) => void
  onInlineFocus?: (proposalId: string) => void
  onInlineCancelStream?: () => void
  onSelectionAiTrigger?: (payload: {
    action: ProposalAction
    instruction?: string
    from: number
    to: number
    doc: string
  }) => void
  onSlashCite?: () => void
  onSlashTable?: () => void
  onSlashFix?: () => void
  collabExtension?: Extension | null
  collabSession?: LatexCollabSession | null
  collabLive?: boolean
  onCollabDocAligned?: (text: string) => void
  onCollabLocalEdit?: () => void
  trackChanges?: boolean
  onHumanSuggestion?: (payload: CreateHumanProposalInput) => void
  onOpenSuggestionDraft?: (draft: SuggestionDraft) => void
}) {
  const viewRef = useRef<EditorView | null>(null)
  const editableCompRef = useRef<Compartment | null>(null)
  if (!editableCompRef.current) editableCompRef.current = new Compartment()
  const editableComp = editableCompRef.current
  const historyCompRef = useRef<Compartment | null>(null)
  if (!historyCompRef.current) historyCompRef.current = new Compartment()
  const historyComp = historyCompRef.current
  const collabCompRef = useRef<Compartment | null>(null)
  if (!collabCompRef.current) collabCompRef.current = new Compartment()
  const collabComp = collabCompRef.current
  const onHumanSuggestionRef = useRef(onHumanSuggestion)
  onHumanSuggestionRef.current = onHumanSuggestion
  const onOpenSuggestionDraftRef = useRef(onOpenSuggestionDraft)
  onOpenSuggestionDraftRef.current = onOpenSuggestionDraft
  const onCollabDocAlignedRef = useRef(onCollabDocAligned)
  onCollabDocAlignedRef.current = onCollabDocAligned
  const onCollabLocalEditRef = useRef(onCollabLocalEdit)
  onCollabLocalEditRef.current = onCollabLocalEdit
  const trackChangesRef = useRef(trackChanges)
  trackChangesRef.current = trackChanges
  const collabLiveRef = useRef(collabLive)
  collabLiveRef.current = collabLive
  const onSearchOpenRef = useRef(onSearchOpen)
  onSearchOpenRef.current = onSearchOpen
  const onLocateFlashRef = useRef(onLocateFlash)
  onLocateFlashRef.current = onLocateFlash
  const onProposeFixRef = useRef(onProposeFixFromDiag)
  onProposeFixRef.current = onProposeFixFromDiag
  const activeRef = useRef(active)
  activeRef.current = active
  const filesRef = useRef(files)
  filesRef.current = files
  const onInlineAcceptRef = useRef(onInlineAccept)
  onInlineAcceptRef.current = onInlineAccept
  const onInlineRejectRef = useRef(onInlineReject)
  onInlineRejectRef.current = onInlineReject
  const onInlineRefineRef = useRef(onInlineRefine)
  onInlineRefineRef.current = onInlineRefine
  const onInlineFocusRef = useRef(onInlineFocus)
  onInlineFocusRef.current = onInlineFocus
  const onInlineCancelStreamRef = useRef(onInlineCancelStream)
  onInlineCancelStreamRef.current = onInlineCancelStream
  const onSelectionAiTriggerRef = useRef(onSelectionAiTrigger)
  onSelectionAiTriggerRef.current = onSelectionAiTrigger
  const onSlashCiteRef = useRef(onSlashCite)
  onSlashCiteRef.current = onSlashCite
  const onSlashTableRef = useRef(onSlashTable)
  onSlashTableRef.current = onSlashTable
  const onSlashFixRef = useRef(onSlashFix)
  onSlashFixRef.current = onSlashFix
  const inlineBusyRef = useRef(inlineBusy)
  inlineBusyRef.current = inlineBusy
  const goToDefJumpRef = useRef<(file: string, line: number) => void>(() => {})

  const inlineDiffExt = useMemo(
    () =>
      createInlineDiffExtension({
        onAccept: (p, opts) => onInlineAcceptRef.current?.(p, opts),
        onReject: (p) => onInlineRejectRef.current?.(p),
        onRefine: (p, inst) => onInlineRefineRef.current?.(p, inst),
        onFocus: (id) => onInlineFocusRef.current?.(id),
        onCancelStream: () => onInlineCancelStreamRef.current?.(),
      }),
    [],
  )

  const isReady = Boolean(active && !fileLoading && ctrl.getPath() === active)
  // 严格权限拆分：canWriteDoc 控制直接写入/采纳/拒绝/微调；isInputEnabled 仅额外放开 reviewer 在建议模式下触发拦截
  const canWriteDoc = Boolean(canEdit && isReady)
  const isInputEnabled = Boolean((canEdit || trackChanges) && isReady)
  const canWriteDocRef = useRef(canWriteDoc)
  canWriteDocRef.current = canWriteDoc
  const isInputEnabledRef = useRef(isInputEnabled)
  isInputEnabledRef.current = isInputEnabled

  const [cursorLine, setCursorLine] = useState<number | null>(null)
  const [mathPreview, setMathPreview] = useState<MathPreview | null>(null)
  const [docRev, setDocRev] = useState<{ key: string; rev: number }>({ key: '', rev: 0 })
  const [selState, setSelState] = useState<{ key: string; chars: number }>({ key: '', chars: 0 })
  const docRevTimerRef = useRef<number | null>(null)
  const mathTimerRef = useRef<number | null>(null)

  const stateKey = `${active ?? ''}:${reloadTick}:${canEdit ? '1' : '0'}`

  useEffect(
    () => () => {
      if (docRevTimerRef.current != null) {
        window.clearTimeout(docRevTimerRef.current)
        docRevTimerRef.current = null
      }
      if (mathTimerRef.current != null) {
        window.clearTimeout(mathTimerRef.current)
        mathTimerRef.current = null
      }
    },
    [stateKey],
  )

  const st = useMemo(
    () =>
      EditorState.create({
        doc: ctrl.getContent(),
        extensions: [
          lineNumbers(),
          foldGutter(),
          latexFoldService,
          historyComp.of([history(), keymap.of(historyKeymap)]),
          collabComp.of([]),
          createTrackChangesExtension({
            isActive: () => trackChangesRef.current,
            getFile: () => activeRef.current,
            onSuggest: (payload) => onHumanSuggestionRef.current?.(payload),
            onOpenDraft: (draft) => onOpenSuggestionDraftRef.current?.(draft),
          }),
          drawSelection(),
          highlightActiveLine(),
          bracketMatching(),
          closeBrackets(),
          EV.lineWrapping,
          StreamLanguage.define(stexMath as unknown as StreamParser<unknown>),
          syntaxHighlighting(latexHighlightStyle),
          keymap.of([
            {
              key: 'Mod-Shift-f',
              run: () => {
                onSearchOpenRef.current()
                return true
              },
            },
            { key: 'Mod-/', run: toggleLatexComment },
            { key: 'Mod-b', run: wrapSelectionCommand('\\textbf{', '}') },
            { key: 'Mod-i', run: wrapSelectionCommand('\\textit{', '}') },
            ...closeBracketsKeymap,
            ...foldKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          search({ top: true }),
          diagnosticsField,
          diagnosticsHoverExtension(canEdit, onProposeFixRef),
          latexHoverTooltipExtension({ pid, activeRef, citeDataRef, contentIndex, filesRef, glossaryRef }),
          latexGoToDefinitionExtension({ activeRef, contentIndex, filesRef, onJumpRef: goToDefJumpRef }),
          inlineDiffExt.extension,
          ...(canEdit
            ? [
                createSelectionToolbarExtension({
                  getCanEdit: () => canWriteDocRef.current,
                  isBusy: () => inlineBusyRef.current,
                  onTrigger: (payload) => {
                    const view = viewRef.current
                    if (!view) return
                    onSelectionAiTriggerRef.current?.({
                      action: payload.action,
                      instruction: payload.instruction,
                      from: payload.from,
                      to: payload.to,
                      doc: view.state.doc.toString(),
                    })
                  },
                }),
                autocompletion({
                  override: [
                    makeSlashCommandSource({
                      onRewriteParagraph: ({ from, to }) => {
                        const view = viewRef.current
                        if (!view) return
                        onSelectionAiTriggerRef.current?.({
                          action: 'polish',
                          from,
                          to,
                          doc: view.state.doc.toString(),
                        })
                      },
                      onWriteDraft: (pos) => {
                        const view = viewRef.current
                        if (!view) return
                        onSelectionAiTriggerRef.current?.({
                          action: 'writing',
                          from: pos,
                          to: pos,
                          doc: view.state.doc.toString(),
                        })
                      },
                      onCite: () => onSlashCiteRef.current?.(),
                      onTable: () => onSlashTableRef.current?.(),
                      onFixLatestError: () => onSlashFixRef.current?.(),
                    }),
                    (ctx: CompletionContext) => makeCiteSource(citeDataRef.current.cites)(ctx),
                    (ctx: CompletionContext) =>
                      makeRefSource(contentIndex.ready ? contentIndex.collectLabels() : [])(ctx),
                    makeLatexCommandSource(),
                    ...(glossaryRef ? [makeGlossarySource(glossaryRef)] : []),
                  ],
                  icons: false,
                }),
              ]
            : []),
          editableComp.of(isInputEnabledRef.current ? [] : [EditorState.readOnly.of(true), EV.editable.of(false)]),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto' },
          }),
          EV.updateListener.of((u) => {
            if (u.docChanged) {
              const isRemoteYjs = u.transactions.some((t) => t.annotation(ySyncAnnotation) !== undefined)
              if (ctrl.getPath() && !isRemoteYjs && !collabLiveRef.current && canWriteDocRef.current && !trackChangesRef.current) {
                ctrl.edit(u.state.doc.toString())
              } else if (ctrl.getPath() && !isRemoteYjs && collabLiveRef.current && canWriteDocRef.current && !trackChangesRef.current) {
                onCollabLocalEditRef.current?.()
              }
              if (docRevTimerRef.current != null) window.clearTimeout(docRevTimerRef.current)
              docRevTimerRef.current = window.setTimeout(() => {
                docRevTimerRef.current = null
                setDocRev((cur) => ({ key: stateKey, rev: cur.key === stateKey ? cur.rev + 1 : 1 }))
              }, 300)
            }
            if (u.selectionSet || u.docChanged) {
              const sel = u.state.selection.main
              const ln = u.state.doc.lineAt(sel.head).number
              setCursorLine((cur) => (cur === ln ? cur : ln))
              const chars = sel.from === sel.to ? 0 : u.state.doc.sliceString(sel.from, sel.to).trim().length
              setSelState((cur) => (cur.key === stateKey && cur.chars === chars ? cur : { key: stateKey, chars }))
              const winFrom = Math.max(0, sel.from - 4096)
              const winTo = Math.min(u.state.doc.length, sel.to + 4096)
              const localSlice = u.state.doc.sliceString(winFrom, winTo)
              const relFrom = sel.from - winFrom
              const relTo = sel.to - winFrom
              if (mathTimerRef.current != null) window.clearTimeout(mathTimerRef.current)
              mathTimerRef.current = window.setTimeout(() => {
                mathTimerRef.current = null
                const next = extractMathAtCursor(localSlice, relFrom, relTo)
                setMathPreview((cur) =>
                  cur === next ||
                  (cur != null && next != null && cur.tex === next.tex && cur.displayMode === next.displayMode)
                    ? cur
                    : next,
                )
              }, 90)
            }
          }),
        ],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, reloadTick, canEdit],
  )

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const normActive = (active ?? '').replace(/^\.\//, '')
    const activeDiags = active
      ? diagList.filter((d) => d.file.replace(/^\.\//, '') === normActive && d.line != null)
      : []
    view.dispatch({ effects: setDiagnosticsEffect.of(activeDiags) })
  }, [diagList, active, st])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: editableComp.reconfigure(isInputEnabled ? [] : [EditorState.readOnly.of(true), EV.editable.of(false)]),
    })
  }, [editableComp, isInputEnabled, st])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (collabExtension && collabSession) {
      const alignedText = mountCollabAligned(view, collabSession.ytext, collabComp, historyComp, collabExtension)
      onCollabDocAlignedRef.current?.(alignedText)
      return
    }
    view.dispatch({
      effects: [
        collabComp.reconfigure([]),
        historyComp.reconfigure([history(), keymap.of(historyKeymap)]),
      ],
    })
  }, [collabComp, historyComp, collabExtension, collabSession, st])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: setInlineDiffEffect.of({
        proposals: inlineProposals,
        activePath: active,
        canEdit: canWriteDoc,
        busy: inlineBusy,
        focusedId: inlineFocusedId,
      }),
    })
  }, [inlineProposals, active, canWriteDoc, inlineBusy, inlineFocusedId, st])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ effects: setInlineStreamingEffect.of(inlineStreaming) })
  }, [inlineStreaming, st])

  useEffect(() => {
    setMathPreview(null)
  }, [stateKey])

  const jumpTo = useCallback(
    (file: string, line: number | null) => {
      const view = viewRef.current
      if (!view || file !== ctrl.getPath() || line == null) return
      const total = view.state.doc.lines
      const ln = Math.min(Math.max(1, line), total)
      const pos = view.state.doc.line(ln).from
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
      view.focus()
    },
    [ctrl],
  )

  const jumpToSearchHit = useCallback(
    (path: string, line: number) => {
      if (path !== active || path !== ctrl.getPath()) {
        pendingCrossFileActionRef.current = { kind: 'jump', file: path, line }
        void openFile(path)
      } else {
        jumpTo(path, line)
      }
    },
    [active, ctrl, openFile, jumpTo],
  )
  goToDefJumpRef.current = jumpToSearchHit

  const replaceActiveDoc = useCallback(
    (nextContent: string) => {
      const view = viewRef.current
      if (!view || !canWriteDoc) return false
      const cur = view.state.doc.toString()
      if (cur === nextContent) return false
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: nextContent },
        userEvent: 'input.replace',
      })
      return true
    },
    [canWriteDoc],
  )

  const insertAtCursor = useCallback(
    (text: string) => {
      const view = viewRef.current
      if (!view || !canWriteDoc) return
      const sel = view.state.selection.main
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        scrollIntoView: true,
      })
      view.focus()
    },
    [canWriteDoc],
  )

  const insertCitations = useCallback(
    (entries: { citation_key: string }[], command: string) => {
      const keys = entries.map((e) => e.citation_key)
      const view = viewRef.current
      if (!view || !canWriteDoc) return
      const sel = view.state.selection.main
      const ins = `\\${command}{${keys.join(',')}}`
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: ins },
        selection: { anchor: sel.from + ins.length },
        scrollIntoView: true,
        userEvent: 'input.cite',
      })
      view.focus()
    },
    [canWriteDoc],
  )

  const getSelection = useCallback(() => {
    const view = viewRef.current
    if (!view || !active) return null
    const { from, to } = view.state.selection.main
    const doc = view.state.doc.toString()
    return { text: doc.slice(from, to), doc, from, to }
  }, [active])

  const doApplyProposal = useCallback(
    (anchor: AnchorLike, suggested: string, opts?: { forceCursor?: boolean }) => {
      const view = viewRef.current
      const activeFile = active ?? ''
      // 跨文件提案由上层 applyFileProposal 走纯文本安全路径（不经过当前 CodeMirror 视图）
      if (anchor.file && anchor.file !== activeFile) return { ok: false, reason: 'file_mismatch' as const }
      return applyToView(view, anchor, suggested, active, activeFile, { ...opts, currentPid: pid })
    },
    [active, pid],
  )

  const doRevertProposal = useCallback(
    (anchor: AnchorLike, appliedText: string) => {
      const view = viewRef.current
      const activeFile = active ?? ''
      if (anchor.file && anchor.file !== activeFile) return { ok: false, reason: 'file_mismatch' as const }
      return revertInView(view, anchor, appliedText, active, activeFile, { currentPid: pid })
    },
    [active, pid],
  )

  const doApplyFileProposal = useCallback(
    async (anchor: AnchorLike, suggested: string) => {
      // 跨文件批量采纳：目标文件未在编辑器中打开——读服务器最新版本，纯文本定位后带 base SHA 保存，
      // 绝不经过当前文件的 CodeMirror 视图（两个章节有相同句子时只改目标文件的目标位置）
      if (!anchor.file) return { ok: false, reason: 'file_mismatch' as const }
      const read = await latexApi.read(pid, anchor.file)
      const res = applyToText(read.content, anchor, suggested, anchor.file, anchor.file, { currentPid: pid })
      if (!res.outcome.ok || res.nextDoc === undefined) return res.outcome
      await latexApi.save(pid, anchor.file, res.nextDoc, read.sha)
      return res.outcome
    },
    [pid],
  )

  const doRevertFileProposal = useCallback(
    async (anchor: AnchorLike, appliedText: string) => {
      if (!anchor.file) return { ok: false, reason: 'file_mismatch' as const }
      const read = await latexApi.read(pid, anchor.file)
      const res = revertInText(read.content, anchor, appliedText, anchor.file, anchor.file, { currentPid: pid })
      if (!res.outcome.ok || res.nextDoc === undefined) return res.outcome
      await latexApi.save(pid, anchor.file, res.nextDoc, read.sha)
      return res.outcome
    },
    [pid],
  )

  const pendingCrossFileActionRef = useRef<
    | { kind: 'locate'; anchor: AnchorLike & { file: string } }
    | { kind: 'focus'; proposal: PaperProposal }
    | { kind: 'jump'; file: string; line: number }
    | null
  >(null)

  const runLocateInView = useCallback((anchor: AnchorLike & { file: string }) => {
    const view = viewRef.current
    if (!view) return
    const doc = view.state.doc.toString()
    const loc = locateAnchor(doc, anchor)
    if (loc.ok) {
      view.dispatch({ selection: { anchor: loc.start, head: loc.end }, scrollIntoView: true })
      view.focus()
      onLocateFlashRef.current('')
    } else {
      onLocateFlashRef.current(
        loc.reason === 'ambiguous'
          ? tr('定位：原文出现多处且无法消歧', 'Locate: multiple matches found, cannot disambiguate')
          : loc.reason === 'missing_anchor'
            ? tr('定位：该历史提案缺少插入锚点，请手动定位光标', 'Locate: legacy proposal lacks an insertion anchor; place cursor manually')
            : tr('定位：原文已变化（找不到该段）', 'Locate: source text has changed (segment not found)'),
      )
    }
  }, [])

  const runFocusInView = useCallback((proposal: PaperProposal) => {
    const view = viewRef.current
    if (!view) return
    const ok = focusInlineDiffInView(view, proposal)
    if (!ok) {
      onLocateFlashRef.current(
        tr('定位：原文已变化或无法唯一定位，请在右侧面板查看', 'Locate: source text changed or ambiguous; review in side panel'),
      )
    } else {
      onLocateFlashRef.current('')
    }
  }, [])

  const locateProposal = useCallback(
    (anchor: AnchorLike & { file: string }) => {
      if (anchor.file !== active || anchor.file !== ctrl.getPath()) {
        pendingCrossFileActionRef.current = { kind: 'locate', anchor }
        void openFile(anchor.file)
        return
      }
      pendingCrossFileActionRef.current = null
      runLocateInView(anchor)
    },
    [active, ctrl, openFile, runLocateInView],
  )

  const focusProposal = useCallback(
    (proposal: PaperProposal) => {
      if (proposal.anchor.file !== active || proposal.anchor.file !== ctrl.getPath()) {
        pendingCrossFileActionRef.current = { kind: 'focus', proposal }
        void openFile(proposal.anchor.file)
        return
      }
      pendingCrossFileActionRef.current = null
      runFocusInView(proposal)
    },
    [active, ctrl, openFile, runFocusInView],
  )

  // 跨文件定位/聚焦/跳转：等待目标文件对应的新 EditorView 完成挂载与协同对齐后再执行
  useEffect(() => {
    const pending = pendingCrossFileActionRef.current
    if (!pending || !active || !st || !viewRef.current) return
    const targetFile =
      pending.kind === 'locate'
        ? pending.anchor.file
        : pending.kind === 'focus'
          ? pending.proposal.anchor.file
          : pending.file
    if (targetFile !== active || targetFile !== ctrl.getPath()) return
    pendingCrossFileActionRef.current = null
    if (pending.kind === 'locate') {
      runLocateInView(pending.anchor)
    } else if (pending.kind === 'focus') {
      runFocusInView(pending.proposal)
    } else {
      jumpTo(pending.file, pending.line)
    }
  }, [active, st, collabSession, ctrl, runLocateInView, runFocusInView, jumpTo])

  const activeRev = docRev.key === stateKey ? docRev.rev : 0

  const activeDoc = activeRev > 0 ? (viewRef.current?.state.doc ?? st?.doc) : st?.doc
  const activeText = useMemo(
    () => (active && activeDoc ? activeDoc.toString() : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [st, active, activeRev],
  )

  const docStats = useMemo(() => {
    if (!active || !activeDoc) return null
    const cjk = (activeText.match(/[\u4e00-\u9fff]/g) ?? []).length
    const words = (activeText.match(/[A-Za-z0-9]+/g) ?? []).length
    return { cjk, words, lines: activeDoc.lines }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeDoc, activeText])

  const wholeDocStats = useMemo(() => {
    if (!activeDoc || !main) return null
    return computeWholeDocStats(main, contentIndex, active, activeText)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc, active, main, activeText, files, indexStamp])

  const wholeDocBreakdown = useMemo(() => {
    if (!activeDoc) return null
    return computeWholeDocBreakdown(main, contentIndex, active, activeText)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc, active, main, activeText, files, indexStamp])

  const outlineItems = useMemo(() => {
    const liveOverrides: Record<string, string> = {}
    if (active && activeDoc) liveOverrides[active] = activeText
    if (main && contentIndex.ready) {
      const full = contentIndex.collectOutline(main, liveOverrides)
      if (full.length > 0) return full
    }
    if (!activeDoc || !active || !/\.(tex|ltx)$/i.test(active)) return []
    const levels: Record<string, number> = {
      part: 0,
      chapter: 0,
      section: 1,
      subsection: 2,
      subsubsection: 3,
      paragraph: 4,
    }
    const out: { file: string; level: number; title: string; line: number }[] = []
    for (let i = 1; i <= activeDoc.lines; i++) {
      const lineText = activeDoc.line(i).text
      if (/^\s*%/.test(lineText)) continue
      const m = lineText.match(/\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]+)\}/)
      if (m) out.push({ file: active, level: levels[m[1]] ?? 1, title: m[2].trim(), line: i })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc, active, main, activeText, files, indexStamp])

  const selectionChars = selState.key === stateKey ? selState.chars : 0

  return {
    viewRef,
    cursorLine,
    mathPreview,
    st,
    jumpTo,
    jumpToSearchHit,
    insertAtCursor,
    insertCitations,
    getSelection,
    selectionChars,
    doApplyProposal,
    doRevertProposal,
    doApplyFileProposal,
    doRevertFileProposal,
    locateProposal,
    focusProposal,
    docStats,
    wholeDocStats,
    wholeDocBreakdown,
    replaceActiveDoc,
    outlineItems,
  }
}
