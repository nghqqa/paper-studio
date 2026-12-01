import { useEffect, useState } from 'react'
import { CircleAlert, Link2, Loader2 } from 'lucide-react'
import { AuthFrame } from '@/components/auth/AuthFrame'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useIsDesktop } from '@/hooks/useMisc'
import { readHashShareToken, stashShareToken } from '@/lib/hash'
import { pageTitle } from '@/lib/brand'
import { getLocale, tr as staticTr, useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'

type Outcome = { kind: 'done'; pid: string } | { kind: 'failed'; text: string }
type Phase = { kind: 'missing' } | { kind: 'anon' } | { kind: 'accepting' } | Outcome

/**
 * 分享链接领取页 `#/share/<token>`（S8 品牌壳变体；docs/plan/07 §4.1 / §5.3）。
 * 已登录 → POST /api/share/{token}/accept → 跳 `#/p/<pid>`（openProject → writeHashPid，壳随之接管）；
 * 未登录 → 引导到 `#/login`（LoginPage 登录后不会丢掉 share hash，回到本页自动领取）；
 * 后端 501 / 410 过期 / 404 → 说明文案 + 返回工作台。
 * 挂点在 App.tsx（共享文件，由集成接入：hash 以 #/share/ 开头时渲染本页而非壳）。
 */
export function ShareAccept() {
  const { locale, tr } = useI18n()
  const status = useStudio((s) => s.authStatus)
  const acceptShare = useStudio((s) => s.acceptShare)
  const [token] = useState(() => readHashShareToken())
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  useEffect(() => {
    document.title = pageTitle(staticTr('领取协作邀请', 'Accept Collaboration Invite', locale), locale)
  }, [locale])

  useEffect(() => {
    if (!token || (status !== 'authed' && status !== 'off')) return
    let cancelled = false
    void (async () => {
      const pid = await acceptShare(token)
      if (cancelled) return
      if (pid) {
        setOutcome({ kind: 'done', pid })
        const s = useStudio.getState()
        await s.loadProjects()
        await s.openProject(pid)
      } else {
        setOutcome({ kind: 'failed', text: useStudio.getState().authError ?? staticTr('领取失败', 'Failed to accept invite', getLocale()) })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [token, status, acceptShare])

  const phase: Phase = !token ? { kind: 'missing' } : status === 'anon' ? { kind: 'anon' } : (outcome ?? { kind: 'accepting' })

  return (
    <AuthFrame data-slot="ShareAccept" data-testid="share-accept">
      <div className="flex items-center gap-2 text-fg-muted">
        <Link2 className="size-4" aria-hidden />
        <span className="text-xs font-medium tracking-wide uppercase">{tr('协作邀请', 'Collaboration Invite')}</span>
      </div>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-fg-strong">{tr('加入项目', 'Join Paper Project')}</h1>
      <p className="mt-1 text-sm text-fg-muted">{tr('合作者邀请你加入论文项目；领取后即可按获授权限参与写作或审阅。', 'You have been invited to collaborate on a paper project. Accept to write or review according to your assigned role.')}</p>
      <div className="mt-5">
        <Body phase={phase} token={token} />
      </div>
    </AuthFrame>
  )
}

function Body({ phase, token }: { phase: Phase; token: string | null }) {
  const { tr } = useI18n()
  const desktop = useIsDesktop()
  const size = desktop ? 'lg' : 'xl'
  const home = (
    <Button variant="secondary" size={size} className="w-full" asChild>
      <a href="#/" data-testid="share-accept-home">{tr('返回工作台', 'Back to Workspace')}</a>
    </Button>
  )
  switch (phase.kind) {
    case 'missing':
      return (
        <div className="flex flex-col gap-4" data-testid="share-accept-missing">
          <Alert variant="danger">
            <CircleAlert aria-hidden />
            {tr('链接不完整，请向项目所有者重新索取完整分享链接。', 'Incomplete link. Please ask the project owner for the full share link.')}
          </Alert>
          {home}
        </div>
      )
    case 'anon':
      return (
        <div className="flex flex-col gap-4" data-testid="share-accept-anon">
          <p className="text-sm text-fg">{tr('登录后即可加入该项目；登录完成会自动回到此链接继续领取。', 'Sign in to join this paper project. You will return here automatically to accept.')}</p>
          <Button asChild size="xl" className="w-full">
            <a
              href="#/login"
              data-testid="share-accept-login"
              onClick={() => {
                if (token) stashShareToken(token)
              }}
            >
              {tr('登录 / 注册', 'Sign In / Register')}
            </a>
          </Button>
        </div>
      )
    case 'accepting':
      return (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-muted" data-testid="share-accept-busy">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          {tr('正在领取，请稍候…', 'Accepting invite, please wait…')}
        </p>
      )
    case 'done':
      return (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-muted" data-testid="share-accept-done">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          {tr(`已加入项目「${phase.pid}」，正在打开…`, `Joined project "${phase.pid}". Opening…`)}
        </p>
      )
    case 'failed':
      return (
        <div className="flex flex-col gap-4" data-testid="share-accept-failed">
          <Alert variant="danger">
            <CircleAlert aria-hidden />
            {tr('无法领取：', 'Unable to accept: ')}{phase.text}
          </Alert>
          {home}
        </div>
      )
  }
}
