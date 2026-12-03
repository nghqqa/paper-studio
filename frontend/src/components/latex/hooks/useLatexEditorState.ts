import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { autocompletion, closeBrackets, closeBracketsKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, StreamLanguage, type StreamParser, syntaxHighlighting } from '@codemirror/language'
import { stexMath } from '@codemirror/legacy-modes/mode/stex'
import { search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { drawSelection, EditorView as EV, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { applyToText, applyToView, type AnchorLike, locateAnchor, revertInText, revertInView } from '@/components/paper/proposalApply'
import type { GlossaryEntry } from '@/lib/api/glossary'
import { latexApi, type LatexDiagnostic, type LatexFileInfo } from '@/lib/api/latex'
import { tr } from '@/lib/i18n'
import { type CiteCandidate, makeCiteSource, makeRefSource } from '../citeCompletions'
import {
  computeWholeDocStats,
  diagnosticsField,
  diagnosticsHoverExtension,
  extractMathAtCursor,
  latexFoldService,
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
}) {
  const viewRef = useRef<EditorView | null>(null)
  const editableCompRef = useRef<Compartment | null>(null)
  if (!editableCompRef.current) editableCompRef.current = new Compartment()
  const editableComp = editableCompRef.current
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

  const isReady = Boolean(active && !fileLoading && ctrl.getPath() === active)
  const isEditable = Boolean(canEdit && isReady)
  const isEditableRef = useRef(isEditable)
  isEditableRef.current = isEditable

  const [cursorLine, setCursorLine] = useState<number | null>(null)
  const [mathPreview, setMathPreview] = useState<MathPreview | null>(null)
  const [docRev, setDocRev] = useState<{ key: string; rev: number }>({ key: '', rev: 0 })
  const [selState, setSelState] = useState<{ key: string; chars: number }>({ key: '', chars: 0 })

  const stateKey = `${active ?? ''}:${reloadTick}:${canEdit ? '1' : '0'}`

  const st = useMemo(
    () =>
      EditorState.create({
        doc: ctrl.getContent(),
        extensions: [
          lineNumbers(),
          foldGutter(),
          latexFoldService,
          history(),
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
            ...historyKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          search({ top: true }),
          diagnosticsField,
          diagnosticsHoverExtension(canEdit, onProposeFixRef),
          latexHoverTooltipExtension({ pid, activeRef, citeDataRef, contentIndex, filesRef, glossaryRef }),
          ...(canEdit
            ? [
                autocompletion({
                  override: [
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
          editableComp.of(isEditableRef.current ? [] : [EditorState.readOnly.of(true), EV.editable.of(false)]),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto' },
          }),
          EV.updateListener.of((u) => {
            if (u.docChanged) {
              if (!isEditableRef.current || !ctrl.getPath()) return
              ctrl.edit(u.state.doc.toString())
              setDocRev((cur) => ({ key: stateKey, rev: cur.key === stateKey ? cur.rev + 1 : 1 }))
            }
            if (u.selectionSet || u.docChanged) {
              const sel = u.state.selection.main
              setCursorLine(u.state.doc.lineAt(sel.head).number)
              setMathPreview(extractMathAtCursor(u.state.doc.toString(), sel.from, sel.to))
              const chars = sel.from === sel.to ? 0 : u.state.doc.sliceString(sel.from, sel.to).trim().length
              setSelState((cur) => (cur.key === stateKey && cur.chars === chars ? cur : { key: stateKey, chars }))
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
      effects: editableComp.reconfigure(isEditable ? [] : [EditorState.readOnly.of(true), EV.editable.of(false)]),
    })
  }, [editableComp, isEditable, st])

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
      if (path !== active) {
        void openFile(path).then(() => {
          window.setTimeout(() => jumpTo(path, line), 200)
        })
      } else {
        jumpTo(path, line)
      }
    },
    [active, openFile, jumpTo],
  )

  const insertAtCursor = useCallback(
    (text: string) => {
      const view = viewRef.current
      if (!view || !isEditable) return
      const sel = view.state.selection.main
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        scrollIntoView: true,
      })
      view.focus()
    },
    [isEditable],
  )

  const insertCitations = useCallback(
    (entries: { citation_key: string }[], command: string) => {
      const keys = entries.map((e) => e.citation_key)
      const view = viewRef.current
      if (!view || !isEditable) return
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
    [isEditable],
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

  const locateProposal = useCallback(
    (anchor: AnchorLike & { file: string }) => {
      const go = () => {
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
      }
      if (anchor.file !== ctrl.getPath()) void openFile(anchor.file).then(go)
      else go()
    },
    [ctrl, openFile],
  )

  const activeRev = docRev.key === stateKey ? docRev.rev : 0

  const docStats = useMemo(() => {
    if (!active) return null
    const doc = activeRev > 0 ? (viewRef.current?.state.doc ?? st?.doc) : st?.doc
    if (!doc) return null
    const text = doc.toString()
    const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
    const words = (text.match(/[A-Za-z0-9]+/g) ?? []).length
    return { cjk, words, lines: doc.lines }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, active, activeRev])

  const wholeDocStats = useMemo(() => {
    const doc = activeRev > 0 ? (viewRef.current?.state.doc ?? st?.doc) : st?.doc
    if (!doc || !main) return null
    return computeWholeDocStats(main, contentIndex, active, doc.toString())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, active, main, activeRev, files, indexStamp])

  const outlineItems = useMemo(() => {
    const doc = activeRev > 0 ? (viewRef.current?.state.doc ?? st?.doc) : st?.doc
    const liveOverrides: Record<string, string> = {}
    if (active && doc) liveOverrides[active] = doc.toString()
    if (main && contentIndex.ready) {
      const full = contentIndex.collectOutline(main, liveOverrides)
      if (full.length > 0) return full
    }
    if (!doc || !active || !/\.(tex|ltx)$/i.test(active)) return []
    const levels: Record<string, number> = {
      part: 0,
      chapter: 0,
      section: 1,
      subsection: 2,
      subsubsection: 3,
      paragraph: 4,
    }
    const out: { file: string; level: number; title: string; line: number }[] = []
    for (let i = 1; i <= doc.lines; i++) {
      const lineText = doc.line(i).text
      if (/^\s*%/.test(lineText)) continue
      const m = lineText.match(/\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]+)\}/)
      if (m) out.push({ file: active, level: levels[m[1]] ?? 1, title: m[2].trim(), line: i })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, active, main, activeRev, files, indexStamp])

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
    docStats,
    wholeDocStats,
    outlineItems,
  }
}
