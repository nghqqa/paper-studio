import { useCallback, useEffect, useRef, useState } from 'react'
import { latexApi, type LatexFileInfo } from '@/lib/api/latex'
import { tr } from '@/lib/i18n'
import type { DraftStore } from '../latexDraft'
import type { SaveBuildController } from '../saveBuild'
import { errText } from './useLatexSession'

const MEDIA_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|eps|tiff?)$/i

export interface MediaFileActionDialogState {
  mode: 'rename' | 'delete'
  rel: string
  newPath: string
  updateReferences: boolean
  references: { file: string; line: number; match: string }[]
  loadingRefs: boolean
  busy: boolean
}

export function useLatexFileOps({
  pid,
  active,
  files,
  ctrl,
  draftStore,
  userScope,
  openFile,
  clearActive,
  switchFile,
  reloadFiles,
  refreshIndex,
  onUploadedZip,
  onBeforeRename,
}: {
  pid: string
  active: string | null
  files: LatexFileInfo[]
  ctrl?: SaveBuildController
  draftStore?: DraftStore
  userScope?: string
  openFile: (rel: string, opts?: { force?: boolean; discardDraft?: boolean }) => Promise<unknown>
  clearActive?: () => void
  switchFile: (rel: string) => void
  reloadFiles: () => Promise<LatexFileInfo[] | null | void>
  refreshIndex: () => void
  onUploadedZip?: () => void
  onBeforeRename?: (rel: string) => Promise<boolean>
}) {
  const [panelNote, setPanelNote] = useState('')
  const [mediaDialog, setMediaDialog] = useState<MediaFileActionDialogState | null>(null)
  const uploadRef = useRef<HTMLInputElement | null>(null)
  const zipRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!panelNote) return
    const t = window.setTimeout(() => setPanelNote(''), 8000)
    return () => window.clearTimeout(t)
  }, [panelNote])

  const activeDir = active && active.includes('/') ? active.slice(0, active.lastIndexOf('/')) : ''

  const onNewFile = useCallback(async () => {
    const raw = window.prompt(tr('新建文件：输入 ZIP 内相对路径（如 sections/method.tex）', 'New file: enter relative path (e.g., sections/method.tex)'))
    if (!raw) return
    const rel = raw.trim().replace(/^\.\//, '').replace(/^\/+/, '')
    if (!rel) return
    try {
      await latexApi.createFile(pid, rel)
      await reloadFiles()
      refreshIndex()
      setPanelNote(tr(`已创建 ${rel}`, `Created ${rel}`))
      void switchFile(rel)
    } catch (e) {
      setPanelNote(tr(`新建失败：${errText(e)}`, `Create failed: ${errText(e)}`))
    }
  }, [pid, reloadFiles, switchFile, refreshIndex])

  const onUploadFiles = useCallback(
    async (list: FileList) => {
      const failures: string[] = []
      let ok = 0
      for (const f of Array.from(list)) {
        const rel = activeDir ? `${activeDir}/${f.name}` : f.name
        try {
          await latexApi.uploadFile(pid, rel, f)
          ok += 1
        } catch (e) {
          failures.push(tr(`${rel}（${errText(e)}）`, `${rel} (${errText(e)})`))
        }
      }
      await reloadFiles()
      refreshIndex()
      setPanelNote(
        tr(
          `已上传 ${ok} 个文件${failures.length ? `；失败 ${failures.length} 个：${failures.join('；')}` : ''}`,
          `Uploaded ${ok} file(s)${failures.length ? `; ${failures.length} failed: ${failures.join('; ')}` : ''}`,
        ),
      )
    },
    [activeDir, pid, reloadFiles, refreshIndex],
  )

  const onUploadZip = useCallback(
    async (f: File) => {
      try {
        const r = await latexApi.uploadZipMerge(pid, f)
        const parts = [tr(`新增 ${r.added.length} 个文件`, `Added ${r.added.length} file(s)`)]
        if (r.skipped_existing.length) parts.push(tr(`跳过已存在 ${r.skipped_existing.length} 个`, `skipped ${r.skipped_existing.length} existing`))
        if (r.skipped_rejected.length) parts.push(tr(`忽略不支持 ${r.skipped_rejected.length} 个`, `ignored ${r.skipped_rejected.length} unsupported`))
        setPanelNote(parts.join(tr('；', '; ')))
        onUploadedZip?.()
        await reloadFiles()
        refreshIndex()
      } catch (e) {
        setPanelNote(tr(`ZIP 合并失败：${errText(e)}`, `ZIP merge failed: ${errText(e)}`))
      }
    },
    [pid, reloadFiles, refreshIndex, onUploadedZip],
  )

  const executeRename = useCallback(
    async (rel: string, newPath: string, updateReferences = false) => {
      try {
        if (onBeforeRename) {
          const flushed = await onBeforeRename(rel)
          if (!flushed) {
            setPanelNote(tr('重命名已取消：当前文件实时协同刷盘失败', 'Rename canceled: failed to flush collaborative edits'))
            return false
          }
        }
        if (active === rel && ctrl?.isDirty()) {
          if (ctrl.snapshot().conflict) {
            setPanelNote(tr('重命名已取消：当前文件存在冲突，请先解决冲突', 'Rename canceled: resolve conflict first'))
            return false
          }
          const saved = await ctrl.saveNow()
          if (!saved) {
            setPanelNote(tr('重命名已取消：当前文件保存失败', 'Rename canceled: failed to save current file'))
            return false
          }
        }
        const r = await latexApi.renameFile(pid, rel, newPath, updateReferences ? { updateReferences: true } : undefined)
        if (draftStore && userScope && r.path !== rel) {
          if (active === rel) {
            draftStore.removeDraft(userScope, pid, rel)
          } else {
            const oldDraft = draftStore.loadDraft(userScope, pid, rel)
            if (oldDraft) {
              draftStore.saveDraft(userScope, pid, r.path, oldDraft.content, oldDraft.serverSha)
              draftStore.removeDraft(userScope, pid, rel)
            }
          }
        }
        await reloadFiles()
        refreshIndex()
        const refNote =
          r.updated_references && r.updated_references.length > 0
            ? tr(`（已同步更新 ${r.updated_references.length} 个 .tex 引用）`, ` (updated ${r.updated_references.length} .tex file(s))`)
            : ''
        setPanelNote(
          tr(
            `已重命名为 ${r.path}${r.main_updated ? '（编译主文件已同步更新）' : ''}${refNote}`,
            `Renamed to ${r.path}${r.main_updated ? ' (main file updated)' : ''}${refNote}`,
          ),
        )
        if (active === rel) await openFile(r.path, { force: true, discardDraft: true })
        else if (active && r.updated_references?.includes(active)) await openFile(active, { force: true, discardDraft: true })
        return true
      } catch (e) {
        setPanelNote(tr(`重命名失败：${errText(e)}`, `Rename failed: ${errText(e)}`))
        return false
      }
    },
    [pid, active, ctrl, draftStore, userScope, reloadFiles, openFile, refreshIndex, onBeforeRename],
  )

  const onRenameFile = useCallback(
    async (rel: string) => {
      if (MEDIA_EXT_RE.test(rel)) {
        setMediaDialog({
          mode: 'rename',
          rel,
          newPath: rel,
          updateReferences: true,
          references: [],
          loadingRefs: true,
          busy: false,
        })
        try {
          const res = await latexApi.fileReferences(pid, rel)
          setMediaDialog((cur) => (cur && cur.rel === rel ? { ...cur, references: res.references, loadingRefs: false } : cur))
        } catch {
          setMediaDialog((cur) => (cur && cur.rel === rel ? { ...cur, loadingRefs: false } : cur))
        }
        return
      }
      const raw = window.prompt(
        tr(`重命名/移动文件\n当前：${rel}\n输入新路径（含目录）：`, `Rename / Move file\nCurrent: ${rel}\nEnter new path (with directory):`),
        rel,
      )
      if (!raw || raw.trim() === rel) return
      const newPath = raw.trim().replace(/^\.\//, '').replace(/^\/+/, '')
      if (!newPath) return
      await executeRename(rel, newPath, false)
    },
    [pid, executeRename],
  )

  const executeDelete = useCallback(
    async (rel: string) => {
      try {
        await latexApi.deleteFile(pid, rel)
        if (draftStore && userScope) {
          draftStore.markDiscarded(userScope, pid, rel)
          draftStore.removeDraft(userScope, pid, rel)
        }
        const refreshed = await reloadFiles()
        refreshIndex()
        setPanelNote(tr(`已删除 ${rel}`, `Deleted ${rel}`))
        if (active === rel) {
          const list = Array.isArray(refreshed) ? refreshed : files
          const next = list.find((f) => f.editable && f.path !== rel)
          if (next) await openFile(next.path, { force: true, discardDraft: true })
          else clearActive?.()
        }
        return true
      } catch (e) {
        setPanelNote(tr(`删除失败：${errText(e)}`, `Delete failed: ${errText(e)}`))
        return false
      }
    },
    [pid, active, files, draftStore, userScope, reloadFiles, openFile, clearActive, refreshIndex],
  )

  const onDeleteFile = useCallback(
    async (rel: string) => {
      if (MEDIA_EXT_RE.test(rel)) {
        setMediaDialog({
          mode: 'delete',
          rel,
          newPath: rel,
          updateReferences: false,
          references: [],
          loadingRefs: true,
          busy: false,
        })
        try {
          const res = await latexApi.fileReferences(pid, rel)
          setMediaDialog((cur) => (cur && cur.rel === rel ? { ...cur, references: res.references, loadingRefs: false } : cur))
        } catch {
          setMediaDialog((cur) => (cur && cur.rel === rel ? { ...cur, loadingRefs: false } : cur))
        }
        return
      }
      if (
        !window.confirm(
          tr(
            `删除文件「${rel}」？\n此操作不可恢复（不影响已构建的 PDF 与提案历史）。`,
            `Delete "${rel}"?\nThis cannot be undone (built PDFs and proposal history are preserved).`,
          ),
        )
      ) {
        return
      }
      await executeDelete(rel)
    },
    [pid, executeDelete],
  )

  const confirmMediaDialog = useCallback(async () => {
    if (!mediaDialog || mediaDialog.busy) return
    setMediaDialog((cur) => (cur ? { ...cur, busy: true } : cur))
    if (mediaDialog.mode === 'rename') {
      const next = mediaDialog.newPath.trim().replace(/^\.\//, '').replace(/^\/+/, '')
      if (!next || next === mediaDialog.rel) {
        setMediaDialog(null)
        return
      }
      await executeRename(mediaDialog.rel, next, mediaDialog.updateReferences)
      setMediaDialog(null)
    } else {
      await executeDelete(mediaDialog.rel)
      setMediaDialog(null)
    }
  }, [mediaDialog, executeRename, executeDelete])

  return {
    panelNote,
    mediaDialog,
    setMediaDialog,
    confirmMediaDialog,
    uploadRef,
    zipRef,
    onNewFile,
    onUploadFiles,
    onUploadZip,
    onRenameFile,
    onDeleteFile,
  }
}
