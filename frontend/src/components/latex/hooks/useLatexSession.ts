import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { glossaryApi, type GlossaryEntry } from '@/lib/api/glossary'
import { latexApi, type LatexBuildInfo, type LatexBuildOutcome, type LatexFileInfo } from '@/lib/api/latex'
import { libraryApi } from '@/lib/api/library'
import { errorKind } from '@/lib/api/net'
import { tr } from '@/lib/i18n'
import { useStudio } from '@/store'
import type { CiteCandidate } from '../citeCompletions'
import { ProjectContentIndex } from '../editorSearch'
import { createDraftStore, type DraftStore } from '../latexDraft'
import { SaveBuildController, type ControllerSnapshot } from '../saveBuild'

export function errText(e: unknown): string {
  const anyErr = e as { message?: string; detail?: { message?: string } }
  return anyErr?.detail?.message || anyErr?.message || String(e)
}

export function shortId(buildId: string | undefined | null): string {
  return buildId ? buildId.slice(-6) : '—'
}

export function useLatexSession({
  pid,
  main,
  engine,
  canEdit,
  userScope,
  onFileLoaded,
}: {
  pid: string
  main: string
  engine: string
  canEdit: boolean
  userScope: string
  onFileLoaded?: (rel: string, content: string) => void
}) {
  const initialBuild = useRef<string | null>(null)
  const onFileLoadedRef = useRef(onFileLoaded)
  onFileLoadedRef.current = onFileLoaded
  const mainRef = useRef(main)
  mainRef.current = main
  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit
  const userScopeRef = useRef(userScope)
  userScopeRef.current = userScope
  const openSeqRef = useRef(0)
  const editEpochRef = useRef(0)

  const [files, setFiles] = useState<LatexFileInfo[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [fileLoading, setFileLoading] = useState(true)
  const [openTabs, setOpenTabs] = useState<string[]>(() => {
    try {
      const raw = window.sessionStorage.getItem(`paper-latex-tabs:${pid}`)
      const parsed = raw ? JSON.parse(raw) : null
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [loadErr, setLoadErr] = useState('')
  const [autoBuild, setAutoBuild] = useState(true)
  const [snap, setSnap] = useState<ControllerSnapshot | null>(null)
  const [outcome, setOutcome] = useState<LatexBuildOutcome | null>(null)
  const [builds, setBuilds] = useState<LatexBuildInfo[]>([])
  const [previewBuildId, setPreviewBuildId] = useState<string | null>(null)
  const [previewIsOld, setPreviewIsOld] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [draftProposal, setDraftProposal] = useState<{ path: string; content: string; savedAt: number } | null>(null)
  const [draftRestored, setDraftRestored] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [configStamp, setConfigStamp] = useState(0)
  const [indexStamp, setIndexStamp] = useState(0)
  const [libraryStamp, setLibraryStamp] = useState(0)
  const [glossaryStamp, setGlossaryStamp] = useState(0)
  const openTabsRef = useRef(openTabs)
  openTabsRef.current = openTabs
  const draftWriteTimer = useRef<number | undefined>(undefined)
  const pendingDraftRef = useRef<{ path: string; content: string; serverSha: string | null } | null>(null)

  const draftStore = useMemo((): DraftStore => {
    let storage: Storage | null = null
    try {
      storage = window.localStorage
    } catch {
      storage = null
    }
    return createDraftStore(storage)
  }, [])
  const storageOk = useMemo(() => draftStore.available(), [draftStore])

  const contentIndexRef = useRef<{ pid: string; index: ProjectContentIndex } | null>(null)
  if (!contentIndexRef.current || contentIndexRef.current.pid !== pid) {
    contentIndexRef.current = {
      pid,
      index: new ProjectContentIndex({
        list: () => latexApi.files(pid),
        read: (p: string) => latexApi.read(pid, p),
      }),
    }
  }
  const contentIndex = contentIndexRef.current.index

  const refreshIndex = useCallback(() => {
    contentIndex.invalidate()
    void contentIndex
      .ensure()
      .then(() => setIndexStamp((n) => n + 1))
      .catch(() => {
        /* 索引失败静默：搜索/补全降级为空，不影响编辑 */
      })
  }, [contentIndex])

  const citeDataRef = useRef<{ cites: CiteCandidate[] }>({ cites: [] })
  const glossaryRef = useRef<GlossaryEntry[]>([])
  const reloadFiles = useCallback(async (): Promise<LatexFileInfo[] | null> => {
    try {
      const next = (await latexApi.files(pid)).files
      setFiles(next)
      return next
    } catch {
      /* 刷新失败保旧列表 */
      return null
    }
  }, [pid])
  const onLibraryChanged = useCallback(() => {
    refreshIndex()
    setLibraryStamp((t) => t + 1)
    void reloadFiles()
  }, [refreshIndex, reloadFiles])
  const onGlossaryChanged = useCallback(() => {
    setGlossaryStamp((t) => t + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    glossaryApi
      .list(pid)
      .then((r) => {
        if (!cancelled) glossaryRef.current = r.entries
      })
      .catch(() => {
        /* 术语表不可用时静默降级 */
      })
    return () => {
      cancelled = true
    }
  }, [pid, glossaryStamp])

  useEffect(() => {
    let cancelled = false
    libraryApi
      .get(pid)
      .then((r) => {
        if (!cancelled) citeDataRef.current = { cites: r.entries }
      })
      .catch(() => {
        /* 文献库不可用时补全为空 */
      })
    return () => {
      cancelled = true
    }
  }, [pid, libraryStamp])

  useEffect(() => {
    refreshIndex()
  }, [refreshIndex, pid])

  const refreshBuilds = useCallback(async () => {
    try {
      const reply = await latexApi.builds(pid)
      setBuilds(reply.builds)
      return reply
    } catch {
      return null
    }
  }, [pid])

  const ctrlRef = useRef<SaveBuildController | null>(null)
  if (!ctrlRef.current) {
    ctrlRef.current = new SaveBuildController(
      {
        save: (path, content, base) => latexApi.save(pid, path, content, base ?? undefined),
        reload: (path) => latexApi.read(pid, path),
        build: async (eng) => {
          const out: LatexBuildOutcome = await latexApi.build(pid, eng)
          setOutcome(out)
          return { buildId: out.build_id, status: out.status, durationMs: out.duration_ms }
        },
        cancelBuild: () => latexApi.cancelBuild(pid),
        isCancelNoOp: (e) => {
          const anyErr = e as { status?: number; response?: { status?: number } }
          return errorKind(e) === 'job_busy' || anyErr?.status === 409 || anyErr?.response?.status === 409
        },
        isConflict: (e) => errorKind(e) === 'stale',
        isForbidden: (e) => {
          const anyErr = e as { status?: number; response?: { status?: number } }
          return anyErr?.status === 403 || anyErr?.response?.status === 403
        },
        message: errText,
        schedule: (fn, ms) => {
          const t = window.setTimeout(fn, ms)
          return () => window.clearTimeout(t)
        },
        onBuildResult: (res) => {
          if (res.status === 'ok') {
            setPreviewBuildId(res.buildId)
            setPreviewIsOld(false)
            void refreshBuilds()
          } else {
            void refreshBuilds().then((reply) => {
              if (reply) {
                setPreviewBuildId(reply.latest_ok_build_id ?? null)
                setPreviewIsOld(!!reply.latest_ok_build_id)
              }
            })
          }
        },
      },
      {
        onSaved: (path, _sha, contentAtSend, isActive) => {
          const scope = userScopeRef.current
          if (isActive) {
            if (ctrl.getContent() === contentAtSend) {
              draftStore.removeDraft(scope, pid, path)
            }
          } else {
            const existing = draftStore.loadDraft(scope, pid, path)
            if (existing && existing.content === contentAtSend) {
              draftStore.removeDraft(scope, pid, path)
            }
          }
          if (contentIndex.updateFile(path, contentAtSend)) {
            setIndexStamp((n) => n + 1)
          } else {
            refreshIndex()
          }
          if (path.toLowerCase().endsWith('.bib')) {
            setLibraryStamp((t) => t + 1)
          }
        },
        onSaveError: (path, contentAtSend, baseSha) => {
          const scope = userScopeRef.current
          const existing = draftStore.loadDraft(scope, pid, path)
          // 若当前仍是该文件则以最新本地内容落盘（覆盖防抖延迟）；否则至少保留失败时的草稿
          if (ctrl.getPath() === path) {
            draftStore.saveDraft(scope, pid, path, ctrl.getContent(), baseSha)
          } else if (!existing) {
            draftStore.saveDraft(scope, pid, path, contentAtSend, baseSha)
          }
        },
      },
      engine,
    )
  }
  const ctrl = ctrlRef.current

  const flushCurrentDraft = useCallback(() => {
    if (draftWriteTimer.current) {
      window.clearTimeout(draftWriteTimer.current)
      draftWriteTimer.current = undefined
    }
    const scope = userScopeRef.current
    const curPath = ctrl.getPath()
    const curSnap = ctrl.snapshot()
    if (curPath && (curSnap.dirty || curSnap.conflict)) {
      draftStore.saveDraft(scope, pid, curPath, ctrl.getContent(), curSnap.savedSha)
      pendingDraftRef.current = null
      return
    }
    const pending = pendingDraftRef.current
    if (pending) {
      draftStore.saveDraft(scope, pid, pending.path, pending.content, pending.serverSha)
      pendingDraftRef.current = null
    }
  }, [ctrl, draftStore, pid])

  const flushCurrentDraftRef = useRef(flushCurrentDraft)
  flushCurrentDraftRef.current = flushCurrentDraft

  useEffect(() => {
    const orig = ctrl.edit.bind(ctrl)
    ctrl.edit = (content: string) => {
      const p = ctrl.getPath()
      if (!p) return
      const baseSha = ctrl.snapshot().savedSha
      editEpochRef.current += 1
      draftStore.markEdited(userScope, pid, p)
      orig(content)
      pendingDraftRef.current = { path: p, content, serverSha: baseSha }
      if (draftWriteTimer.current) window.clearTimeout(draftWriteTimer.current)
      draftWriteTimer.current = window.setTimeout(() => {
        draftWriteTimer.current = undefined
        const snapDraft = pendingDraftRef.current
        if (snapDraft && snapDraft.path === p) {
          draftStore.saveDraft(userScope, pid, snapDraft.path, snapDraft.content, snapDraft.serverSha)
          pendingDraftRef.current = null
        }
      }, 600)
    }
    return () => {
      // 清理定时器前必须先冲刷未落盘草稿（防止 <600ms 窗口内切用户/卸载丢稿）
      flushCurrentDraftRef.current()
      ctrl.edit = orig
      if (draftWriteTimer.current) {
        window.clearTimeout(draftWriteTimer.current)
        draftWriteTimer.current = undefined
      }
    }
  }, [ctrl, draftStore, pid, userScope])

  useEffect(() => ctrl.subscribe(setSnap), [ctrl])

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (ctrl.isDirty()) e.preventDefault()
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [ctrl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!canEdit || !ctrl.getPath()) return
        const s = ctrl.snapshot()
        if (s.dirty && !s.saving && !s.conflict) ctrl.saveNow()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctrl, canEdit])

  useEffect(() => ctrl.setEngine(engine), [ctrl, engine])
  useEffect(() => {
    return () => {
      flushCurrentDraftRef.current()
      if (ctrl.isDirty() && canEditRef.current) {
        const s = ctrl.snapshot()
        if (!s.conflict && !s.permLost) {
          void ctrl.saveNow()
        }
      }
      ctrl.dispose()
    }
  }, [ctrl])

  const checkDraftAfterOpen = useCallback(
    (rel: string, serverContent: string, cancelled: () => boolean) => {
      const draft = draftStore.loadDraft(userScope, pid, rel)
      if (cancelled()) return
      if (!draft) {
        setDraftProposal(null)
        return
      }
      if (draft.content === serverContent) {
        draftStore.removeDraft(userScope, pid, rel)
        setDraftProposal(null)
      } else {
        setDraftProposal({ path: rel, content: draft.content, savedAt: draft.savedAt })
      }
    },
    [draftStore, pid, userScope],
  )

  const trackTab = useCallback(
    (rel: string) => {
      setOpenTabs((prev) => {
        const next = prev.includes(rel) ? prev : [...prev, rel]
        try {
          window.sessionStorage.setItem(`paper-latex-tabs:${pid}`, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
    },
    [pid],
  )

  const checkDraftRef = useRef(checkDraftAfterOpen)
  checkDraftRef.current = checkDraftAfterOpen

  const clearActive = useCallback(() => {
    openSeqRef.current += 1
    if (draftWriteTimer.current) {
      window.clearTimeout(draftWriteTimer.current)
      draftWriteTimer.current = undefined
      pendingDraftRef.current = null
    }
    ctrl.clear()
    setActive(null)
    setDraftProposal(null)
    setDraftRestored(false)
    setFileLoading(false)
    setReloadTick((t) => t + 1)
  }, [ctrl])

  const openFile = useCallback(
    async (rel: string, opts?: { force?: boolean; discardDraft?: boolean }): Promise<boolean> => {
      const curPath = ctrl.getPath()
      // 跨文件切换（或非显式丢弃的重载）：立刻同步冲刷当前文件未保存草稿，避免防抖窗口内跳走丢稿
      if (!opts?.discardDraft && curPath && (curPath !== rel || !opts?.force)) {
        flushCurrentDraft()
      } else if (draftWriteTimer.current) {
        window.clearTimeout(draftWriteTimer.current)
        draftWriteTimer.current = undefined
        pendingDraftRef.current = null
      }
      // 跨文件切换前先同步保存当前脏文件（避免切到别的文件后编译/导出/Git 推送用到旧磁盘文件）
      if (!opts?.discardDraft && curPath && curPath !== rel && canEditRef.current) {
        const curSnap = ctrl.snapshot()
        if (curSnap.dirty && !curSnap.conflict) {
          const saved = await ctrl.saveNow()
          if (!saved) return false
        }
      }
      const seq = ++openSeqRef.current
      const startEditEpoch = editEpochRef.current
      setFileLoading(true)
      try {
        const read = await latexApi.read(pid, rel)
        // 丢弃过期或期间用户已编辑的迟到响应，避免覆盖用户输入
        if (seq !== openSeqRef.current) return false
        if (editEpochRef.current !== startEditEpoch) return false
        if (!opts?.force && ctrl.getPath() === rel && ctrl.isDirty()) return true
        ctrl.open(rel, read.content, read.sha)
        onFileLoadedRef.current?.(rel, read.content)
        setActive(rel)
        trackTab(rel)
        setReloadTick((t) => t + 1)
        setDraftRestored(false)
        checkDraftRef.current(rel, read.content, () => seq !== openSeqRef.current)
        return true
      } catch (e) {
        if (seq === openSeqRef.current) setLoadErr(errText(e))
        return false
      } finally {
        if (seq === openSeqRef.current) setFileLoading(false)
      }
    },
    [pid, ctrl, trackTab, flushCurrentDraft],
  )

  const switchFile = useCallback(
    (rel: string) => {
      if (rel === active) return
      void openFile(rel)
    },
    [active, openFile],
  )

  useEffect(() => {
    if (!files.length) return
    const valid = new Set(files.filter((f) => f.editable).map((f) => f.path))
    setOpenTabs((prev) => {
      const next = prev.filter((p) => valid.has(p))
      if (next.length === prev.length) return prev
      try {
        window.sessionStorage.setItem(`paper-latex-tabs:${pid}`, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      return next
    })
  }, [files, pid])

  const closeTab = useCallback(
    (rel: string) => {
      if (rel === active && ctrl.isDirty()) {
        flushCurrentDraft()
      }
      const prev = openTabsRef.current
      const idx = prev.indexOf(rel)
      const next = prev.filter((x) => x !== rel)
      setOpenTabs(next)
      try {
        window.sessionStorage.setItem(`paper-latex-tabs:${pid}`, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      if (rel === active) {
        if (next.length > 0) {
          const fallback = next[Math.min(Math.max(0, idx), next.length - 1)]
          void openFile(fallback)
        } else {
          clearActive()
        }
      }
    },
    [active, clearActive, ctrl, flushCurrentDraft, openFile, pid],
  )

  const handleHistoryRestore = useCallback(
    async (sha: string): Promise<string | null> => {
      if (ctrl.isDirty() && !window.confirm(tr('当前有未保存的修改，恢复将丢弃这些修改。继续？', 'You have unsaved changes that will be discarded on restore. Continue?'))) return null
      const r = await latexApi.restoreVersion(pid, sha)
      refreshIndex()
      const reply = await latexApi.files(pid)
      setFiles(reply.files)
      const cur = ctrl.getPath()
      const target =
        (cur ? reply.files.find((f) => f.path === cur && f.editable) : null) ??
        reply.files.find((f) => f.path === main && f.editable) ??
        reply.files.find((f) => f.editable)
      if (target) await openFile(target.path, { force: true, discardDraft: true })
      else setActive(null)
      void refreshBuilds()
      const deletedNote = r.deleted.length ? tr(`，删除 ${r.deleted.length} 个多余文件`, `, removed ${r.deleted.length} extra file(s)`) : ''
      return tr(
        `已恢复 ${r.written} 个文件${deletedNote}${r.changed ? '' : '（与当前内容一致，无变化）'}`,
        `Restored ${r.written} file(s)${deletedNote}${r.changed ? '' : ' (identical to current content)'}`,
      )
    },
    [pid, ctrl, main, refreshIndex, refreshBuilds, openFile],
  )

  useEffect(() => {
    let cancelled = false
    const seq = ++openSeqRef.current
    const startEditEpoch = editEpochRef.current
    setFileLoading(true)
    void (async () => {
      try {
        const reply = await latexApi.files(pid)
        if (cancelled || seq !== openSeqRef.current) return
        setFiles(reply.files)
        const targetMain = mainRef.current
        const first = reply.files.find((f) => f.path === targetMain && f.editable) ?? reply.files.find((f) => f.editable)
        if (first) {
          const read = await latexApi.read(pid, first.path)
          if (cancelled || seq !== openSeqRef.current) return
          // 防止迟到的首次文件响应覆盖用户已切换或已修改的缓冲区
          if (editEpochRef.current !== startEditEpoch || ctrl.isDirty() || ctrl.getPath() !== null) return
          ctrl.open(first.path, read.content, read.sha)
          onFileLoadedRef.current?.(first.path, read.content)
          setActive(first.path)
          trackTab(first.path)
          setReloadTick((t) => t + 1)
          setFileLoading(false)
          checkDraftRef.current(first.path, read.content, () => cancelled || seq !== openSeqRef.current)
        } else {
          setFileLoading(false)
        }
        const buildsReply = await refreshBuilds()
        if (!cancelled && buildsReply) {
          if (buildsReply.latest_ok_build_id) {
            setPreviewBuildId(buildsReply.latest_ok_build_id)
            setPreviewIsOld(!!buildsReply.builds.length && buildsReply.builds[0].status !== 'ok')
          }
          if (
            first &&
            !buildsReply.builds.length &&
            initialBuild.current !== pid &&
            canEditRef.current &&
            !draftStore.loadDraft(userScopeRef.current, pid, first.path)
          ) {
            initialBuild.current = pid
            ctrl.buildNow()
          }
        }
      } catch (e) {
        if (!cancelled && seq === openSeqRef.current) setLoadErr(errText(e))
      } finally {
        if (!cancelled && seq === openSeqRef.current) setFileLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, refreshBuilds, ctrl])

  const applyBuildSettings = useCallback(
    async (nextMain: string, nextEngine: string): Promise<void> => {
      if (!canEdit || settingsBusy) return
      setSettingsBusy(true)
      try {
        await latexApi.updateBuildSettings(pid, nextMain, nextEngine)
        setConfigStamp(Date.now())
        setSettingsOpen(false)
        useStudio.setState((st) => ({
          project:
            st.project && st.project.id === pid
              ? { ...st.project, settings: { ...st.project.settings, latex: { main: nextMain, engine: nextEngine } } }
              : st.project,
        }))
        setPreviewIsOld(true)
      } finally {
        setSettingsBusy(false)
      }
    },
    [canEdit, settingsBusy, pid],
  )

  const onPulled = useCallback(() => {
    void (async () => {
      refreshIndex()
      try {
        const reply = await latexApi.files(pid)
        setFiles(reply.files)
        const cur = ctrl.getPath()
        const target =
          (cur ? reply.files.find((f) => f.path === cur && f.editable) : null) ??
          reply.files.find((f) => f.path === main && f.editable) ??
          reply.files.find((f) => f.editable)
        if (target) await openFile(target.path, { force: true, discardDraft: true })
        else clearActive()
        void refreshBuilds()
      } catch {
        /* 文件清单刷新失败不阻断（下次打开重取） */
      }
    })()
  }, [pid, ctrl, main, openFile, clearActive, refreshIndex, refreshBuilds])

  const saveBeforeAction = useCallback(async (): Promise<boolean> => {
    if (!ctrl.isDirty() || !canEditRef.current) return true
    flushCurrentDraft()
    if (ctrl.snapshot().conflict) return false
    return ctrl.saveNow()
  }, [ctrl, flushCurrentDraft])

  const toggleAutoBuild = useCallback(() => {
    setAutoBuild((v) => {
      ctrl.setAutoBuild(!v)
      return !v
    })
  }, [ctrl])

  const restoreDraftProposal = useCallback(() => {
    if (!draftProposal) return
    openSeqRef.current += 1
    editEpochRef.current += 1
    ctrl.restoreDraft(draftProposal.content)
    setDraftRestored(true)
    setDraftProposal(null)
    setFileLoading(false)
    setReloadTick((t) => t + 1)
  }, [ctrl, draftProposal])

  const discardDraftProposal = useCallback(() => {
    if (!draftProposal) return
    draftStore.markDiscarded(userScope, pid, draftProposal.path)
    draftStore.removeDraft(userScope, pid, draftProposal.path)
    setDraftProposal(null)
  }, [draftStore, draftProposal, pid, userScope])

  const dropRestoredDraft = useCallback(() => {
    const path = ctrl.getPath()
    if (!path) return
    draftStore.markDiscarded(userScope, pid, path)
    setDraftRestored(false)
    void openFile(path, { force: true, discardDraft: true })
  }, [ctrl, draftStore, openFile, pid, userScope])

  const reloadConflictFile = useCallback(async () => {
    const fresh = await ctrl.resolveReload()
    if (fresh && active) {
      draftStore.markDiscarded(userScope, pid, active)
      await openFile(active, { force: true, discardDraft: true })
    }
  }, [active, ctrl, draftStore, openFile, pid, userScope])

  const applyMergedConflict = useCallback(
    (targetFile: string, mergedContent: string, newSha: string) => {
      if (!targetFile || ctrl.getPath() !== targetFile) return
      openSeqRef.current += 1
      ctrl.open(targetFile, mergedContent, newSha)
      draftStore.removeDraft(userScope, pid, targetFile)
      setDraftRestored(false)
      setFileLoading(false)
      setReloadTick((t) => t + 1)
      refreshIndex()
    },
    [ctrl, draftStore, pid, refreshIndex, userScope],
  )

  // 当显式保存成功（draftPaused 解除），草稿恢复状态自然失效
  const effectiveDraftRestored = Boolean(draftRestored && !(snap && !snap.draftPaused && !snap.dirty && !snap.saving))

  return {
    ctrl,
    files,
    active,
    fileLoading,
    openTabs,
    loadErr,
    setLoadErr,
    autoBuild,
    toggleAutoBuild,
    snap,
    outcome,
    setOutcome,
    builds,
    previewBuildId,
    setPreviewBuildId,
    previewIsOld,
    setPreviewIsOld,
    reloadTick,
    draftProposal,
    draftRestored: effectiveDraftRestored,
    draftStore,
    storageOk,
    settingsOpen,
    setSettingsOpen,
    configStamp,
    indexStamp,
    contentIndex,
    citeDataRef,
    glossaryRef,
    refreshIndex,
    refreshBuilds,
    onLibraryChanged,
    onGlossaryChanged,
    openFile,
    clearActive,
    switchFile,
    closeTab,
    handleHistoryRestore,
    reloadFiles,
    applyBuildSettings,
    onPulled,
    saveBeforeAction,
    restoreDraftProposal,
    discardDraftProposal,
    dropRestoredDraft,
    reloadConflictFile,
    applyMergedConflict,
  }
}
