import { useState } from 'react'
import { Archive, ArchiveRestore, Copy, LogOut, MoreHorizontal, Trash2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown'
import { MenuContent, MenuRow, MenuSeparator } from '@/components/ui/menu-bits'
import { archiveApi } from '@/lib/api/archive'
import { useI18n } from '@/lib/i18n'
import type { ProjectSummary } from '@/lib/types'
import { FOCUS_RING, cn, touchHit } from '@/lib/utils'
import { useStudio } from '@/store'

/** 行尾 ⋯：复制项目 / 归档 / 回收站 / 恢复 / 永久删除（owner）/ 退出（非 owner）。 */
export function RowActions({ row, canEdit, touch, iconStates }: { row: ProjectSummary; canEdit: boolean; touch?: boolean; iconStates?: boolean }) {
  const { tr } = useI18n()
  const setListState = useStudio((s) => s.setListState)
  const deleteProject = useStudio((s) => s.deleteProject)
  const leaveProject = useStudio((s) => s.leaveProject)
  const loadDashboard = useStudio((s) => s.loadDashboard)
  const toast = useStudio((s) => s.toast)
  const authOff = useStudio((s) => s.authStatus === 'off')
  const [confirmDel, setConfirmDel] = useState(false)
  const [delBusy, setDelBusy] = useState(false)
  const [cloneBusy, setCloneBusy] = useState(false)
  const state = row.list_state ?? 'active'
  const isOwner = authOff || row.my_role === 'owner'
  const canClone = state !== 'trashed'
  const hasMenuItems = canClone || !isOwner || !iconStates
  if (!hasMenuItems) return null

  const handleClone = async () => {
    if (cloneBusy) return
    setCloneBusy(true)
    try {
      const res = await archiveApi.cloneProject(row.id)
      await loadDashboard()
      toast(tr(`已复制为「${res.project.title}」`, `Cloned as "${res.project.title}"`), 'success')
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('复制项目失败', 'Failed to clone paper'), 'error')
    } finally {
      setCloneBusy(false)
    }
  }
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'inline-flex size-sm-control items-center justify-center rounded-sm text-fg-muted hover:bg-hover hover:text-fg-strong data-[state=open]:bg-active',
              touch ? touchHit : 'max-lg:size-touch',
              FOCUS_RING,
            )}
            aria-label={tr(`${row.title || row.id} 的更多操作`, `More actions for ${row.title || row.id}`)}
            title={tr('更多操作', 'More actions')}
            data-testid={`row-actions-${row.id}`}
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <MenuContent align="end" className="min-w-[200px]">
          {canClone && (
            <MenuRow
              icon={<Copy />}
              disabled={cloneBusy}
              onSelect={() => void handleClone()}
              data-testid={`row-clone-${row.id}`}
            >
              {cloneBusy ? tr('复制中…', 'Cloning…') : tr('复制项目', 'Clone Paper')}
            </MenuRow>
          )}
          {state === 'active' && !iconStates && (
            <>
              <MenuRow icon={<Archive />} disabled={!canEdit} onSelect={() => void setListState(row.id, 'archived')}>{tr('归档', 'Archive')}</MenuRow>
              <MenuRow icon={<Trash2 />} disabled={!canEdit} onSelect={() => void setListState(row.id, 'trashed')}>{tr('移到回收站', 'Move to Trash')}</MenuRow>
            </>
          )}
          {state === 'archived' && !iconStates && (
            <MenuRow icon={<ArchiveRestore />} disabled={!canEdit} onSelect={() => void setListState(row.id, 'active')}>{tr('取消归档', 'Unarchive')}</MenuRow>
          )}
          {state === 'trashed' && !iconStates && (
            <>
              <MenuRow icon={<Undo2 />} disabled={!canEdit} onSelect={() => void setListState(row.id, 'active')}>{tr('恢复', 'Restore')}</MenuRow>
              {isOwner && (
                <>
                  <MenuSeparator />
                  <MenuRow icon={<Trash2 />} className="text-danger-fg" disabled={!canEdit} onSelect={() => setConfirmDel(true)}>
                    {tr('永久删除…', 'Delete Permanently…')}
                  </MenuRow>
                </>
              )}
            </>
          )}
          {!isOwner && (
            <>
              {!iconStates && <MenuSeparator />}
              <MenuRow icon={<LogOut />} onSelect={() => void leaveProject(row.id)}>{tr('退出此项目', 'Leave Paper')}</MenuRow>
            </>
          )}
        </MenuContent>
      </DropdownMenu>
      <Dialog open={confirmDel} onOpenChange={(o) => { if (!delBusy) setConfirmDel(o) }}>
        <DialogContent size="sm" data-testid={`case-delete-dialog-${row.id}`}>
          <DialogHeader>
            <DialogTitle>{tr('永久删除项目', 'Delete Paper Permanently')}</DialogTitle>
            <DialogDescription>
              {tr(
                `「${row.title || row.id}」及其中全部文件、历史与批注将从服务器删除，不可恢复。`,
                `"${row.title || row.id}" and all of its files, history, and comments will be permanently deleted from the server.`,
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDel(false)}>{tr('取消', 'Cancel')}</Button>
            <Button
              variant="danger"
              disabled={delBusy}
              data-testid={`case-delete-confirm-${row.id}`}
              onClick={async () => {
                if (delBusy) return
                setDelBusy(true)
                const ok = await deleteProject(row.id)
                setDelBusy(false)
                if (ok) setConfirmDel(false)
              }}
            >
              {tr('永久删除', 'Delete Permanently')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
