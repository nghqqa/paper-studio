import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { BarChart3, BookA, BookOpen, FileDown, History, Loader2, Package, RefreshCw, RotateCcw, Save, Sparkles, Tag, Upload, Users, MessageSquareQuote, MessageSquareText, ShieldCheck } from 'lucide-react'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { NotificationBell } from '@/components/shell/NotificationBell'
import { PresenceAvatars } from '@/components/shell/PresenceAvatars'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useProjectPresence } from '@/hooks/useProjectPresence'
import { ApiError, triggerBlobDownload } from '@/lib/api/net'
import { wordApi, type WordCitationStyle, type WordRenumberResult, type WordState, type WordVersionDiff } from '@/lib/api/word'
import { downloadFile } from '@/lib/download'
import { clearProjectQuery, readHashProjectQuery } from '@/lib/hash'
import { tr as trLive, useI18n, type Locale } from '@/lib/i18n'
import { selectCanManage, useStudio } from '@/store'
import { loadOnlyOffice, type OnlyOfficeEditor } from './onlyoffice'
import { saveWordAndWait } from './saveWord'
import { WordSidePanels } from './WordSidePanels'

const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)
const formatTime = (value: string | undefined, locale: Locale) => value ? new Date(value).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN') : '—'
let editorId = 0

const ScientificFigures = lazy(() =>
  import('@/components/figures/ScientificFigures').then((m) => ({ default: m.ScientificFigures })),
)

export function WordWorkbench({ pid }: { pid: string }) {
  return <WordSession key={pid} pid={pid} />
}

function WordSession({ pid }: { pid: string }) {
  const { tr, locale } = useI18n()
  const title = useStudio((s) => s.project?.title ?? pid)
  const projectRole = useStudio((s) => s.project?.role ?? null)
  const openCollabCenter = useStudio((s) => s.openCollabCenter)
  const canManage = useStudio(selectCanManage)
  const roleCanEdit = projectRole == null || projectRole === 'owner' || projectRole === 'agent' || projectRole === 'editor'
  const roleCanReview = roleCanEdit || projectRole === 'reviewer'
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<OnlyOfficeEditor | null>(null)
  const editSequence = useRef(0)
  const dirty = useRef(false)
  const editorPending = useRef(false)
  const operation = useRef<AbortController | null>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const diffSeqRef = useRef(0)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'unconfigured'>('loading')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [state, setState] = useState<WordState | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [canSave, setCanSave] = useState(false)
  const [canComment, setCanComment] = useState(false)
  const [canResolveComments, setCanResolveComments] = useState(false)
  const [canDownload, setCanDownload] = useState(false)
  const [hasChanges, setHasChanges] = useState(false)
  const [busy, setBusy] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [figuresOpen, setFiguresOpen] = useState(false)
  const [labelEditing, setLabelEditing] = useState<{ id: string; text: string } | null>(null)
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null)
  const [versionBusyId, setVersionBusyId] = useState<string | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffPair, setDiffPair] = useState<{ base: string; target: string }>({ base: '', target: '' })
  const [diffData, setDiffData] = useState<WordVersionDiff | null>(null)
  const [diffErr, setDiffErr] = useState('')
  const [kitBusy, setKitBusy] = useState(false)
  const presence = useProjectPresence({
    pid,
    file: state ? 'document.docx' : null,
    mode: 'word',
    enabled: phase === 'ready',
  })

  const handleSaveLabel = async (vid: string) => {
    if (!labelEditing || versionBusyId) return
    setVersionBusyId(vid); setActionError('')
    try {
      const next = await wordApi.labelVersion(pid, vid, labelEditing.text)
      setState(next)
      setLabelEditing(null)
      setNotice(
        labelEditing.text.trim()
          ? trLive('已更新版本里程碑标签', 'Updated version milestone label')
          : trLive('已清除版本标签', 'Cleared version label'),
      )
    } catch (e) {
      setActionError(errorText(e))
    } finally {
      setVersionBusyId(null)
    }
  }

  const handleRestoreVersion = async (vid: string) => {
    if (versionBusyId || operation.current) return
    if (dirty.current || editorPending.current) {
      const ok = window.confirm(
        trLive(
          '当前有未保存修改，恢复历史版本将放弃未保存内容并重载编辑器，确定继续？',
          'You have unsaved changes. Restoring an earlier version will discard them and reload the editor. Continue?',
        ),
      )
      if (!ok) return
    }
    const controller = new AbortController()
    operation.current = controller
    setVersionBusyId(vid); setActionError(''); setNotice('')
    try {
      const next = await wordApi.restoreVersion(pid, vid, state?.sha)
      dirty.current = false
      editorPending.current = false
      setHasChanges(false)
      setDiffPair({ base: '', target: '' })
      const changed = next.doc_key !== docKey || next.version !== state?.version
      setState(next)
      setConfirmRestoreId(null)
      setNotice(
        changed
          ? trLive('已非破坏式恢复历史版本并生成最新记录；正在重载编辑器…', 'Non-destructively restored historical version as a new revision; reloading editor…')
          : trLive('所选历史版本与当前最新内容一致，无需变更', 'Selected version matches current latest content; no changes needed'),
      )
      if (changed) setAttempt((v) => v + 1)
    } catch (e) {
      setActionError(errorText(e))
      void wordApi.state(pid).then((latest) => setState(latest)).catch(() => undefined)
    } finally {
      if (operation.current === controller) operation.current = null
      setVersionBusyId(null)
    }
  }

  const loadDiffPair = async (baseVid: string, targetVid: string) => {
    const seq = ++diffSeqRef.current
    setDiffPair({ base: baseVid, target: targetVid })
    setDiffOpen(true)
    setDiffLoading(true)
    setDiffErr('')
    try {
      const res = await wordApi.diffVersions(pid, baseVid, targetVid)
      if (diffSeqRef.current !== seq) return
      setDiffData(res)
    } catch (e) {
      if (diffSeqRef.current !== seq) return
      setDiffData(null)
      setDiffErr(errorText(e))
    } finally {
      if (diffSeqRef.current === seq) setDiffLoading(false)
    }
  }

  const handleExportRevisionKit = async () => {
    if (kitBusy) return
    setKitBusy(true); setActionError(''); setNotice('')
    try {
      const pairBody = diffPair.base && diffPair.target ? { base_vid: diffPair.base, target_vid: diffPair.target } : undefined
      const blob = await wordApi.exportRevisionKit(pid, pairBody)
      triggerBlobDownload(blob, `${title || pid}-word-revision-kit.zip`)
      setNotice(trLive('已导出 Word 返修包（ZIP）', 'Exported Word revision kit (ZIP)'))
    } catch (e) {
      setActionError(errorText(e))
    } finally {
      setKitBusy(false)
    }
  }
  const [uploading, setUploading] = useState(false)
  const [renumberBusy, setRenumberBusy] = useState(false)
  const [sidePanel, setSidePanel] = useState<'library' | 'glossary' | 'proposals' | 'preflight' | 'rebuttal' | 'comments' | null>(null)
  const [highlightCommentId, setHighlightCommentId] = useState<string | null>(null)
  const [docKey, setDocKey] = useState<string | null>(null)
  const [documentServerUrl, setDocumentServerUrl] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [editorMounted, setEditorMounted] = useState(false)

  useEffect(() => {
    const consumeCommentQuery = () => {
      const cid = readHashProjectQuery().c
      if (!cid) return
      setSidePanel('comments')
      setHighlightCommentId(cid)
      clearProjectQuery()
    }
    consumeCommentQuery()
    window.addEventListener('hashchange', consumeCommentQuery)
    return () => window.removeEventListener('hashchange', consumeCommentQuery)
  }, [pid])

  useEffect(() => {
    let alive = true
    const mount = host.current
    const labelIframe = () => {
      mount?.querySelectorAll('iframe').forEach((frame) => {
        if (!frame.getAttribute('title')) {
          frame.setAttribute('title', trLive('Word 文档编辑器', 'Word Document Editor'))
        }
      })
    }
    const observer = typeof MutationObserver === 'function' && mount ? new MutationObserver(labelIframe) : null
    observer?.observe(mount!, { childList: true, subtree: true })
    let readyTimer: number | undefined
    let instance: OnlyOfficeEditor | null = null
    setPhase('loading'); setEditorMounted(false); setError(''); setActionError(''); setState(null)
    setCanEdit(false); setCanSave(false); setCanComment(false); setCanResolveComments(false); setCanDownload(false); setHasChanges(dirty.current); setBusy(false)
    // 重试加载同一稿件时仍保留待确认标记，不能把重连当成一次成功保存。
    editorPending.current = false
    const fail = (e: unknown) => {
      if (!alive) return
      window.clearTimeout(readyTimer)
      setEditorMounted(false)
      setError(errorText(e))
      setPhase(e instanceof ApiError && e.status === 503 ? 'unconfigured' : 'error')
    }
    void (async () => {
      try {
        const [reply, initial] = await Promise.all([wordApi.editorConfig(pid), wordApi.state(pid)])
        setDocKey((reply.config.document as { key?: string } | undefined)?.key ?? null)
        setDocumentServerUrl(reply.document_server_url ?? null)
        if (!alive) return
        setState(initial)
        const permissions = reply.config.document?.permissions
        const editable = reply.config.editorConfig?.mode !== 'view' && permissions?.edit !== false
        const reviewable = editable || permissions?.review === true
        const commentable = permissions?.comment !== false
        setCanEdit(editable)
        setCanSave(reviewable)
        setCanComment(commentable)
        setCanResolveComments(reviewable)
        setCanDownload(permissions?.download !== false)
        const api = await loadOnlyOffice(reply.document_server_url)
        if (!alive || !mount) return
        const placeholder = document.createElement('div')
        placeholder.id = `word-editor-${++editorId}`
        mount.replaceChildren(placeholder)
        readyTimer = window.setTimeout(() => fail(new Error(trLive('Word 文档打开超时，请检查文档服务后重试', 'Timed out opening Word document; check the document server and retry'))), 90_000)
        instance = new api.DocEditor(placeholder.id, {
          ...reply.config,
          events: {
            onDocumentReady: () => { if (alive) { window.clearTimeout(readyTimer); labelIframe(); setPhase('ready') } },
            onDocumentStateChange: (event: { data?: boolean }) => {
              if (!alive) return
              editorPending.current = Boolean(event.data)
              if (!event.data) return
              dirty.current = true; editSequence.current += 1; setHasChanges(true); setNotice('')
            },
            onError: (event: { data?: { errorCode?: number; errorDescription?: string } }) => {
              const code = event?.data?.errorCode
              const desc = event?.data?.errorDescription
              console.error('DocsAPI onError', code, desc)
              fail(
                new Error(
                  trLive(
                    `Word 编辑器报告错误${typeof code === 'number' ? `（代码 ${code}${desc ? `：${desc}` : ''}）` : '，请检查连接后重试'}`,
                    `Word editor reported an error${typeof code === 'number' ? ` (code ${code}${desc ? `: ${desc}` : ''})` : '; check connection and retry'}`,
                  ),
                ),
              )
            },
            onWarning: () => { if (alive) setNotice(trLive('编辑器连接出现提示，请检查编辑器内的通知。', 'Editor connection notice; please check alerts inside the editor.')) },
          },
        })
        editor.current = instance
        labelIframe()
        if (alive) setEditorMounted(true)
      } catch (e) { fail(e) }
    })()
    return () => {
      alive = false
      observer?.disconnect()
      window.clearTimeout(readyTimer)
      operation.current?.abort()
      operation.current = null
      instance?.destroyEditor()
      editor.current = null
      mount?.replaceChildren()
    }
  }, [pid, attempt])

  // 仅切换稿件时清提示；attempt 重载（上传新版本后）保留成功提示供用户核对。
  useEffect(() => { setNotice('') }, [pid])

  useEffect(() => { setDiffPair({ base: '', target: '' }) }, [state?.version])

  // 状态只代表回传到服务器的 DOCX，不用编辑器的“已同步”事件冒充已落盘。
  useEffect(() => {
    if (phase !== 'ready') return
    let active = true
    const timer = window.setInterval(() => {
      void wordApi.state(pid).then((next) => { if (active) setState(next) }).catch(() => undefined)
    }, 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [pid, phase])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current || operation.current || uploading) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [uploading])

  const run = useCallback(async (action: 'save' | 'download' | 'pdf') => {
    if (operation.current) return false
    const controller = new AbortController()
    operation.current = controller
    setBusy(true); setActionError(''); setNotice('')
    let sequence = editSequence.current
    try {
      let saved = await wordApi.state(pid)
      controller.signal.throwIfAborted()
      setState(saved)
      const needsSave = dirty.current || editorPending.current || editSequence.current !== sequence
      // 脏稿的新请求可清理上次失败状态；干净稿不能把失败状态下的快照声称为最新保存。
      if (!needsSave && saved.last_error) throw new Error(saved.last_error)
      if (needsSave && !canSave) throw new Error(trLive('当前文档存在未确认的修改，请使用可编辑账号保存后再下载。', 'This document has unconfirmed changes; save with an editable account before downloading.'))
      if (needsSave) {
        // 先等浏览器端改动同步到文档服务，再请求服务端 forcesave；否则可能回传输入前的旧稿。
        const deadline = Date.now() + 15_000
        while (editorPending.current) {
          controller.signal.throwIfAborted()
          if (Date.now() > deadline) throw new Error(trLive('编辑器仍在同步修改，请等待连接恢复后再保存。', 'Editor is still syncing changes; wait for connection to recover before saving.'))
          await new Promise((resolve) => window.setTimeout(resolve, 150))
        }
        sequence = editSequence.current
        saved = await saveWordAndWait(pid, { signal: controller.signal, onState: setState })
      } else if (saved.saving) throw new Error(trLive('文档服务正在保存，请等待保存完成后再试。', 'Document server is saving; wait until save completes and retry.'))
      controller.signal.throwIfAborted()
      if (editSequence.current !== sequence || editorPending.current) throw new Error(trLive('保存期间又有新修改，请再次保存后下载。', 'New edits occurred while saving; please save again before downloading.'))
      dirty.current = false; setHasChanges(false)
      if (action === 'download') {
        const version = [...saved.versions].reverse().find((v) => v.sha === saved.sha)
        if (!version) throw new Error(trLive('尚未找到此稿件的已保存版本，请稍后重试。', 'Saved version for this manuscript not found yet; please retry shortly.'))
        await downloadFile(wordApi.versionDownloadUrl(pid, version.id), `${title}.docx`)
      }
      if (action === 'pdf') {
        const pdf = await wordApi.exportPdf(pid)
        controller.signal.throwIfAborted()
        if (pdf.sha !== saved?.sha) throw new Error(trLive('文档版本已更新，请重新导出 PDF', 'Document version updated; please export PDF again'))
        await downloadFile(pdf.url, `${title}.pdf`)
      }
      if (!controller.signal.aborted) {
        setNotice(
          action === 'save'
            ? trLive('已确认保存到服务器', 'Confirmed save to server')
            : action === 'pdf'
              ? trLive('已发起已保存版本的 PDF 下载，请查看浏览器下载列表。', 'Started PDF download of the saved version; check your browser downloads.')
              : trLive('已发起已保存版本的 Word 下载，请查看浏览器下载列表。', 'Started Word download of the saved version; check your browser downloads.'),
        )
      }
      return !controller.signal.aborted
    } catch (e) {
      if (!controller.signal.aborted) setActionError(errorText(e))
      return false
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(false) }
    }
  }, [pid, title, canSave])

  useEffect(() => {
    const save = () => { if (phase === 'ready' && canSave) void run('save') }
    window.addEventListener('paper-word-save', save)
    return () => window.removeEventListener('paper-word-save', save)
  }, [phase, canSave, run])

  const downloadSaved = async (url: string, filename: string) => {
    try {
      await downloadFile(url, filename)
      setNotice(trLive('已发起所选已保存版本的下载，请查看浏览器下载列表。', 'Started download of selected saved version; check your browser downloads.'))
    } catch (e) { setActionError(errorText(e)) }
  }

  // 桌面 Word/WPS 往返：本地精调稿回传为新版本。带当前已知 sha 做并发核对；期间他人
  // 保存或 DS 回传中时后端 409，展示错误并刷新服务器快照，绝不静默强覆。
  const handleUploadFile = async (file: File) => {
    if (operation.current) return
    if (dirty.current || editorPending.current) {
      const ok = window.confirm(
        trLive(
          '上传新版本将覆盖当前网页编辑器中的未保存修改，并生成新的历史版本快照（旧版本仍可下载）。是否继续？',
          'Uploading a new version will overwrite unsaved edits in the web editor and create a new snapshot (previous versions remain downloadable). Continue?',
        ),
      )
      if (!ok) return
    }
    const controller = new AbortController()
    operation.current = controller
    setUploading(true); setActionError(''); setNotice('')
    try {
      const result = await wordApi.uploadVersion(pid, file, state?.sha ?? undefined)
      controller.signal.throwIfAborted()
      dirty.current = false
      editorPending.current = false
      setHasChanges(false)
      setState(result.state)
      setNotice(
        result.unchanged
          ? trLive(`上传的文件与已保存版本 ${result.version} 内容一致，未新增版本。`, `Uploaded file matches saved version ${result.version}; no new version created.`)
          : trLive(`已上传为版本 ${result.version}，编辑器正在重新加载新内容。`, `Uploaded as version ${result.version}; reloading editor with new content.`),
      )
      // 服务端已轮换 DS 会话键：递增 attempt 让编辑器用新 doc_key 重新拉取最新 DOCX，
      // 防止旧页签内容滞留或延迟回调覆写。
      setAttempt((v) => v + 1)
    } catch (e) {
      if (!controller.signal.aborted) {
        setActionError(errorText(e))
        void wordApi.state(pid).then((next) => setState(next)).catch(() => undefined)
      }
    } finally {
      if (operation.current === controller) operation.current = null
      setUploading(false)
    }
  }

  // 引用编号重排（P1-0-B）：服务端权威 DOCX 确定性 OOXML 重排。
  // 遇脏态先自动静默保存到服务器，取得最新 sha 后再执行重排（不再丢失未保存修改）；
  // 可选 pruneUncited 清理文末未在正文引用的文献。
  const handleRenumberCitations = useCallback(async (style?: WordCitationStyle, opts?: { pruneUncited?: boolean }): Promise<WordRenumberResult | null> => {
    if (operation.current) return null
    let baseSha = state?.sha
    if (dirty.current || editorPending.current) {
      if (!canSave) {
        setActionError(trLive('当前存在未保存修改且无保存权限，无法执行重排', 'Cannot renumber with unsaved changes without save permission'))
        return null
      }
      const savedOk = await run('save')
      if (!savedOk) return null
      try {
        const fresh = await wordApi.state(pid)
        setState(fresh)
        baseSha = fresh.sha
      } catch {
        // 使用已有 state.sha 兜底
      }
    }
    const controller = new AbortController()
    operation.current = controller
    setRenumberBusy(true); setActionError(''); setNotice('')
    try {
      const result = await wordApi.renumberCitations(pid, {
        style,
        expected_sha: baseSha,
        ...(opts?.pruneUncited ? { prune_uncited: true } : {}),
      })
      controller.signal.throwIfAborted()
      dirty.current = false
      editorPending.current = false
      setHasChanges(false)
      setState(result.state)
      if (result.changed) {
        // 重排会轮换会话键并重载编辑器（侧栏随之重开），警示并入工作台状态行才能跨重载可见。
        const warnText = (result.warnings ?? []).join(trLive('；', '; '))
        setNotice(
          trLive(
            `已按出现顺序重排引用（映射 ${Object.keys(result.mapping).length} 处编号），编辑器正在重新加载最新文档。` +
              (warnText ? `注意：${warnText}。` : ''),
            `Renumbered citations by appearance order (mapped ${Object.keys(result.mapping).length} references); reloading editor. ` +
              (warnText ? `Note: ${warnText}.` : ''),
          ),
        )
        // 服务端已轮换 DS 会话键：递增 attempt 让编辑器用新 doc_key 重新拉取重排后的 DOCX。
        setAttempt((v) => v + 1)
      } else {
        setNotice(trLive('引用已按出现顺序排列，无需修改。', 'Citations are already in appearance order; no changes needed.'))
      }
      return result
    } catch (e) {
      if (!controller.signal.aborted) setActionError(errorText(e))
      void wordApi.state(pid).then((next) => setState(next)).catch(() => undefined)
      return null
    } finally {
      if (operation.current === controller) { operation.current = null; setRenumberBusy(false) }
    }
  }, [pid, state?.sha, canSave, run])

  return (
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-app text-fg" data-testid="word-workbench">
      <header className="flex flex-wrap items-center gap-2 border-b border-border bg-panel px-3 py-2">
        <a href="#/" className="rounded-sm px-2 py-1 text-sm text-fg-muted hover:bg-hover" onClick={(event) => {
          if (!dirty.current && !operation.current) return
          event.preventDefault()
          if (operation.current) { setNotice(trLive('正在处理保存或下载，请稍候再返回项目列表。', 'Saving or downloading in progress; please wait before leaving.')); return }
          if (phase === 'ready' && canSave) void run('save').then((saved) => { if (saved) window.location.assign('#/') })
          else {
            const discard = window.confirm(
              trLive(
                '当前编辑器已断开连接，且存在未保存修改。\n确定放弃未保存修改并返回项目列表？',
                'The editor is disconnected with unsaved changes.\nDiscard unsaved changes and return to all papers?',
              ),
            )
            if (discard) {
              dirty.current = false
              editorPending.current = false
              setHasChanges(false)
              window.location.assign('#/')
            } else {
              setActionError(trLive('请先恢复编辑器连接并保存当前修改，再返回项目列表。', 'Restore the editor connection and save changes before leaving.'))
            }
          }
        }}>{tr('所有项目', 'All Papers')}</a>
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h1>
        <span className="rounded-sm bg-sunken px-2 py-1 text-xs text-fg-muted">Word</span>
        <PresenceAvatars peers={presence.peers} selfClientId={presence.clientId} />
        <LanguageToggle />
        <Button variant="outline" size="sm" onClick={() => setFiguresOpen(true)} data-testid="word-figures-toggle">
          <BarChart3 aria-hidden /> {tr('图表', 'Figures')}
        </Button>
        <NotificationBell />
        <Button variant="outline" size="sm" onClick={() => openCollabCenter('members')}><Users aria-hidden /> {canManage ? tr('邀请协作', 'Invite') : tr('协作者', 'Collaborators')}</Button>
        <Button variant="outline" size="sm" onClick={() => setVersionsOpen((v) => !v)} aria-expanded={versionsOpen}><History aria-hidden /> {tr('版本', 'Versions')}</Button>
        <Button variant="outline" size="sm" disabled={phase !== 'ready' || !canSave || busy || uploading || renumberBusy} onClick={() => void run('save')} data-testid="word-save"><Save aria-hidden /> {tr('保存', 'Save')}</Button>
        <Button variant="outline" size="sm" disabled={phase !== 'ready' || !canDownload || busy || uploading || renumberBusy} onClick={() => void run('pdf')}><FileDown aria-hidden /> PDF</Button>
        <Button size="sm" disabled={phase !== 'ready' || !canDownload || busy || uploading || renumberBusy} onClick={() => void run('download')} data-testid="word-download"><FileDown aria-hidden /> {canSave ? tr('保存并下载 Word', 'Save & Download Word') : tr('下载已保存 Word', 'Download Saved Word')}</Button>
        <Button variant={sidePanel === 'library' ? 'default' : 'outline'} size="sm" onClick={() => setSidePanel((v) => (v === 'library' ? null : 'library'))} aria-expanded={sidePanel === 'library'} data-testid="word-library-toggle"><BookOpen aria-hidden /> {tr('文献', 'References')}</Button>
        <Button variant={sidePanel === 'glossary' ? 'default' : 'outline'} size="sm" onClick={() => setSidePanel((v) => (v === 'glossary' ? null : 'glossary'))} aria-expanded={sidePanel === 'glossary'} data-testid="word-glossary-toggle"><BookA aria-hidden /> {tr('术语', 'Glossary')}</Button>
        <Button variant={sidePanel === 'proposals' ? 'default' : 'outline'} size="sm" onClick={() => setSidePanel((v) => (v === 'proposals' ? null : 'proposals'))} aria-expanded={sidePanel === 'proposals'} data-testid="word-proposals-toggle"><Sparkles aria-hidden /> {tr('论文助手', 'Assistant')}</Button>
        <Button variant={sidePanel === 'preflight' ? 'default' : 'outline'} size="sm" disabled={phase !== 'ready' || busy} onClick={() => setSidePanel((v) => (v === 'preflight' ? null : 'preflight'))} aria-expanded={sidePanel === 'preflight'} data-testid="word-preflight-toggle"><ShieldCheck aria-hidden /> {tr('投稿检查', 'Preflight')}</Button>
        <Button variant={sidePanel === 'rebuttal' ? 'default' : 'outline'} size="sm" disabled={phase !== 'ready' || busy} onClick={() => setSidePanel((v) => (v === 'rebuttal' ? null : 'rebuttal'))} aria-expanded={sidePanel === 'rebuttal'} data-testid="word-rebuttal-toggle"><MessageSquareQuote aria-hidden /> {tr('回复信', 'Rebuttal')}</Button>
        <Button variant={sidePanel === 'comments' ? 'default' : 'outline'} size="sm" disabled={phase === 'loading' || busy} onClick={() => setSidePanel((v) => (v === 'comments' ? null : 'comments'))} aria-expanded={sidePanel === 'comments'} data-testid="word-comments-toggle"><MessageSquareText aria-hidden /> {tr('批注', 'Comments')}</Button>
      </header>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-panel px-3 py-1.5 text-xs text-fg-muted" role="status" aria-live="polite">
        <span>{busy ? tr('正在等待保存确认…', 'Waiting for save confirmation…') : hasChanges ? tr('有修改待确认保存', 'Unsaved changes pending') : state?.saving ? tr('文档服务正在回传文件…', 'Document server saving…') : state ? tr(`已保存版本 ${state.version}`, `Saved version ${state.version}`) : tr('正在读取文档…', 'Loading document…')}</span>
        {state && <span>{tr('服务器保存时间：', 'Server saved at: ')}{formatTime(state.updated_at, locale)}</span>}
        {phase === 'ready' && <span>{tr('公式：Alt+=；居中编号：公式末尾输入 #(2) 后回车；LaTeX 编辑可打开「插件」', 'Equations: Alt+= · Centered number: type #(2) at end + Enter · Open Plugins for LaTeX editing')}</span>}
        {notice && <span className="text-fg">{notice}</span>}
      </div>
      {actionError && <div className="border-b border-border bg-panel px-3 py-2 text-sm" role="alert">
        <p className="text-danger-fg">{actionError}</p>
        {canDownload && !!state?.versions.length && <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-fg-muted">{tr('可查看服务器已保存版本；尚未回传的修改不在其中。', 'View server-saved versions below; unsynced edits are not included.')}</span>
          <Button size="xs" variant="outline" onClick={() => setVersionsOpen(true)}>{tr('查看已保存版本', 'View Saved Versions')}</Button>
        </div>}
      </div>}
      {state?.last_error && !actionError && <p className="border-b border-border bg-panel px-3 py-2 text-sm text-danger-fg" role="alert">{state.last_error}</p>}
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={host} className="h-full w-full" data-testid="word-editor-host" />
          {phase !== 'ready' && (
            phase === 'loading' && editorMounted ? (
              <div
                className="pointer-events-none absolute left-1/2 top-3 z-sticky flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-panel/95 px-3 py-1.5 text-xs text-fg shadow-sm backdrop-blur"
                data-testid="word-loading"
              >
                <Loader2 className="size-3.5 animate-spin text-fg-muted" aria-hidden />
                <span>{tr('正在打开 Word 文档…', 'Opening Word document…')}</span>
              </div>
            ) : (
              <div className="absolute inset-0 grid place-items-center bg-app px-5" data-testid="word-loading">
                <div className="max-w-lg space-y-3 text-center">
                  {phase === 'loading' ? <><Loader2 className="mx-auto size-6 animate-spin text-fg-muted" aria-hidden /><p className="text-sm">{tr('正在打开 Word 文档…', 'Opening Word document…')}</p></> : <>
                    <p className="font-semibold">{phase === 'unconfigured' ? tr('Word 编辑服务尚未就绪', 'Word document service not configured') : tr('暂时无法打开 Word 编辑器', 'Unable to open Word editor')}</p>
                    <p className="text-sm text-fg-muted" role="alert">{error}</p>
                    <Button variant="outline" size="sm" onClick={() => setAttempt((v) => v + 1)}><RefreshCw aria-hidden /> {tr('重试', 'Retry')}</Button>
                    {state && canDownload && <Button variant="outline" size="sm" className="ml-2" onClick={() => void downloadSaved(wordApi.downloadUrl(pid), `${title}.docx`)}>{tr('下载服务器已保存版本', 'Download Server Saved Version')}</Button>}
                  </>}
                </div>
              </div>
            )
          )}
        </div>
        {(phase === 'ready' || sidePanel === 'comments') && sidePanel && (
          <WordSidePanels
            pid={pid}
            docKey={docKey}
            allowedOrigin={documentServerUrl}
            canEdit={phase === 'ready' ? canEdit : roleCanEdit}
            canComment={phase === 'ready' ? canComment : true}
            canResolveComments={phase === 'ready' ? canResolveComments : roleCanReview}
            canPromoteRebuttal={phase === 'ready' ? canEdit : roleCanEdit}
            saving={Boolean(state?.saving)}
            stateSha={state?.sha ?? null}
            stateVersion={state?.version ?? null}
            open={sidePanel}
            onClose={() => setSidePanel(null)}
            onOpenTab={setSidePanel}
            onRenumberCitations={handleRenumberCitations}
            renumberBusy={renumberBusy}
            highlightCommentId={highlightCommentId}
            onHighlightDone={() => setHighlightCommentId(null)}
          />
        )}
        {versionsOpen && <aside className="w-80 max-w-[85vw] overflow-auto border-l border-border bg-panel p-3" aria-label={tr('Word 已保存版本', 'Word saved versions')}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{tr('已保存版本', 'Saved Versions')}</h2>
            {canDownload && !!state?.versions.length && (
              <div className="flex items-center gap-1">
                {state.versions.length >= 2 && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const vs = state.versions
                      void loadDiffPair(vs[vs.length - 2].id, vs[vs.length - 1].id)
                    }}
                    data-testid="word-version-diff-btn"
                  >
                    {tr('文本对比', 'Diff')}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={kitBusy}
                  onClick={() => void handleExportRevisionKit()}
                  data-testid="word-export-revision-kit"
                  title={tr('导出终稿 .docx、版本差异 diff 与审稿回复信', 'Export final .docx, version diff, and rebuttal letter')}
                >
                  <Package aria-hidden /> {kitBusy ? tr('打包中…', 'Packaging…') : tr('返修包', 'Revision Kit')}
                </Button>
              </div>
            )}
          </div>
          <p className="my-2 text-xs text-fg-muted">{tr('每次文件回传后记录版本。历史版本不包含尚未回传的修改，下载不会覆盖当前稿件，也不代表本次修改已保存；支持里程碑标签、文本对比与非破坏式恢复。', 'Recorded each time the server receives a saved copy. Past versions exclude unsynced edits; downloading does not overwrite your draft. Supports milestone labels, text diff, and non-destructive restore.')}</p>
          {canEdit && <div className="space-y-1 border-b border-border pb-2">
            <Button size="xs" variant="outline" disabled={busy || uploading} onClick={() => uploadInput.current?.click()} data-testid="word-upload-version">
              <Upload aria-hidden /> {uploading ? tr('正在上传…', 'Uploading…') : tr('上传本地修改稿（.docx）', 'Upload Local Revision (.docx)')}
            </Button>
            <p className="text-xs text-fg-muted">{tr('以本地精调稿覆盖服务器当前稿并生成新版本；旧版本仍可下载。', 'Replace the server draft with a local .docx and record a new version; older versions stay downloadable.')}</p>
            <input ref={uploadInput} type="file" accept=".docx" className="hidden" tabIndex={-1} aria-hidden="true"
              onChange={(e) => {
                const picked = e.target.files?.[0]
                e.target.value = ''
                if (picked) void handleUploadFile(picked)
              }} />
          </div>}
          {[...(state?.versions ?? [])].reverse().map((version, index) => {
            const versions = state?.versions ?? []
            const verNo = versions.length - index
            const prevVersion = verNo >= 2 ? versions[verNo - 2] : null
            const editingThis = labelEditing?.id === version.id
            const busyThis = versionBusyId === version.id
            return (
              <div key={version.id} className="space-y-1.5 border-b border-border py-2" data-testid={`word-version-item-${version.id}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium">{tr(`版本 ${verNo}`, `Version ${verNo}`)}</span>
                  {version.label && (
                    <span className="rounded bg-sunken px-1.5 py-0.5 text-xs text-fg" data-testid={`word-version-label-${version.id}`}>
                      {version.label}
                    </span>
                  )}
                </div>
                <p className="text-xs text-fg-muted">{formatTime(version.created_at, locale)} · {version.source}</p>
                {editingThis ? (
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={labelEditing.text}
                      maxLength={80}
                      placeholder={tr('例如：一修定稿 / 送审版', 'e.g. R1 Final / Submitted')}
                      onChange={(e) => setLabelEditing({ id: version.id, text: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') void handleSaveLabel(version.id) }}
                      className="min-w-0 flex-1 rounded border border-border bg-app px-2 py-1 text-xs"
                      data-testid={`word-version-label-input-${version.id}`}
                    />
                    <Button size="xs" disabled={busyThis} onClick={() => void handleSaveLabel(version.id)} data-testid={`word-version-label-save-${version.id}`}>{tr('保存', 'Save')}</Button>
                    <Button size="xs" variant="ghost" onClick={() => setLabelEditing(null)}>{tr('取消', 'Cancel')}</Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1">
                    {canDownload && (
                      <Button size="xs" variant="outline" onClick={() => void downloadSaved(wordApi.versionDownloadUrl(pid, version.id), `${title}-${version.id}.docx`)}>
                        {tr('下载此版本', 'Download')}
                      </Button>
                    )}
                    {canDownload && prevVersion && (
                      <Button size="xs" variant="outline" onClick={() => void loadDiffPair(prevVersion.id, version.id)} data-testid={`word-version-diff-${version.id}`}>
                        {tr('对比上版', 'Diff Prev')}
                      </Button>
                    )}
                    {canEdit && (
                      <Button size="xs" variant="outline" onClick={() => setLabelEditing({ id: version.id, text: version.label ?? '' })} data-testid={`word-version-tag-${version.id}`}>
                        <Tag aria-hidden /> {version.label ? tr('改标签', 'Edit Label') : tr('标里程碑', 'Add Label')}
                      </Button>
                    )}
                    {canEdit && (confirmRestoreId === version.id ? (
                      <>
                        <Button size="xs" variant="default" disabled={busyThis} onClick={() => void handleRestoreVersion(version.id)} data-testid={`word-version-restore-confirm-${version.id}`}>
                          <RotateCcw aria-hidden /> {busyThis ? tr('恢复中…', 'Restoring…') : tr('确认恢复', 'Confirm Restore')}
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setConfirmRestoreId(null)}>{tr('取消', 'Cancel')}</Button>
                      </>
                    ) : (
                      <Button size="xs" variant="outline" onClick={() => setConfirmRestoreId(version.id)} data-testid={`word-version-restore-${version.id}`}>
                        <RotateCcw aria-hidden /> {tr('恢复', 'Restore')}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {!state?.versions.length && <p className="text-xs text-fg-muted">{tr('暂无版本记录', 'No saved versions yet')}</p>}
        </aside>}
      </main>
      <Dialog
        open={diffOpen}
        onOpenChange={(open) => {
          setDiffOpen(open)
          if (!open) {
            diffSeqRef.current += 1
            setDiffPair({ base: '', target: '' })
          }
        }}
      >
        <DialogContent className="sm:max-w-4xl max-h-screen overflow-y-auto" data-testid="word-diff-dialog">
          <DialogHeader>
            <DialogTitle>{tr('Word 版本文本差异对比（.docx）', 'Word Version Text Diff (.docx)')}</DialogTitle>
          </DialogHeader>
          {state && state.versions.length >= 2 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1">
                <span>{tr('基准版本', 'Base')}</span>
                <select
                  value={diffPair.base}
                  onChange={(e) => void loadDiffPair(e.target.value, diffPair.target)}
                  className="rounded border border-border bg-app px-2 py-1 text-xs"
                  data-testid="word-diff-base-select"
                >
                  {state.versions.map((v, idx) => (
                    <option key={v.id} value={v.id}>
                      {tr(`版本 ${idx + 1}`, `Version ${idx + 1}`)}{v.label ? ` · ${v.label}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <span>→</span>
              <label className="flex items-center gap-1">
                <span>{tr('目标版本', 'Target')}</span>
                <select
                  value={diffPair.target}
                  onChange={(e) => void loadDiffPair(diffPair.base, e.target.value)}
                  className="rounded border border-border bg-app px-2 py-1 text-xs"
                  data-testid="word-diff-target-select"
                >
                  {state.versions.map((v, idx) => (
                    <option key={v.id} value={v.id}>
                      {tr(`版本 ${idx + 1}`, `Version ${idx + 1}`)}{v.label ? ` · ${v.label}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              {diffData && (
                <span className="ml-auto text-fg-muted">
                  {tr(
                    `新增 ${diffData.added} 段 · 删除 ${diffData.removed} 段${diffData.truncated ? '（仅展示前 3000 行）' : ''}`,
                    `+${diffData.added} added · -${diffData.removed} removed${diffData.truncated ? ' (first 3000 lines)' : ''}`,
                  )}
                </span>
              )}
            </div>
          )}
          {diffLoading && <p className="py-4 text-xs text-fg-muted">{tr('正在解析文档文本对比…', 'Parsing document text diff…')}</p>}
          {diffErr && <p className="py-2 text-xs text-danger-fg" role="alert">{diffErr}</p>}
          {!diffLoading && diffData && (
            diffData.unified_diff ? (
              <pre className="max-h-96 overflow-auto rounded border border-border bg-app p-2 font-mono text-xs leading-5" data-testid="word-diff-output">
                {diffData.unified_diff.split('\n').map((line, i) => {
                  const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'block bg-ok/10 text-ok'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'block bg-danger/10 text-danger'
                      : line.startsWith('@@')
                        ? 'block text-fg-muted font-medium'
                        : 'block text-fg'
                  return <code key={i} className={cls}>{line || ' '}</code>
                })}
              </pre>
            ) : (
              <p className="rounded border border-border bg-sunken p-3 text-xs text-fg-muted">{tr('两个版本段落与表格纯文本完全一致。', 'Plain text of paragraphs and tables is identical between the two versions.')}</p>
            )
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={figuresOpen} onOpenChange={setFiguresOpen}>
        <DialogContent className="sm:max-w-5xl max-h-screen overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tr('科研绘图与架构图工作台', 'Scientific Figures & Diagrams')}</DialogTitle>
          </DialogHeader>
          <Suspense fallback={<div className="p-6 text-center text-sm text-fg-muted">{tr('正在加载图表引擎…', 'Loading figure engine…')}</div>}>
            <ScientificFigures pid={pid} embedded />
          </Suspense>
        </DialogContent>
      </Dialog>
    </div>
  )
}
