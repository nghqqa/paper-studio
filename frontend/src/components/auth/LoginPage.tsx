import { useEffect, useId, useState, type FormEvent } from 'react'
import { CircleAlert, Eye, EyeOff, Info, Sparkles } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { normalizeReturnHash, peekReturnHash, readHashPid } from '@/lib/hash'
import { tr as staticTr, useI18n } from '@/lib/i18n'
import { cn, touchHit } from '@/lib/utils'
import { pageTitle } from '@/lib/brand'
import { useIsDesktop } from '@/hooks/useMisc'
import { useStudio } from '@/store'
import { AuthFrame } from './AuthFrame'
import { PASSWORD_MIN, authErrorText, enterWorkspace, signOut } from './session'
import { SetupPasswordForm } from './SetupPasswordForm'

type Mode = 'login' | 'register'

const EMAIL_RE = /^\S+@\S+\.\S+$/

/**
 * `#/login` 全屏页 / auth=on 未登录时的着陆页（S8 s8-login.html；docs/plan/07 §5.3 / §7.1 / §7.2）。
 * 两栏品牌区 + 表单卡：「登录 ｜ 注册」Segmented 同卡切换（不跳页）+ 邮箱 / 密码（Input xl 16px）+ 全宽 primary。
 * 校验全部行内（Field/FieldError + Alert），表单 noValidate 不出浏览器原生气泡。
 * 无邮件验证 / 找回密码（缺 SMTP，第一个注册者即管理员）。
 *
 * 成功后回到来处：进入登录页前 hash 里的案卷（#/<pid>）或分享链接（#/share/<token>，交给 ShareAccept）；
 * 都没有则打开第一个可见案卷。匿名期间 GET /api/projects 是 401，所以登录后先 loadProjects 再开案。
 */
export function LoginPage() {
  const { locale, tr } = useI18n()
  const status = useStudio((s) => s.authStatus)
  const user = useStudio((s) => s.user)
  const login = useStudio((s) => s.login)
  const register = useStudio((s) => s.register)
  const error = useStudio((s) => s.authError)
  const demoMode = useStudio((s) => s.demoMode)
  const oidc = useStudio((s) => s.oidc)
  const registrationPolicy = useStudio((s) => s.registrationPolicy)
  const [demoBusy, setDemoBusy] = useState(false)
  const [mode, setMode] = useState<Mode>('login')
  const isDesktop = useIsDesktop()
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [emailHint, setEmailHint] = useState<string | null>(null)
  const [pwdHint, setPwdHint] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [returnPid] = useState(() => readHashPid())
  const [returnHash] = useState(() => {
    const next = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('next')
    return normalizeReturnHash(next) ?? peekReturnHash()
  })
  const [setupToken] = useState(() => new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('setup'))
  const uid = useId()

  useEffect(() => {
    useStudio.getState().clearAuthError()
  }, [])

  useEffect(() => {
    document.title = pageTitle(staticTr('登录', 'Sign In', locale), locale)
  }, [locale])

  const modeOptions = [
    { value: 'login' as const, label: tr('登录', 'Sign In'), 'data-testid': 'login-tab-login' },
    { value: 'register' as const, label: tr('注册', 'Sign Up'), 'data-testid': 'login-tab-register' },
  ]

  const switchMode = (m: Mode) => {
    setMode(m)
    setPwdHint(null)
    setEmailHint(null)
    useStudio.getState().clearAuthError()
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = email.trim()
    if (!trimmed) {
      setEmailHint(tr('请输入邮箱', 'Please enter your email'))
      return
    }
    if (!EMAIL_RE.test(trimmed)) {
      setEmailHint(tr('邮箱格式不正确', 'Invalid email address'))
      return
    }
    setEmailHint(null)
    if (password.length < PASSWORD_MIN) {
      setPwdHint(tr(`密码至少 ${PASSWORD_MIN} 位`, `Password must be at least ${PASSWORD_MIN} characters`))
      return
    }
    setPwdHint(null)
    setBusy(true)
    try {
      const code = inviteCode.trim()
      const ok =
        mode === 'login'
          ? await login(trimmed, password)
          : await register(trimmed, password, displayName.trim(), ...(code ? [code] : []))
      if (ok) await enterWorkspace(returnPid, returnHash)
    } finally {
      setBusy(false)
    }
  }
  const registrationClosed = mode === 'register' && registrationPolicy.mode === 'closed'

  const authedUser = status === 'authed' ? user : null
  const errorId = `${uid}-error`
  const titleId = `${uid}-title`
  const emailId = `${uid}-email`
  const pwdId = `${uid}-password`
  const pwdHintId = `${pwdId}-err`
  const inputSize = 'xl'
  const fieldGap = isDesktop ? undefined : 'gap-1'

  return (
    <AuthFrame data-slot="LoginPage" data-testid="login-page">
      {setupToken ? <SetupPasswordForm token={setupToken} /> : authedUser ? (
        <div className="space-y-5" data-testid="login-authed">
          <div>
            <h1 id={titleId} className="text-2xl font-semibold text-fg-strong md:text-3xl">{tr('已登录', 'Signed In')}</h1>
            <p className="mt-1 text-sm text-fg-muted">
              {tr('当前账号', 'Signed in as')} <span className="font-medium text-fg">{authedUser.email}</span>
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Button size="xl" className="w-full" onClick={() => void enterWorkspace(returnPid, returnHash)} data-testid="login-enter">
              {tr('进入工作台', 'Open Workspace')}
            </Button>
            <Button variant="secondary" size={isDesktop ? 'lg' : 'md'} className="w-full" onClick={() => void signOut()} data-testid="login-switch">
              {tr('切换账号', 'Switch Account')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <h1 id={titleId} className="text-2xl font-semibold text-fg-strong md:text-3xl">
            {mode === 'login' ? tr('登录', 'Sign In') : tr('注册', 'Create Account')}
          </h1>
          <p className="mt-1 text-sm text-fg-muted">{tr('研稿 · Paper Studio · 论文写作与审阅工作空间', 'Paper Studio · Academic Writing & Review Workspace')}</p>

          <Segmented
            value={mode}
            onValueChange={switchMode}
            options={modeOptions}
            aria-label={tr('登录或注册', 'Sign in or register')}
            size="md"
            className="mt-5 grid w-full grid-cols-2"
          />

          {status === 'off' && (
            <Alert variant="info" className="mt-4" data-testid="login-auth-off">
              <Info aria-hidden />
              <span>
                {tr('此部署未开启账号（PAPER_STUDIO_AUTH=off），无需登录即可', 'Authentication is disabled on this deployment (PAPER_STUDIO_AUTH=off). You can directly ')}
                <a href="#/" className="ml-1 font-medium text-primary underline-offset-2 hover:underline">{tr('进入工作台', 'open the workspace')}</a>
                {tr('。', '.')}
              </span>
            </Alert>
          )}

          <form onSubmit={onSubmit} noValidate className="mt-5 grid gap-4" aria-labelledby={titleId} aria-describedby={error ? errorId : undefined}>
            {mode === 'register' && registrationClosed && (
              <Alert variant="info" data-testid="login-registration-closed">
                <Info aria-hidden />
                <span>{tr('当前站点已关闭自助注册，请联系管理员开通账号。', 'Self-registration is closed on this server. Please contact an administrator for an account.')}</span>
              </Alert>
            )}

            {mode === 'register' && registrationPolicy.mode === 'invite_only' && (
              <Field id={`${uid}-invite-code`} className={fieldGap}>
                <FieldLabel>{tr('邀请码', 'Invite Code')}</FieldLabel>
                <Input
                  id={`${uid}-invite-code`}
                  size={inputSize}
                  autoComplete="off"
                  maxLength={128}
                  placeholder={tr('请输入站点邀请码', 'Enter site invite code')}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  data-testid="login-invite-code"
                />
                <FieldDescription>{tr('若已收到项目成员邮箱邀请，可直接使用同一受邀邮箱注册。', 'If you received a project invite email, sign up directly with that same email address.')}</FieldDescription>
              </Field>
            )}

            {mode === 'register' && (
              <Field id={`${uid}-name`} className={fieldGap}>
                <FieldLabel>{tr('显示名（可选）', 'Display Name (optional)')}</FieldLabel>
                <Input
                  id={`${uid}-name`}
                  size={inputSize}
                  autoComplete="name"
                  maxLength={64}
                  placeholder={tr('如：李研 · 研究生', 'e.g., Alex Chen · PhD Candidate')}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  data-testid="login-display-name"
                />
              </Field>
            )}

            <Field id={emailId} error={emailHint ?? undefined} className={fieldGap}>
              <FieldLabel>{tr('邮箱', 'Email')}</FieldLabel>
              <Input
                id={emailId}
                size={inputSize}
                type="email"
                autoComplete="email"
                inputMode="email"
                autoFocus
                placeholder="name@university.edu"
                aria-invalid={emailHint ? true : undefined}
                aria-describedby={emailHint ? `${emailId}-err` : undefined}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (emailHint) setEmailHint(null)
                }}
                data-testid="login-email"
              />
              <FieldError className="flex items-center gap-1 text-danger-fg" data-testid="login-email-hint">
                {emailHint && (
                  <>
                    <CircleAlert className="size-3.5 shrink-0" aria-hidden />
                    {emailHint}
                  </>
                )}
              </FieldError>
              {mode === 'register' && registrationPolicy.allowedDomains.length > 0 && !emailHint && (
                <FieldDescription data-testid="login-allowed-domains">
                  {tr(`仅限以下域名邮箱注册：${registrationPolicy.allowedDomains.join(', ')}`, `Allowed email domains: ${registrationPolicy.allowedDomains.join(', ')}`)}
                </FieldDescription>
              )}
            </Field>

            <Field id={pwdId} error={pwdHint ?? undefined} className={fieldGap}>
              <FieldLabel>{tr('密码', 'Password')}</FieldLabel>
              <div className="relative">
                <Input
                  id={pwdId}
                  size={inputSize}
                  type={showPwd ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  aria-invalid={pwdHint ? true : undefined}
                  aria-describedby={pwdHint ? pwdHintId : undefined}
                  className="pr-12"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (pwdHint) setPwdHint(null)
                  }}
                  data-testid="login-password"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size={isDesktop ? 'icon-lg' : 'icon-xs'}
                  className="absolute top-1/2 right-0 -translate-y-1/2 text-fg-muted"
                  aria-label={showPwd ? tr('隐藏密码', 'Hide password') : tr('显示密码', 'Show password')}
                  title={showPwd ? tr('隐藏密码', 'Hide password') : tr('显示密码', 'Show password')}
                  aria-pressed={showPwd}
                  onClick={() => setShowPwd((v) => !v)}
                  data-testid="login-password-toggle"
                >
                  {showPwd ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                </Button>
              </div>
              {pwdHint ? (
                <FieldError className="flex items-center gap-1 text-danger-fg" data-testid="login-password-hint">
                  <CircleAlert className="size-3.5 shrink-0" aria-hidden />
                  {pwdHint}
                </FieldError>
              ) : (
                mode === 'register' && <FieldDescription>{tr(`至少 ${PASSWORD_MIN} 位；第一个注册的账号自动成为机构管理员。`, `At least ${PASSWORD_MIN} characters. The first registered user becomes the site administrator.`)}</FieldDescription>
              )}
            </Field>

            {error && (
              <Alert variant="danger" id={errorId} data-testid="login-error">
                <CircleAlert aria-hidden />
                {authErrorText(error, locale)}
              </Alert>
            )}

            <Button type="submit" size="xl" className="w-full" disabled={registrationClosed} loading={busy} loadingLabel={tr('请稍候…', 'Please wait…')} data-testid="login-submit">
              {mode === 'login' ? tr('登录', 'Sign In') : tr('注册并登录', 'Create Account & Sign In')}
            </Button>
            {oidc.enabled && (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="w-full"
                onClick={() => {
                  useStudio.getState().clearAnonHint()
                  window.location.assign('/api/auth/oidc/login')
                }}
                data-testid="login-oidc-btn"
              >
                {!oidc.label || oidc.label === '机构单点登录 (SSO)' || oidc.label === 'Organization SSO'
                  ? tr('机构单点登录 (SSO)', 'Institutional SSO')
                  : oidc.label}
              </Button>
            )}
            {demoMode && (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                loading={demoBusy}
                loadingLabel={tr('进入体验工作台…', 'Opening demo workspace…')}
                onClick={async () => {
                  setDemoBusy(true)
                  try {
                    const ok = await useStudio.getState().demoLogin()
                    if (ok) await enterWorkspace(returnPid ?? 'showcase-demo')
                  } finally {
                    setDemoBusy(false)
                  }
                }}
                data-testid="login-demo-btn"
              >
                <Sparkles className="size-4" aria-hidden /> {tr('免注册一键体验演示工作台', 'Try Demo Workspace (No Sign-Up)')}
              </Button>
            )}
          </form>

          <div className="mt-4 flex items-center justify-between gap-3 text-xs text-fg-muted">
            <span>{mode === 'login' ? tr('忘记密码？请联系管理员重新生成密码设置链接', 'Forgot password? Ask an administrator for a setup link') : tr('首个注册账号成为机构超管', 'First account becomes site admin')}</span>
            <button
              type="button"
              className={cn(
                touchHit,
                'shrink-0 rounded-sm font-medium text-primary underline-offset-2 hover:underline',
                !isDesktop && 'inline-flex h-sm-control items-center',
              )}
              onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
              data-testid="login-toggle-mode"
            >
              {mode === 'login' ? tr('没有账号？注册', 'No account? Sign up') : tr('已有账号？登录', 'Have an account? Sign in')}
            </button>
          </div>
        </>
      )}
    </AuthFrame>
  )
}
