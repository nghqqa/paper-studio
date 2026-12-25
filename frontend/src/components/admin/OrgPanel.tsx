import { useEffect, useId, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Segmented } from '@/components/ui/segmented'
import { api } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'
import type { Org } from '@/types/account'
import type { RegistrationMode } from '@/types/org'
import { OrgForm } from './OrgForm'

export interface OrgPanelProps {
  org: Org | null
  orgUnavailable: boolean
  onSaveName(name: string): Promise<boolean>
}

export function OrgPanel({ org, orgUnavailable, onSaveName }: OrgPanelProps) {
  const { tr } = useI18n()
  const uid = useId()
  const authStatus = useStudio((s) => s.authStatus)
  const settings = useStudio((s) => s.orgSettings)
  const settingsUnavailable = useStudio((s) => s.orgSettingsUnavailable)
  const saving = useStudio((s) => s.orgSettingsSaving)
  const loadOrgSettings = useStudio((s) => s.loadOrgSettings)
  const saveOrgSettings = useStudio((s) => s.saveOrgSettings)

  const regModeOptions: { value: RegistrationMode; label: string; 'data-testid': string }[] = [
    { value: 'open', label: tr('开放注册', 'Open'), 'data-testid': 'reg-mode-open' },
    { value: 'invite_only', label: tr('仅限邀请', 'Invite Only'), 'data-testid': 'reg-mode-invite_only' },
    { value: 'closed', label: tr('关闭自助注册', 'Closed'), 'data-testid': 'reg-mode-closed' },
  ]

  useEffect(() => {
    if (authStatus === 'authed' && !orgUnavailable && settings === null) {
      void loadOrgSettings()
    }
  }, [authStatus, orgUnavailable, settings, loadOrgSettings])

  const reg = settings?.registration
  const regKey = reg ? `${reg.mode}|${reg.invite_code_hint}|${reg.allowed_domains.join(',')}` : 'init'

  const [mode, setMode] = useState<RegistrationMode>(reg?.mode ?? 'open')
  const [inviteCode, setInviteCode] = useState('')
  const [clearInviteCode, setClearInviteCode] = useState(false)
  const [domainsText, setDomainsText] = useState((reg?.allowed_domains ?? []).join(', '))
  const [smtpTo, setSmtpTo] = useState('')
  const [smtpBusy, setSmtpBusy] = useState(false)
  const [smtpMsg, setSmtpMsg] = useState<{ text: string; err: boolean } | null>(null)

  const onTestSmtp = async () => {
    setSmtpBusy(true)
    setSmtpMsg(null)
    try {
      const res = await api.testSmtp(smtpTo.trim())
      setSmtpMsg(
        res.ok
          ? { text: tr('测试邮件已发送，请检查收件箱', 'Test email sent. Check your inbox.'), err: false }
          : { text: res.error || tr('发送测试邮件失败', 'Failed to send test email'), err: true },
      )
    } catch (e) {
      setSmtpMsg({ text: e instanceof Error ? e.message : String(e), err: true })
    } finally {
      setSmtpBusy(false)
    }
  }

  useEffect(() => {
    if (!reg) return
    setMode(reg.mode)
    setDomainsText(reg.allowed_domains.join(', '))
    setInviteCode('')
    setClearInviteCode(false)
  }, [regKey, reg])

  const onSaveReg = async (e: FormEvent) => {
    e.preventDefault()
    const allowed_domains = domainsText
      .split(/[,;\s]+/)
      .map((s) => s.trim().replace(/^[@.]+/, '').toLowerCase())
      .filter(Boolean)
    const patch: { mode: RegistrationMode; allowed_domains: string[]; invite_code?: string } = {
      mode,
      allowed_domains,
    }
    if (clearInviteCode) patch.invite_code = ''
    else if (inviteCode.trim()) patch.invite_code = inviteCode.trim()
    const ok = await saveOrgSettings({ registration: patch })
    if (ok) {
      setInviteCode('')
      setClearInviteCode(false)
    }
  }

  return (
    <div className="grid gap-6" data-testid="admin-org-panel">
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">{tr('团队或机构名称', 'Team or Organization Name')}</h3>
        <OrgForm key={org?.name ?? ''} org={org} unavailable={orgUnavailable} onSave={onSaveName} />
      </section>

      {authStatus !== 'off' && !orgUnavailable && !settingsUnavailable && (
        <section className="grid gap-3 border-t border-border pt-5" data-testid="admin-registration-section">
          <div>
            <h3 className="text-sm font-semibold text-fg-strong">{tr('注册访问控制', 'Registration Access Control')}</h3>
            <p className="mt-1 text-xs text-fg-muted">
              {tr('控制公网部署时谁可以注册新账号；受邀邮箱仍可凭成员邀请加入项目。', 'Control who can create accounts on public deployments. Invited emails can always join projects via member invites.')}
            </p>
          </div>
          <form onSubmit={(e) => void onSaveReg(e)} className="grid gap-4">
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-fg">{tr('注册策略', 'Registration Policy')}</span>
              <Segmented
                value={mode}
                onValueChange={setMode}
                options={regModeOptions}
                aria-label={tr('注册策略', 'Registration Policy')}
                size="sm"
              />
            </div>

            {mode === 'invite_only' && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-invite-code`}>{tr('站点邀请码', 'Site Invite Code')}</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id={`${uid}-invite-code`}
                    type="text"
                    maxLength={128}
                    value={inviteCode}
                    placeholder={
                      reg?.has_invite_code && !clearInviteCode
                        ? tr(`已配置（${reg.invite_code_hint}），留空保持不变`, `Configured (${reg.invite_code_hint}), leave blank to keep`)
                        : tr('输入新邀请码（如 LAB-2026）', 'Enter new invite code (e.g., LAB-2026)')
                    }
                    onChange={(e) => {
                      setInviteCode(e.target.value)
                      setClearInviteCode(false)
                    }}
                    className="min-w-0 flex-1"
                    data-testid="reg-invite-code"
                  />
                  {reg?.has_invite_code && !clearInviteCode && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setInviteCode('')
                        setClearInviteCode(true)
                      }}
                      data-testid="reg-clear-invite"
                    >
                      {tr('清除邀请码', 'Clear Code')}
                    </Button>
                  )}
                </div>
                {clearInviteCode && (
                  <p className="text-xs text-warn-fg">{tr('保存后将清空当前邀请码，届时仅限管理员后台预先邀请的邮箱可注册。', 'Saving will clear the site code; only pre-invited project emails will be able to register.')}</p>
                )}
              </div>
            )}

            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-allowed-domains`}>{tr('允许注册的邮箱域名白名单（可选，逗号分隔）', 'Allowed Email Domains (optional, comma-separated)')}</Label>
              <Input
                id={`${uid}-allowed-domains`}
                type="text"
                value={domainsText}
                placeholder={tr('例：edu.cn, tsinghua.edu.cn（留空表示不限制域名）', 'e.g., university.edu, lab.org (leave blank for any domain)')}
                onChange={(e) => setDomainsText(e.target.value)}
                data-testid="reg-allowed-domains"
              />
            </div>

            <div>
              <Button type="submit" variant="outline" disabled={saving} data-testid="reg-save">
                {saving ? tr('保存中…', 'Saving…') : tr('保存注册策略', 'Save Policy')}
              </Button>
            </div>
          </form>
        </section>
      )}

      <section className="grid gap-2 border-t border-border pt-5" data-testid="admin-smtp-section">
        <h3 className="text-sm font-semibold text-fg-strong">{tr('邮件通知（SMTP）', 'Email Notifications (SMTP)')}</h3>
        {settings?.smtp?.enabled ? (
          <div className="grid gap-2 text-xs text-fg">
            <p className="text-fg-muted">
              {tr(
                `已启用：${settings.smtp.host}:${settings.smtp.port}（发件人：${settings.smtp.from || settings.smtp.user || '—'}）`,
                `Enabled: ${settings.smtp.host}:${settings.smtp.port} (from: ${settings.smtp.from || settings.smtp.user || '—'})`,
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="email"
                value={smtpTo}
                onChange={(e) => setSmtpTo(e.target.value)}
                placeholder={tr('收件邮箱（留空则发给当前管理员）', 'Recipient email (defaults to your account)')}
                className="min-w-0 flex-1"
                data-testid="smtp-test-to"
              />
              <Button type="button" variant="outline" size="sm" disabled={smtpBusy} onClick={() => void onTestSmtp()} data-testid="smtp-test-btn">
                {smtpBusy ? tr('发送中…', 'Sending…') : tr('发送测试邮件', 'Send Test Email')}
              </Button>
            </div>
            {smtpMsg && (
              <p role={smtpMsg.err ? 'alert' : 'status'} className={smtpMsg.err ? 'text-danger' : 'text-ok'} data-testid="smtp-test-msg">
                {smtpMsg.text}
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs text-fg-muted">
            {tr(
              '未配置 PAPER_STUDIO_SMTP_URL，仅发送站内通知。在环境变量配置 smtp[s]:// 后即可自动投递邮件提醒。',
              'PAPER_STUDIO_SMTP_URL is not configured; only in-app notifications are sent.',
            )}
          </p>
        )}
      </section>

      <p className="text-sm leading-6 text-fg-muted">
        {tr('论文项目可分别邀请合作者，并设置编辑、审阅或只读权限。成员的展示头衔不会自动改变项目权限。', 'Each paper manages its own collaborators with editor, reviewer, or viewer roles. Display titles do not alter project permissions.')}
      </p>
    </div>
  )
}
