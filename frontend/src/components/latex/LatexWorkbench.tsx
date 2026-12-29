import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { SplitPane } from '@/components/shell/SplitPane'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useProjectPresence } from '@/hooks/useProjectPresence'
import { latexApi } from '@/lib/api/latex'
import { clearProjectQuery, readHashProjectQuery } from '@/lib/hash'
import { useI18n } from '@/lib/i18n'
import {
  type CreateHumanProposalInput,
  paperProposalApi,
  type PaperProposal,
  type ProposalAction,
} from '@/lib/api/paperProposals'
import { useStudio } from '@/store'
import { CrossFileSearch } from './CrossFileSearch'
import { LatexConflictDialog } from './LatexConflictDialog'
import type { InlineStreamingPreview } from './latexInlineDiff'
import { LatexQuickOpenDialog } from './LatexQuickOpenDialog'
import type { SuggestionDraft } from './latexTrackChanges'
import { useLatexCollab } from './hooks/useLatexCollab'
import { useLatexEditorState } from './hooks/useLatexEditorState'
import { useLatexFileOps } from './hooks/useLatexFileOps'
import { useLatexProposalsSync } from './hooks/useLatexProposalsSync'
import { useLatexReviewActions } from './hooks/useLatexReviewActions'
import { useLatexSession } from './hooks/useLatexSession'
import { useLatexSyncTex } from './hooks/useLatexSyncTex'
import { useLatexWordExport } from './hooks/useLatexWordExport'
import { LatexEditorPane } from './parts/LatexEditorPane'
import { LatexLeftSidebar, type LatexLeftSideView } from './parts/LatexLeftSidebar'
import { LatexPreviewPane } from './parts/LatexPreviewPane'
import { LatexRightSidebar } from './parts/LatexRightSidebar'
import { LatexStatusBanners } from './parts/LatexStatusBanners'
import { LatexStatusBar } from './parts/LatexStatusBar'
import { type LatexSideTab, LatexTopBar } from './parts/LatexTopBar'
import { SourcePreviewOverlay } from './parts/SourcePreviewOverlay'
import 'katex/dist/katex.min.css'
import './latex-workbench.css'

const ScientificFigures = lazy(() =>
  import('@/components/figures/ScientificFigures').then((m) => ({ default: m.ScientificFigures })),
)

/**
 * 原生 LaTeX 论文工作台编排壳：
 * - 文件树 / 跨文件大纲 / Issues / 检查 / 历史 / Git + CodeMirror 编辑器 + 高阶 PDF 预览器（SyncTeX 正反向）
 * - 状态与副作用拆分在 `./hooks/*`，视图区域拆分在 `./parts/*`。
 */
export function LatexWorkbench({ pid }: { pid: string }) {
  const { tr } = useI18n()
  const project = useStudio((s) => s.project)
  const authStatus = useStudio((s) => s.authStatus)
  const user = useStudio((s) => s.user)
  const userEmail = user?.email ?? null
  const openCollabCenter = useStudio((s) => s.openCollabCenter)
  const role = useStudio((s) => s.project?.role) as
    | 'owner'
    | 'editor'
    | 'agent'
    | 'reviewer'
    | 'viewer'
    | null
    | undefined
  const canEdit = role == null || role === 'owner' || role === 'editor' || role === 'agent'
  const isReviewer = role === 'reviewer'
  const [suggestMode, setSuggestMode] = useState(false)
  const trackChanges = isReviewer || (canEdit && suggestMode)
  const [suggestionDraft, setSuggestionDraft] = useState<SuggestionDraft | null>(null)
  const [suggestionDraftBusy, setSuggestionDraftBusy] = useState(false)
  const [collabEnabled, setCollabEnabled] = useState(true)
  useEffect(() => {
    let cancelled = false
    fetch(`/api/projects/${encodeURIComponent(pid)}/latex/collab/status`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (!cancelled && d && typeof d.enabled === 'boolean') setCollabEnabled(d.enabled)
      })
      .catch(() => {
        if (!cancelled) setCollabEnabled(false)
      })
    return () => {
      cancelled = true
    }
  }, [pid])
  const main = project?.settings?.latex?.main ?? 'main.tex'
  const engine = project?.settings?.latex?.engine ?? 'pdflatex'
  const title = project?.title ?? pid
  const userScope = authStatus === 'authed' && userEmail ? `u:${userEmail}` : 'anon'

  const [sideTab, setSideTab] = useState<LatexSideTab>(null)
  const [highlightCommentId, setHighlightCommentId] = useState<string | null>(null)
  const [sideView, setSideView] = useState<LatexLeftSideView>('files')

  useEffect(() => {
    const consumeCommentQuery = () => {
      const cid = readHashProjectQuery().c
      if (!cid) return
      setSideTab('comments')
      setHighlightCommentId(cid)
      clearProjectQuery()
    }
    consumeCommentQuery()
    window.addEventListener('hashchange', consumeCommentQuery)
    return () => window.removeEventListener('hashchange', consumeCommentQuery)
  }, [pid])
  const [preview, setPreview] = useState<{ path: string; kind: 'image' | 'pdf' } | null>(null)
  const [symbolsOpen, setSymbolsOpen] = useState(false)
  const [searchSignal, setSearchSignal] = useState(0)
  const [quickOpen, setQuickOpen] = useState(false)
  const [conflictMergeOpen, setConflictMergeOpen] = useState(false)
  const [figuresOpen, setFiguresOpen] = useState(false)
  const [tableOpenSignal, setTableOpenSignal] = useState(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (conflictMergeOpen) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        setQuickOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [conflictMergeOpen])

  const wordExportRef = useRefPlaceholder<((rel: string, content: string) => void) | null>(null)
  const session = useLatexSession({
    pid,
    main,
    engine,
    canEdit,
    userScope,
    onFileLoaded: (rel, content) => wordExportRef.current?.(rel, content),
  })
  const collab = useLatexCollab({
    pid,
    active: session.active,
    // draftRestored / draftPaused 期间暂停挂载 yCollab，防止被服务端旧 SYNC_STEP2 覆写恢复的草稿
    enabled: collabEnabled && !session.draftRestored && !session.snap?.draftPaused,
    fileLoading: session.fileLoading,
    canWrite: canEdit,
    userName: user?.display_name || userEmail || tr('本机作者', 'Local Author'),
    userColor: (user as { avatar_color?: string } | null)?.avatar_color ?? null,
    initialContent: session.ctrl.getContent(),
    reloadTick: session.reloadTick,
    onFallback: (reason) => {
      if (reason === 'not_found') {
        useStudio
          .getState()
          .toast(
            tr('当前文件已被删除或重命名，已退出协同模式并刷新文件树', 'File was deleted or renamed; exited collab mode and refreshed file tree'),
            'info',
          )
        void session.reloadFiles()
      } else if (reason === 'room_full') {
        useStudio
          .getState()
          .toast(
            tr('协同编辑房间人数已满，已自动切换为普通保存模式', 'Collab room is full; switched to standard save mode'),
            'info',
          )
      } else if (reason === 'too_large') {
        useStudio
          .getState()
          .toast(
            tr('文件体积超出实时协同上限，已自动切换为普通保存模式', 'File exceeds real-time collab size limit; switched to standard save mode'),
            'info',
          )
      }
    },
  })
  const refreshProposalsRef = useRefPlaceholder<(() => void) | null>(null)
  const handleHumanSuggestion = useCallback(
    async (payload: CreateHumanProposalInput): Promise<boolean> => {
      try {
        const baseSha = session.snap?.savedSha ?? ''
        await paperProposalApi.createHuman(pid, { ...payload, base_sha: baseSha })
        refreshProposalsRef.current?.()
        useStudio.getState().toast(
          tr('已生成人工修订建议，可在行内对比中审阅', 'Human suggestion recorded for inline review'),
          'info',
        )
        return true
      } catch {
        useStudio.getState().toast(
          tr('提交人工建议失败，请稍后重试', 'Failed to submit human suggestion'),
          'error',
        )
        return false
      }
    },
    [pid, session.snap?.savedSha, tr],
  )
  const prevCollabStatusRef = useRef(collab.status)
  useEffect(() => {
    const prev = prevCollabStatusRef.current
    prevCollabStatusRef.current = collab.status
    const activeFile = session.active
    if (!activeFile) return
    // 断连降级回 HTTP 乐观锁时静默刷新最新 SHA，防止后续编辑触发假 409；若离线期间有未同步修改则继续交由 HTTP 落盘
    if ((prev === 'connected' || prev === 'reconnecting') && collab.status === 'fallback') {
      void latexApi
        .read(pid, activeFile)
        .then((read) => {
          if (session.ctrl.getPath() !== activeFile) return
          const curText = editorViewTextRef.current?.() ?? session.ctrl.getContent()
          if (curText === read.content) {
            session.ctrl.syncCleanSnapshot(activeFile, read.content, read.sha)
          } else {
            session.ctrl.syncBaseSha(activeFile, read.sha)
            if (canEdit) session.ctrl.edit(curText)
          }
        })
        .catch(() => {
          /* 静默保留本地状态 */
        })
    }
  }, [canEdit, collab.status, pid, session.active, session.ctrl])
  const editorViewTextRef = useRefPlaceholder<(() => string | null) | null>(null)
  const flushCollabNow = useCallback(async (): Promise<boolean> => {
    const activeFile = session.active
    if (!collab.isLive || !activeFile) return true
    try {
      const res = await latexApi.collabFlush(pid, activeFile)
      const curText = editorViewTextRef.current?.() ?? collab.session?.ytext.toString() ?? session.ctrl.getContent()
      if (res.sha) session.ctrl.syncCleanSnapshot(activeFile, curText, res.sha)
      if (activeFile.toLowerCase().endsWith('.bib')) {
        session.onLibraryChanged()
      }
      return true
    } catch {
      return false
    }
  }, [collab.isLive, collab.session, pid, session])
  const collabAutoBuildTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (collabAutoBuildTimerRef.current != null) {
        window.clearTimeout(collabAutoBuildTimerRef.current)
        collabAutoBuildTimerRef.current = null
      }
    },
    [session.active],
  )
  const handleCollabLocalEdit = useCallback(() => {
    if (!session.autoBuild || !canEdit || !collab.isLive) return
    if (collabAutoBuildTimerRef.current != null) window.clearTimeout(collabAutoBuildTimerRef.current)
    collabAutoBuildTimerRef.current = window.setTimeout(() => {
      collabAutoBuildTimerRef.current = null
      void flushCollabNow().then((ok) => {
        if (ok) session.ctrl.buildNow()
      })
    }, 1500)
  }, [canEdit, collab.isLive, flushCollabNow, session.autoBuild, session.ctrl])
  const switchFileWithFlush = useCallback(
    (rel: string) => {
      if (collab.isLive && canEdit && rel !== session.active) {
        void flushCollabNow().then(() => session.switchFile(rel))
        return
      }
      session.switchFile(rel)
    },
    [canEdit, collab.isLive, flushCollabNow, session],
  )
  const handleCollabDocAligned = useCallback(
    (alignedText: string) => {
      const activeFile = session.active
      if (!activeFile) return
      const sha = session.snap?.savedSha ?? ''
      if (sha) {
        session.ctrl.syncCleanSnapshot(activeFile, alignedText, sha)
      }
      void latexApi
        .read(pid, activeFile)
        .then((read) => {
          if (session.ctrl.getPath() !== activeFile) return
          const curText = editorViewTextRef.current?.() ?? alignedText
          if (curText === read.content) {
            session.ctrl.syncCleanSnapshot(activeFile, read.content, read.sha)
          } else {
            session.ctrl.syncBaseSha(activeFile, read.sha)
          }
        })
        .catch(() => {
          /* ignore */
        })
    },
    [pid, session.active, session.ctrl, session.snap?.savedSha],
  )
  const submitSuggestionDraft = useCallback(
    async (suggestedText: string, rationale: string) => {
      if (!suggestionDraft) return
      setSuggestionDraftBusy(true)
      const ok = await handleHumanSuggestion({
        mode: 'latex',
        file: suggestionDraft.file,
        base_sha: session.snap?.savedSha ?? '',
        original_text: suggestionDraft.originalText,
        suggested_text: suggestedText,
        offset: suggestionDraft.from,
        context_before: suggestionDraft.contextBefore,
        context_after: suggestionDraft.contextAfter,
        insert: suggestionDraft.originalText.length === 0 && suggestedText.length > 0,
        ...(rationale ? { rationale } : {}),
      })
      setSuggestionDraftBusy(false)
      if (ok) setSuggestionDraft(null)
    },
    [handleHumanSuggestion, session.snap?.savedSha, suggestionDraft],
  )
  useEffect(() => {
    setSuggestionDraft(null)
  }, [session.active, trackChanges])
  const word = useLatexWordExport({ pid, ctrl: session.ctrl })
  wordExportRef.current = word.autoDetectThesis

  const syncTexRef = useRefPlaceholder<((msg: string) => void) | null>(null)
  const proposeFixRef = useRefPlaceholder<((diag: { file: string; line: number | null; message: string }) => void) | null>(null)
  const inlineOpsRef = useRefPlaceholder<{
    accept: (p: PaperProposal, opts?: { confirmedProtection?: boolean }) => void
    reject: (p: PaperProposal) => void
    refine: (p: PaperProposal, inst: string) => void
    focus: (id: string) => void
    cancelStream: () => void
    triggerAi: (payload: {
      action: ProposalAction
      instruction?: string
      from: number
      to: number
      doc: string
    }) => void
    fixLatest: () => void
  } | null>(null)
  const [inlineSnapshot, setInlineSnapshot] = useState<{
    proposals: PaperProposal[]
    streaming: InlineStreamingPreview | null
    focusedId: string | null
    busy: boolean
  }>({ proposals: [], streaming: null, focusedId: null, busy: false })
  const diagList = session.outcome?.diagnostics ?? []
  const editor = useLatexEditorState({
    pid,
    ctrl: session.ctrl,
    active: session.active,
    fileLoading: session.fileLoading,
    reloadTick: session.reloadTick,
    canEdit,
    main,
    files: session.files,
    diagList,
    openFile: session.openFile,
    citeDataRef: session.citeDataRef,
    glossaryRef: session.glossaryRef,
    contentIndex: session.contentIndex,
    indexStamp: session.indexStamp,
    onSearchOpen: () => setSearchSignal((t) => t + 1),
    onLocateFlash: (msg) => syncTexRef.current?.(msg),
    onProposeFixFromDiag: (d) => proposeFixRef.current?.(d),
    inlineProposals: inlineSnapshot.proposals,
    inlineStreaming: inlineSnapshot.streaming,
    inlineFocusedId: inlineSnapshot.focusedId,
    inlineBusy: inlineSnapshot.busy,
    onInlineAccept: (p, opts) => inlineOpsRef.current?.accept(p, opts),
    onInlineReject: (p) => inlineOpsRef.current?.reject(p),
    onInlineRefine: (p, inst) => inlineOpsRef.current?.refine(p, inst),
    onInlineFocus: (id) => inlineOpsRef.current?.focus(id),
    onInlineCancelStream: () => inlineOpsRef.current?.cancelStream(),
    onSelectionAiTrigger: (payload) => inlineOpsRef.current?.triggerAi(payload),
    onSlashCite: () => setSideTab('library'),
    onSlashTable: () => setTableOpenSignal((n) => n + 1),
    onSlashFix: () => inlineOpsRef.current?.fixLatest(),
    collabExtension: collab.extension,
    collabSession: collab.session,
    collabLive: collab.isLive,
    onCollabDocAligned: handleCollabDocAligned,
    onCollabLocalEdit: handleCollabLocalEdit,
    trackChanges,
    onHumanSuggestion: (payload) => void handleHumanSuggestion(payload),
    onOpenSuggestionDraft: (draft) => setSuggestionDraft(draft),
  })
  editorViewTextRef.current = () => editor.viewRef.current?.state.doc.toString() ?? null

  useEffect(() => {
    const onSaveKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && collab.isLive && session.active && canEdit) {
        e.preventDefault()
        e.stopPropagation()
        void flushCollabNow()
      }
    }
    window.addEventListener('keydown', onSaveKey, true)
    return () => window.removeEventListener('keydown', onSaveKey, true)
  }, [canEdit, collab.isLive, flushCollabNow, session.active])

  const dirty = session.snap?.dirty ?? false
  const savedSha = session.snap?.savedSha ?? null
  const saving = session.snap?.saving ?? false
  const building = session.snap?.building ?? false
  const canceling = session.snap?.canceling ?? false
  const conflict = session.snap?.conflict ?? false
  const permLost = session.snap?.permLost ?? false
  const notice = session.snap?.notice ?? null
  const error = session.snap?.error ?? null

  useEffect(() => {
    if (!conflict || !session.active) setConflictMergeOpen(false)
  }, [conflict, session.active])

  const syncTex = useLatexSyncTex({
    pid,
    previewBuildId: session.previewBuildId,
    building,
    active: session.active,
    cursorLine: editor.cursorLine,
    openFile: session.openFile,
    jumpTo: editor.jumpTo,
  })
  syncTexRef.current = syncTex.flashLocate

  const fileOps = useLatexFileOps({
    pid,
    active: session.active,
    files: session.files,
    ctrl: session.ctrl,
    draftStore: session.draftStore,
    userScope,
    openFile: session.openFile,
    clearActive: session.clearActive,
    switchFile: switchFileWithFlush,
    reloadFiles: session.reloadFiles,
    refreshIndex: session.refreshIndex,
    onUploadedZip: () => setSideView('files'),
    onBeforeRename: async (rel) => {
      if (collab.isLive && canEdit && rel === session.active) return flushCollabNow()
      return true
    },
  })

  const handleLeaveDashboard = async () => {
    if (collab.isLive && canEdit) {
      await flushCollabNow()
    }
    if (!session.ctrl.isDirty() || !canEdit) {
      window.location.assign('#/')
      return
    }
    const ok = await session.saveBeforeAction()
    if (ok) {
      window.location.assign('#/')
      return
    }
    const discard = window.confirm(
      tr(
        '当前文件有未保存修改且保存失败（或存在冲突）。\n确定放弃未保存修改并返回项目列表？',
        'Unsaved changes could not be saved (or have a conflict).\nDiscard unsaved changes and return to all papers?',
      ),
    )
    if (discard) window.location.assign('#/')
  }

  const review = useLatexReviewActions({
    pid,
    ctrl: session.ctrl,
    active: session.active,
    canEdit,
    getLiveContent: () => editorViewTextRef.current?.() ?? null,
    openFile: session.openFile,
    refreshBuilds: session.refreshBuilds,
    setPreviewBuildId: session.setPreviewBuildId,
    setPreviewIsOld: session.setPreviewIsOld,
    setOutcome: session.setOutcome,
    setLoadErr: session.setLoadErr,
    onShowProposals: () => setSideTab('proposals'),
  })
  const proposalsSync = useLatexProposalsSync({
    pid,
    activePath: session.active,
    canEdit,
    externalTick: review.proposalTick + session.reloadTick,
    applyProposal: editor.doApplyProposal,
    verifyFix: canEdit ? review.verifyProposalFix : undefined,
    onOpenFile: session.openFile,
  })
  refreshProposalsRef.current = () => {
    void proposalsSync.refreshProposals(true)
  }
  useEffect(() => {
    setInlineSnapshot({
      proposals: proposalsSync.proposals,
      streaming: proposalsSync.streaming,
      focusedId: proposalsSync.focusedId,
      busy: proposalsSync.busy,
    })
  }, [proposalsSync.proposals, proposalsSync.streaming, proposalsSync.focusedId, proposalsSync.busy])
  const fixLatestDiag = () => {
    const firstErr = diagList.find((d) => (d.severity ?? 'error') === 'error') ?? diagList[0]
    if (firstErr) {
      void review.proposeFixFromDiag(firstErr)
      return
    }
    useStudio.getState().toast(
      tr('当前没有检测到编译报错，无需修复', 'No build errors detected right now'),
      'info',
    )
  }
  inlineOpsRef.current = {
    accept: (p, opts) => void proposalsSync.acceptInlineProposal(p, opts),
    reject: (p) => void proposalsSync.rejectInlineProposal(p),
    refine: (p, inst) => void proposalsSync.refineInlineProposal(p, inst),
    focus: (id) => proposalsSync.setFocusedId(id),
    cancelStream: proposalsSync.cancelStream,
    triggerAi: (payload) => void proposalsSync.generateFromEditor(payload),
    fixLatest: fixLatestDiag,
  }
  proposeFixRef.current = canEdit ? (d) => { void review.proposeFixFromDiag(d) } : null
  const presence = useProjectPresence({
    pid,
    file: session.active,
    line: editor.cursorLine,
    mode: 'latex',
    enabled: !permLost,
  })

  const pdfUrl = session.previewBuildId
    ? `/api/projects/${encodeURIComponent(pid)}/latex/builds/${session.previewBuildId}/artifacts/pdf`
    : null
  const pdfDownloadUrl = session.previewBuildId
    ? `/api/projects/${encodeURIComponent(pid)}/latex/builds/${session.previewBuildId}/artifacts/out.pdf`
    : null
  const latest = session.builds[0]
  const staleNow = Boolean(latest?.stale)
  const configStale =
    session.configStamp > 0 && latest ? new Date(latest.started_at).getTime() < session.configStamp : false
  const previewState = building
    ? 'building'
    : session.outcome && session.outcome.status === 'error'
      ? 'last-failed'
      : session.previewIsOld
        ? 'old-ok'
        : configStale
          ? 'stale-config'
          : staleNow || dirty
            ? 'stale'
            : 'current'

  return (
    <div className="latex-workspace flex h-full min-h-0 w-full min-w-0 flex-col bg-app text-fg" data-testid="latex-workbench">
      <LatexTopBar
        title={title}
        engine={engine}
        main={main}
        canEdit={canEdit}
        hasActiveFile={Boolean(session.active)}
        fileLoading={session.fileLoading}
        dirty={dirty}
        saving={saving}
        building={building}
        canceling={canceling}
        permLost={permLost}
        autoBuild={session.autoBuild}
        sideTab={sideTab}
        settingsOpen={session.settingsOpen}
        files={session.files}
        onShare={() => openCollabCenter('members')}
        onToggleSideTab={(tab) => setSideTab((v) => (v === tab ? null : tab))}
        onToggleAutoBuild={session.toggleAutoBuild}
        onSaveNow={() => {
          if (collab.isLive) void flushCollabNow()
          else void session.ctrl.saveNow()
        }}
        onBuildNow={() => {
          if (collab.isLive) void flushCollabNow().then(() => session.ctrl.buildNow())
          else session.ctrl.buildNow()
        }}
        onCancelBuild={() => session.ctrl.cancelBuild()}
        onToggleSettings={() => session.setSettingsOpen((v) => !v)}
        onApplySettings={session.applyBuildSettings}
        onOpenFigures={() => setFiguresOpen(true)}
        onLeaveDashboard={handleLeaveDashboard}
        peers={presence.peers}
        selfClientId={presence.clientId}
        collabStatus={collab.status}
        collabPeerCount={collab.peerCount}
        trackChanges={trackChanges}
        trackChangesLocked={isReviewer}
        onToggleTrackChanges={canEdit || isReviewer ? () => setSuggestMode((v) => !v) : undefined}
      />

      <LatexStatusBanners
        canEdit={canEdit}
        saving={saving}
        draftProposal={session.draftProposal}
        draftRestored={session.draftRestored}
        conflict={conflict}
        notice={notice}
        error={error}
        loadErr={session.loadErr}
        locateFlash={syncTex.locateFlash}
        onRestoreDraft={session.restoreDraftProposal}
        onDiscardDraft={session.discardDraftProposal}
        onSaveNow={() => session.ctrl.saveNow()}
        onDropRestoredDraft={session.dropRestoredDraft}
        onResolveOverwrite={() => session.ctrl.resolveOverwrite()}
        onResolveReload={session.reloadConflictFile}
        onOpenConflictMerge={() => setConflictMergeOpen(true)}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        <LatexLeftSidebar
          pid={pid}
          sideView={sideView}
          onChangeSideView={setSideView}
          files={session.files}
          active={session.active}
          dirty={dirty}
          saving={saving}
          loadErr={session.loadErr}
          panelNote={fileOps.panelNote}
          canEdit={canEdit}
          activeFileEmpty={
            session.active !== null && session.ctrl.getPath() === session.active && session.ctrl.getContent().trim() === ''
          }
          diagList={diagList}
          outlineItems={editor.outlineItems}
          uploadRef={fileOps.uploadRef}
          zipRef={fileOps.zipRef}
          onSwitchFile={switchFileWithFlush}
          onOpenFile={session.openFile}
          onJump={editor.jumpTo}
          onPreviewFile={setPreview}
          onNewFile={() => void fileOps.onNewFile()}
          onUploadFiles={(fs) => void fileOps.onUploadFiles(fs)}
          onUploadZip={(f) => void fileOps.onUploadZip(f)}
          onRenameFile={(p) => void fileOps.onRenameFile(p)}
          onDeleteFile={(p) => void fileOps.onDeleteFile(p)}
          onAiReview={canEdit ? review.aiReviewCurrentFile : undefined}
          onProposeFixFromDiag={canEdit ? (d) => void review.proposeFixFromDiag(d) : undefined}
          onRestoreHistory={session.handleHistoryRestore}
          onPulled={session.onPulled}
          onBeforePush={async () => {
            if (collab.isLive && canEdit) {
              const ok = await flushCollabNow()
              if (!ok) return false
            }
            return session.saveBeforeAction()
          }}
          onInsertAtCursor={editor.insertAtCursor}
          onGlossaryChanged={session.onGlossaryChanged}
        />

        <div className="min-h-0 min-w-0 flex-1">
          <SplitPane
            storageKey="latex-split"
            min={0.25}
            left={
              <LatexEditorPane
                pid={pid}
                active={session.active}
                fileLoading={session.fileLoading}
                openTabs={session.openTabs}
                files={session.files}
                mainContent={session.contentIndex.getFileContent(main) ?? ''}
                docStats={editor.docStats}
                wholeDocStats={editor.wholeDocStats}
                canEdit={canEdit}
                saving={saving}
                dirty={dirty}
                draftRestored={session.draftRestored}
                permLost={permLost}
                autoBuild={session.autoBuild}
                building={building}
                storageOk={session.storageOk}
                symbolsOpen={symbolsOpen}
                hasPreviewBuild={Boolean(session.previewBuildId)}
                st={editor.st}
                viewRef={editor.viewRef}
                mathPreview={editor.mathPreview}
                tableOpenSignal={tableOpenSignal}
                onSwitchTab={switchFileWithFlush}
                onCloseTab={session.closeTab}
                suggestionDraft={suggestionDraft}
                suggestionDraftBusy={suggestionDraftBusy}
                onSubmitSuggestionDraft={(t, r) => void submitSuggestionDraft(t, r)}
                onCancelSuggestionDraft={() => setSuggestionDraft(null)}
                onOpenQuickSwitch={() => setQuickOpen(true)}
                onOpenCrossFileSearch={() => setSearchSignal((t) => t + 1)}
                onToggleSymbols={() => setSymbolsOpen((v) => !v)}
                onInsertSymbol={editor.insertAtCursor}
                onUploadedFile={() => {
                  void session.reloadFiles()
                  void session.refreshIndex()
                }}
                onLocateInPdf={() => void syncTex.locateInPdf()}
              />
            }
            right={
              <LatexPreviewPane
                pid={pid}
                title={title}
                engine={engine}
                building={building}
                canceling={canceling}
                dirty={dirty}
                outcome={session.outcome}
                latest={latest}
                builds={session.builds}
                previewState={previewState}
                pdfUrl={pdfUrl}
                pdfDownloadUrl={pdfDownloadUrl}
                previewScroll={syncTex.previewScroll}
                diagList={diagList}
                active={session.active}
                wordProfile={word.wordProfile}
                wordExporting={word.wordExporting}
                wordResult={word.wordResult}
                wordExportErr={word.wordExportErr}
                wordHistory={word.wordHistory}
                onSelectWordProfile={word.selectWordProfile}
                onRunWordExport={() => void word.runWordExport()}
                onCloseWordResult={() => word.setWordResult(null)}
                onJumpDiag={(file, line) => {
                  if (line != null) editor.jumpToSearchHit(file, line)
                  else if (file !== session.active) void session.openFile(file)
                }}
                onInverseSync={(info) => void syncTex.onPdfClickLocate(info)}
              />
            }
          />
        </div>

        {sideTab && (
          <LatexRightSidebar
            pid={pid}
            sideTab={sideTab}
            canEdit={canEdit}
            active={session.active}
            savedSha={savedSha}
            dirty={dirty}
            saving={saving}
            cursorLine={editor.cursorLine}
            reloadTick={session.reloadTick}
            proposalTick={review.proposalTick + proposalsSync.syncTick}
            highlightCommentId={highlightCommentId}
            onHighlightDone={() => setHighlightCommentId(null)}
            onClose={() => setSideTab(null)}
            onOpenFile={session.openFile}
            onJump={editor.jumpTo}
            onJumpPage={(p) => syncTex.setPreviewScroll({ page: p, nonce: Date.now() })}
            onInsertCitations={editor.insertCitations}
            onLibraryChanged={session.onLibraryChanged}
            getSelection={editor.getSelection}
            selectionChars={editor.selectionChars}
            applyProposal={editor.doApplyProposal}
            revertProposal={editor.doRevertProposal}
            applyFileProposal={canEdit ? editor.doApplyFileProposal : undefined}
            revertFileProposal={canEdit ? editor.doRevertFileProposal : undefined}
            locateProposal={editor.locateProposal}
            onFocusProposal={(p) => {
              proposalsSync.setFocusedId(p.proposal_id)
              editor.focusProposal(p)
            }}
            onProposalsChange={proposalsSync.handlePanelProposalsChange}
            onFixLatestError={canEdit ? fixLatestDiag : undefined}
            hasBuildError={diagList.some((d) => (d.severity ?? 'error') === 'error')}
            verifyProposalFix={canEdit ? review.verifyProposalFix : undefined}
          />
        )}
      </div>

      {preview && <SourcePreviewOverlay pid={pid} preview={preview} onClose={() => setPreview(null)} />}
      <LatexQuickOpenDialog
        open={quickOpen}
        files={session.files}
        active={session.active}
        onOpenChange={setQuickOpen}
        onPick={switchFileWithFlush}
      />
      {conflict && conflictMergeOpen && session.active && (
        <LatexConflictDialog
          pid={pid}
          file={session.active}
          localContent={session.ctrl.getContent()}
          open={conflictMergeOpen}
          onOpenChange={setConflictMergeOpen}
          onMerged={session.applyMergedConflict}
        />
      )}
      <Dialog open={figuresOpen} onOpenChange={setFiguresOpen}>
        <DialogContent className="sm:max-w-5xl max-h-screen overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tr('科研绘图与架构图工作台', 'Scientific Figures & Diagrams')}</DialogTitle>
          </DialogHeader>
          <Suspense fallback={<div className="p-6 text-center text-sm text-fg-muted">{tr('正在加载图表引擎…', 'Loading figure studio…')}</div>}>
            <ScientificFigures
              pid={pid}
              embedded
              onPublishedLatex={(_path, snippet) => {
                setFiguresOpen(false)
                void session.reloadFiles()
                void session.refreshIndex()
                if (snippet && canEdit && session.active && /\.(tex|ltx)$/i.test(session.active)) {
                  editor.insertAtCursor(`\n${snippet}\n`)
                }
              }}
            />
          </Suspense>
        </DialogContent>
      </Dialog>
      {fileOps.mediaDialog && (
        <Dialog open onOpenChange={(open) => { if (!open && !fileOps.mediaDialog?.busy) fileOps.setMediaDialog(null) }}>
          <DialogContent className="sm:max-w-md" data-testid="latex-media-action-dialog">
            <DialogHeader>
              <DialogTitle>
                {fileOps.mediaDialog.mode === 'rename'
                  ? tr('重命名图片/媒体文件', 'Rename Image / Media File')
                  : tr('删除图片/媒体文件', 'Delete Image / Media File')}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-xs text-fg">
              <div className="rounded bg-sunken px-2.5 py-1.5 font-mono text-2xs">{fileOps.mediaDialog.rel}</div>
              {fileOps.mediaDialog.mode === 'rename' && (
                <div className="space-y-1.5">
                  <label className="block text-fg-muted" htmlFor="media-rename-input">
                    {tr('新路径（保留扩展名）', 'New path (keep file extension)')}
                  </label>
                  <input
                    id="media-rename-input"
                    type="text"
                    value={fileOps.mediaDialog.newPath}
                    onChange={(e) =>
                      fileOps.setMediaDialog((cur) => (cur ? { ...cur, newPath: e.target.value } : cur))
                    }
                    className="w-full rounded border border-line bg-panel px-2.5 py-1.5 font-mono text-xs text-fg outline-none focus:border-primary"
                    data-testid="media-rename-input"
                  />
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-fg">
                    <input
                      type="checkbox"
                      checked={fileOps.mediaDialog.updateReferences}
                      onChange={(e) =>
                        fileOps.setMediaDialog((cur) => (cur ? { ...cur, updateReferences: e.target.checked } : cur))
                      }
                      data-testid="media-rename-update-refs"
                    />
                    {tr('同步更新正文 \\includegraphics 路径', 'Update \\includegraphics paths in .tex files')}
                  </label>
                </div>
              )}
              <div className="rounded border border-line bg-sunken p-2.5" data-testid="media-affected-refs">
                <div className="mb-1 font-medium text-fg-strong">
                  {fileOps.mediaDialog.loadingRefs
                    ? tr('正在扫描正文引用…', 'Scanning .tex references…')
                    : fileOps.mediaDialog.references.length > 0
                      ? tr(
                          `发现 ${fileOps.mediaDialog.references.length} 处正文引用：`,
                          `Found ${fileOps.mediaDialog.references.length} reference(s) in source:`,
                        )
                      : tr('未在 .tex 正文中发现引用该文件。', 'No references found in .tex source files.')}
                </div>
                {fileOps.mediaDialog.references.length > 0 && (
                  <ul className="max-h-32 space-y-1 overflow-auto font-mono text-2xs text-fg-muted">
                    {fileOps.mediaDialog.references.map((ref, idx) => (
                      <li key={`${ref.file}:${ref.line}:${idx}`}>
                        {ref.file}:{ref.line} — {ref.match}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={fileOps.mediaDialog.busy}
                  onClick={() => fileOps.setMediaDialog(null)}
                  className="rounded border border-line bg-panel px-3 py-1.5 text-xs text-fg hover:bg-hover disabled:opacity-50"
                >
                  {tr('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={fileOps.mediaDialog.busy}
                  onClick={() => void fileOps.confirmMediaDialog()}
                  className={
                    fileOps.mediaDialog.mode === 'delete'
                      ? 'rounded bg-danger px-3 py-1.5 text-xs font-medium text-primary-fg disabled:opacity-50'
                      : 'rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-fg disabled:opacity-50'
                  }
                  data-testid="media-action-confirm"
                >
                  {fileOps.mediaDialog.busy
                    ? tr('处理中…', 'Processing…')
                    : fileOps.mediaDialog.mode === 'rename'
                      ? tr('确认重命名', 'Confirm Rename')
                      : tr('确认删除', 'Confirm Delete')}
                </button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <CrossFileSearch
        index={session.contentIndex}
        openSignal={searchSignal}
        onPick={editor.jumpToSearchHit}
        pid={pid}
        canEdit={canEdit}
        activePath={session.active}
        getActiveContent={() => editor.viewRef.current?.state.doc.toString() ?? session.ctrl.getContent()}
        onReplaceInActive={editor.replaceActiveDoc}
        onFilesReplaced={() => {
          void session.refreshIndex()
        }}
      />
      <LatexStatusBar
        active={session.active}
        fileLoading={session.fileLoading}
        dirty={dirty}
        building={building}
        canceling={canceling}
        latest={latest}
        staleNow={staleNow}
        wordBreakdown={editor.wholeDocBreakdown}
        onJumpToLine={(n) => {
          if (session.active) editor.jumpTo(session.active, n)
        }}
        onJumpSection={editor.jumpToSearchHit}
      />
    </div>
  )
}

function useRefPlaceholder<T>(init: T): { current: T } {
  const [box] = useState(() => ({ current: init }))
  return box
}
