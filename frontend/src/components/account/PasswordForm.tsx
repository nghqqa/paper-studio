import { useState, type FormEvent } from 'react'
import { PASSWORD_MIN } from '@/components/auth/session'
import { Button } from '@/components/ui/button'
import { Field, FieldControl, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/lib/i18n'
import type { MeIn } from '@/types/account'
import { validatePassword, type FormErrors } from './formErrors'

export interface PasswordFormProps {
  saving: boolean
  unavailable: boolean
  demoAccount?: boolean
  onSave(patch: MeIn): Promise<FormErrors | null>
}

/**
 * 账户页改密（17 §3.2 / 21 §4.6）：当前密码 + 新密码 + 确认 → PUT /api/users/me {password:{current,new}}。
 * 唯一改密入口；字段级错误用 Field.error；借鉴 Overleaf「Change Password」要求当前密码。
 */
export function PasswordForm({ saving, unavailable, demoAccount, onSave }: PasswordFormProps) {
  const { locale, tr } = useI18n()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<FormErrors>({})
  const locked = unavailable || Boolean(demoAccount)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (locked) return
    const errs = validatePassword({ current, next, confirm }, locale)
    setErrors(errs)
    if (Object.keys(errs).length) return
    const fe = await onSave({ password: { current, new: next } })
    if (fe) {
      setErrors(fe) // 服务端字段错（如当前密码不正确）落到对应字段
    } else {
      setCurrent('')
      setNext('')
      setConfirm('')
    }
  }

  return (
    <form data-slot="PasswordForm" data-testid="password-form" className="grid max-w-form gap-4" onSubmit={(e) => void submit(e)} aria-busy={saving || undefined} noValidate>
      <Field error={errors.current}>
        <FieldLabel>{tr('当前密码', 'Current Password')}</FieldLabel>
        <FieldControl>
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" disabled={locked} data-testid="password-current" />
        </FieldControl>
        <FieldError data-testid="password-current-error" />
      </Field>
      <Field error={errors.next}>
        <FieldLabel>{tr('新密码', 'New Password')}</FieldLabel>
        <FieldControl>
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" disabled={locked} data-testid="password-new" />
        </FieldControl>
        <FieldDescription>{tr(`至少 ${PASSWORD_MIN} 位；改密后所有设备（含本会话）需重新登录。`, `At least ${PASSWORD_MIN} characters. Changing your password signs out all sessions.`)}</FieldDescription>
        <FieldError data-testid="password-new-error" />
      </Field>
      <Field error={errors.confirm}>
        <FieldLabel>{tr('确认新密码', 'Confirm New Password')}</FieldLabel>
        <FieldControl>
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" disabled={locked} data-testid="password-confirm" />
        </FieldControl>
        <FieldError data-testid="password-confirm-error" />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={saving || locked || !current || !next || !confirm} data-testid="password-save">
          {saving ? tr('修改中…', 'Updating…') : tr('修改密码', 'Update Password')}
        </Button>
        {demoAccount && (
          <span className="text-xs text-fg-muted" data-testid="password-demo-disabled">
            {tr('当前为公开体验账号，不支持修改密码。如需独立账号与密码管理，请注册个人账号。', 'This shared demo account does not support changing passwords. Register a personal account to manage your own password.')}
          </span>
        )}
        {unavailable && !demoAccount && <span className="text-xs text-fg-muted">{tr('账户接口当前不可用（501），暂不可修改', 'Account API is unavailable (501); password cannot be updated.')}</span>}
        {(errors._form || Object.keys(errors).length > 0) && (
          <span role="alert" className="text-xs text-danger-fg" data-testid="password-error">
            {errors._form ?? tr('请修正标红的字段后再提交', 'Please fix the highlighted fields before submitting')}
          </span>
        )}
      </div>
    </form>
  )
}
