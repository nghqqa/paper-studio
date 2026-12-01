import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { req } from '@/lib/api/net'
import { useI18n } from '@/lib/i18n'

/** The capability stays in the URL fragment and is cleared after successful use. */
export function SetupPasswordForm({ token }: { token: string }) {
  const { tr } = useI18n()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    if (password.length < 8) { setError(tr('密码至少 8 位', 'Password must be at least 8 characters')); return }
    if (password !== confirm) { setError(tr('两次输入的密码不一致', 'Passwords do not match')); return }
    setBusy(true)
    try {
      await req('/api/auth/setup-password', { method: 'POST', body: JSON.stringify({ token, password }) })
      setPassword(''); setConfirm(''); setDone(true)
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/login`)
    } catch (err) { setError(err instanceof Error ? err.message : tr('密码设置失败，请重试', 'Failed to set password. Please try again.')) }
    finally { setBusy(false) }
  }
  return <div data-testid="setup-password-form">
    <h1 className="text-2xl font-semibold text-fg-strong">{done ? tr('密码已设置', 'Password Set') : tr('设置账号密码', 'Set Account Password')}</h1>
    {done ? <div className="mt-4 grid gap-4"><p className="text-sm text-fg-muted">{tr('请使用你的邮箱和新密码登录。', 'You can now sign in with your email and new password.')}</p><Button onClick={() => window.location.reload()}>{tr('前往登录', 'Go to Sign In')}</Button></div> : <>
      <p className="mt-2 text-sm text-fg-muted">{tr('设置你自己的密码后即可登录。此链接只能成功使用一次。', 'Set your password to sign in. This setup link can only be used once.')}</p>
      <form className="mt-5 grid gap-4" onSubmit={(e) => void submit(e)}>
        <div className="grid gap-1"><Label htmlFor="setup-password">{tr('新密码', 'New Password')}</Label><Input id="setup-password" size="xl" type="password" required minLength={8} maxLength={1024} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <div className="grid gap-1"><Label htmlFor="setup-confirm">{tr('确认密码', 'Confirm Password')}</Label><Input id="setup-confirm" size="xl" type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></div>
        {error && <p className="text-sm text-danger-fg" role="alert">{error}</p>}
        <Button type="submit" size="xl" disabled={busy}>{busy ? tr('保存中…', 'Saving…') : tr('设置密码', 'Set Password')}</Button>
      </form>
    </>}
  </div>
}
