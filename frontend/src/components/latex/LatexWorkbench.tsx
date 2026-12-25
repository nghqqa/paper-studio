import { lazy, Suspense, useEffect, useState } from 'react'
import { SplitPane } from '@/components/shell/SplitPane'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useProjectPresence } from '@/hooks/useProjectPresence'
import { clearProjectQuery, readHashProjectQuery } from '@/lib/hash'
import { useI18n } from '@/lib/i18n'
import type { PaperProposal, ProposalAction } from '@/lib/api/paperProposals'
import { useStudio } from '@/store'
import { CrossFileSearch } from './CrossFileSearch'
import { LatexConflictDialog } from './LatexConflictDialog'
import type { InlineStreamingPreview } from './latexInlineDiff'
import { LatexQuickOpenDialog } from './LatexQuickOpenDialog'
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
  const userEmail = useStudio((s) => s.user?.email ?? null)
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
  })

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
    switchFile: session.switchFile,
    reloadFiles: session.reloadFiles,
    refreshIndex: session.refreshIndex,
    onUploadedZip: () => setSideView('files'),
  })

  const handleLeaveDashboard = async () => {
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
  useEffect(() => {
    setInlineSnapshot({
      proposals: proposalsSync.proposals,
      streaming: proposalsSync.streaming,
      focusedId: proposalsSync.focusedId,
      busy: proposalsSync.busy,
    })
  }, [proposalsSync.proposals, proposalsSync.streaming, proposalsSync.focusedId, proposalsSync.busy])
  const fixLatestDiag = () => {
    const firstErr = diagList[0]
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
        onSaveNow={() => session.ctrl.saveNow()}
        onBuildNow={() => session.ctrl.buildNow()}
        onCancelBuild={() => session.ctrl.cancelBuild()}
        onToggleSettings={() => session.setSettingsOpen((v) => !v)}
        onApplySettings={session.applyBuildSettings}
        onOpenFigures={() => setFiguresOpen(true)}
        onLeaveDashboard={handleLeaveDashboard}
        peers={presence.peers}
        selfClientId={presence.clientId}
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
          onSwitchFile={session.switchFile}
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
          onBeforePush={session.saveBeforeAction}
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
                onSwitchTab={session.switchFile}
                onCloseTab={session.closeTab}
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
            hasBuildError={diagList.length > 0}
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
        onPick={session.switchFile}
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
      <CrossFileSearch index={session.contentIndex} openSignal={searchSignal} onPick={editor.jumpToSearchHit} />
      <LatexStatusBar
        active={session.active}
        fileLoading={session.fileLoading}
        dirty={dirty}
        building={building}
        canceling={canceling}
        latest={latest}
        staleNow={staleNow}
        onJumpToLine={(n) => {
          if (session.active) editor.jumpTo(session.active, n)
        }}
      />
    </div>
  )
}

function useRefPlaceholder<T>(init: T): { current: T } {
  const [box] = useState(() => ({ current: init }))
  return box
}
