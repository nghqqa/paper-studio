import { useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, CircleAlert } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DiscardDialog } from '@/components/ui/discard-dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useIsDesktop } from '@/hooks/useMisc'
import { useBeforeUnload } from '@/hooks/useBeforeUnload'
import { useI18n } from '@/lib/i18n'
import { GUEST_NAME_MAX, PUBLIC_CONFIRM_NOTE_MAX } from '@/types/public-share'

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  version: number
  guestName: string
  ownerLabel?: string
  isPaper?: boolean
  onGuestName: (name: string) => void
  onConfirm: (note?: string) => Promise<boolean>
  lastError?: string | null
}

/**
 * 「确认定稿」对话框（21 §4.5；S9）：确认对象 vN、姓名（一次填）、可选备注；成功后由页面显示「已于 … 确认 vN」。
 * 表单随 Dialog 挂载 / 卸载，每次打开从 props 重新初始化；375 控件全 44。
 */
export function ConfirmDialog({ open, onOpenChange, version, ownerLabel, isPaper = true, ...rest }: ConfirmDialogProps) {
  const { tr } = useI18n()
  const owner = ownerLabel ?? tr('项目所有者', 'the project owner')
  const dirtyRef = useRef(false)
  const [ask, setAsk] = useState(false)
  useBeforeUnload(() => open && dirtyRef.current)
  const requestClose = () => (dirtyRef.current ? setAsk(true) : onOpenChange(false))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && requestClose()}>
      <DialogContent size="sm" className="max-sm:grid-rows-[auto_minmax(0,1fr)]" data-testid="client-confirm-dialog">
        <DialogHeader>
          <DialogTitle>{tr(`确认定稿 v${version}`, `Approve Final v${version}`)}</DialogTitle>
          <DialogDescription>
            {tr(
              `确认后${owner}将按本版进入${isPaper ? '投稿' : '递交'}流程；如仍有修改意见，请先点「有意见」。`,
              `Once approved, ${owner} will proceed with ${isPaper ? 'submission' : 'filing'} using this version. If you still have feedback, click "Add Comment" first.`,
            )}
          </DialogDescription>
        </DialogHeader>
        <ConfirmForm version={version} ownerLabel={owner} onClose={() => onOpenChange(false)} onRequestClose={requestClose} onDirty={(d) => (dirtyRef.current = d)} {...rest} />
      </DialogContent>
      <DiscardDialog open={ask} onStay={() => setAsk(false)} onDiscard={() => { setAsk(false); onOpenChange(false) }} />
    </Dialog>
  )
}

type FormProps = Omit<ConfirmDialogProps, 'open' | 'onOpenChange' | 'isPaper'> & {
  ownerLabel: string
  onClose: () => void
  onRequestClose: () => void
  onDirty: (dirty: boolean) => void
}

function ConfirmForm({ version, guestName, ownerLabel, onGuestName, onConfirm, lastError, onClose, onRequestClose, onDirty }: FormProps) {
  const { tr } = useI18n()
  const uid = useId()
  const desktop = useIsDesktop()
  const [name, setName] = useState(guestName)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const size = desktop ? 'md' : 'xl'

  const nameOk = name.trim().length > 0

  useEffect(() => {
    onDirty(name !== guestName || note !== '')
  }, [name, note, guestName, onDirty])

  const submit = async () => {
    if (!nameOk || busy) return
    setBusy(true)
    setErr(null)
    setFailed(false)
    if (name.trim() !== guestName) onGuestName(name.trim())
    const ok = await onConfirm(note.trim() || undefined)
    setBusy(false)
    if (ok) onClose()
    else {
      setFailed(true)
      setErr(tr(`确认失败，请稍后再试或联系${ownerLabel}`, `Approval failed. Please try again or contact ${ownerLabel}.`))
    }
  }
  const shownErr = failed ? (lastError || err) : err

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <Field id={`${uid}-name`}>
        <FieldLabel>{tr('您的姓名', 'Your Name')}</FieldLabel>
        <Input
          id={`${uid}-name`}
          size={size}
          value={name}
          autoFocus={!nameOk}
          autoComplete="name"
          maxLength={GUEST_NAME_MAX}
          placeholder={tr('确认记录将署此姓名', 'Recorded on the approval log')}
          onChange={(e) => setName(e.target.value)}
          data-testid="client-confirm-name"
        />
      </Field>
      <Field id={`${uid}-note`}>
        <FieldLabel>{tr('备注（可选）', 'Note (optional)')}</FieldLabel>
        <Textarea id={`${uid}-note`} size={size} rows={3} maxLength={PUBLIC_CONFIRM_NOTE_MAX} value={note} placeholder={tr('例如：同意按此版提交', 'e.g., Approved for submission')} onChange={(e) => setNote(e.target.value)} data-testid="client-confirm-note" />
      </Field>
      {shownErr && (
        <Alert variant="danger" data-testid="client-confirm-error">
          <CircleAlert aria-hidden />
          {shownErr}
        </Alert>
      )}
      <DialogFooter>
        <Button type="button" variant="secondary" size={size} onClick={onRequestClose}>
          {tr('再看看', 'Keep Reviewing')}
        </Button>
        <Button type="submit" size={size} disabled={!nameOk || busy} loading={busy} loadingLabel={tr('正在确认…', 'Approving…')} data-testid="client-confirm-submit">
          <CheckCircle2 aria-hidden />
          {tr(`确认定稿 v${version}`, `Approve v${version}`)}
        </Button>
      </DialogFooter>
    </form>
  )
}
