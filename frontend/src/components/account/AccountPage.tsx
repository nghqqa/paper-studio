import { Bot, Building2, ChevronRight, KeyRound, ShieldCheck, UserRound } from 'lucide-react'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { PageChrome } from '@/components/shell/PageChrome'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsDesktop } from '@/hooks/useMisc'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'
import { AccountTokensPanel } from './AccountTokensPanel'
import { AppearanceSection } from './AppearanceSection'
import { PasswordForm } from './PasswordForm'
import { ProfileForm } from './ProfileForm'
import { SubNav, useHashTab, type SubNavItem } from './SubNav'
import { UserAiPanel } from './UserAiPanel'

export type AccountTab = 'profile' | 'security' | 'ai' | 'tokens'
export const ACCOUNT_TABS: readonly AccountTab[] = ['profile', 'security', 'ai', 'tokens']

/**
 * `#/account?tab=profile|security|ai`：左二级导航 200 + 表单列 640；375 Segmented 横滑 + 单列。
 * auth=off ⇒ 「账号系统未启用」；anon 由 App 导向登录页。超管在头部有「平台管理」入口。
 */
export function AccountPage() {
  const { tr } = useI18n()
  const status = useStudio((s) => s.authStatus)
  const user = useStudio((s) => s.user)
  const saving = useStudio((s) => s.meSaving)
  const unavailable = useStudio((s) => s.meUnavailable)
  const saveMe = useStudio((s) => s.saveMe)
  const authError = useStudio((s) => s.authError)
  const loadMe = useStudio((s) => s.loadMe)
  const desktop = useIsDesktop()
  const tab = useHashTab(ACCOUNT_TABS, 'profile')
  const setTab = (t: AccountTab) => {
    window.location.hash = `#/account?tab=${t}`
  }

  const nav: readonly SubNavItem<AccountTab>[] = [
    { value: 'profile', label: tr('资料', 'Profile'), icon: <UserRound aria-hidden />, href: '#/account?tab=profile', 'data-testid': 'account-tab-profile' },
    { value: 'security', label: tr('安全', 'Security'), icon: <ShieldCheck aria-hidden />, href: '#/account?tab=security', 'data-testid': 'account-tab-security' },
    { value: 'ai', label: tr('AI 接入', 'AI Provider'), icon: <Bot aria-hidden />, href: '#/account?tab=ai', 'data-testid': 'account-tab-ai' },
    { value: 'tokens', label: tr('API 令牌 & MCP', 'API Tokens & MCP'), icon: <KeyRound aria-hidden />, href: '#/account?tab=tokens', 'data-testid': 'account-mcp-tokens' },
  ]

  const titleMap: Record<AccountTab, { h: string; p: string }> = {
    profile: { h: tr('资料', 'Profile'), p: tr('显示名、头衔与头像色会出现在成员列表与批注署名；外观设置只影响本浏览器。', 'Display name, title, and avatar color appear in member lists and comment signatures; appearance applies to this browser only.') },
    security: { h: tr('安全', 'Security'), p: tr('修改登录密码；改密后所有设备（含本会话）需重新登录。', 'Change your sign-in password. Updating your password signs out all active sessions.') },
    ai: { h: tr('AI 接入', 'AI Provider'), p: tr('配置你自己的 OpenAI 兼容模型接入；优先于团队配置，未配置时回退团队接入。', 'Configure your own OpenAI-compatible API endpoint. Overrides team settings when set.') },
    tokens: { h: tr('API 令牌 & MCP', 'API Tokens & MCP'), p: tr('签发 Bearer PAT 令牌，供 Claude Code / Cursor 等 MCP 客户端以只读+提案安全契约连接你的论文项目。', 'Issue Bearer PAT tokens for MCP clients like Claude Code and Cursor under a strict read + proposal-only contract.') },
  }

  const actions = user?.is_superuser ? (
    <Button asChild variant="secondary" size="md">
      <a href="#/admin" data-testid="account-admin-link">
        <Building2 aria-hidden /> {tr('平台管理', 'Admin Console')}
      </a>
    </Button>
  ) : null

  return (
    <PageChrome
      name="account"
      title={tr('账户', 'Account')}
      description={user ? user.email : undefined}
      backLabel={tr('返回项目', 'Back to Papers')}
      topbarActions={<LanguageToggle />}
      actions={desktop ? actions : undefined}
    >
      {status === 'off' ? (
        <EmptyState
          icon={ShieldCheck}
          title={tr('账号系统未启用', 'Authentication Disabled')}
          reason={tr('本部署未开启账号系统（PAPER_STUDIO_AUTH=off），没有个人资料可编辑。', 'Authentication is disabled on this server (PAPER_STUDIO_AUTH=off), so no user profile can be edited.')}
          className="mx-auto max-w-form"
          data-testid="account-auth-off"
        />
      ) : !user && authError ? (
        <EmptyState
          icon={ShieldCheck}
          title={tr('账号信息加载失败', 'Failed to Load Account')}
          reason={authError}
          action={<Button onClick={() => void loadMe()}>{tr('重试', 'Retry')}</Button>}
          className="mx-auto max-w-form"
          data-testid="account-auth-error"
        />
      ) : !user ? (
        <div className="mx-auto grid max-w-form gap-3" role="status" aria-label={tr('正在加载账号', 'Loading account')} data-testid="account-loading">
          <Skeleton className="h-md-control w-1/3" />
          <Skeleton className="h-lg-control" />
          <Skeleton className="h-lg-control" />
        </div>
      ) : (
        <div className={desktop ? 'flex items-start gap-10' : 'grid gap-section-m'} data-testid="account-card" data-tab={tab}>
          <SubNav
            items={nav}
            value={tab}
            onValueChange={setTab}
            aria-label={tr('账户设置', 'Account Settings')}
            className={desktop ? 'sticky top-0 w-settings-nav' : undefined}
          />
          <div className="grid min-w-0 max-w-form flex-1 gap-6">
            <header>
              <h2 className="text-xl font-semibold text-fg-strong" data-testid="account-section-title">
                {titleMap[tab].h}
              </h2>
              <p className="mt-1 text-sm text-fg-muted">{titleMap[tab].p}</p>
            </header>
            {tab === 'profile' && (
              <>
                <ProfileForm key={`${user.display_name}|${user.title ?? ''}|${user.avatar_color ?? ''}`} user={user} saving={saving} unavailable={unavailable} onSave={saveMe} mobile={!desktop} />
                <AppearanceSection mobile={!desktop} />
              </>
            )}
            {tab === 'security' && <PasswordForm saving={saving} unavailable={unavailable} demoAccount={user.email.toLowerCase() === 'demo@demo.paperstudio.org'} onSave={saveMe} />}
            {tab === 'ai' && <UserAiPanel />}
            {tab === 'tokens' && <AccountTokensPanel />}
            {!desktop && user.is_superuser && (
              <a
                href="#/admin"
                className="flex h-md-control items-center gap-2 border-t border-border text-sm text-fg hover:text-link"
                data-testid="account-admin-link"
              >
                <Building2 className="size-4 text-fg-icon" aria-hidden />
                {tr('平台管理', 'Admin Console')}
                <ChevronRight className="ml-auto size-4 text-fg-subtle" aria-hidden />
              </a>
            )}
          </div>
        </div>
      )}
    </PageChrome>
  )
}
