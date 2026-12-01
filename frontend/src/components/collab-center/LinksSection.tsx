import { useId, useState } from 'react'
import { Check, ChevronDown, Copy, Link2, Trash2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Heat } from '@/components/ui/heat'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useI18n } from '@/lib/i18n'
import { roleLabel, type Role, type ShareLink } from '@/lib/types'
import { FOCUS_RING, cn } from '@/lib/utils'
import { useStudio } from '@/store'
import { ROLE_TONE } from './MembersSection'
import { RoleSelect } from './RoleSelect'
import { EXPIRY_LABEL, SHARE_ROLES, copyFailMsg, daysLeftOf, expiryDays, expiryLabel, fmtExpiry, fmtSeen, type Expiry, type ShareRole } from './format'
import { Skeleton } from '@/components/ui/skeleton'
import { Avatar, EmptyLine, ErrorLine, SectionHead } from './shared'
import { useCopied } from '@/hooks/useMisc'
import { copyText } from '@/lib/download'

/**
 * 登录协作链接段（W6 05 §3.9；docs/plan/14 §6.2；Overleaf Link sharing 扩到四档 + 有效期）：
 * 新建（角色 Select + 有效期 Select + secondary「生成链接」）/ 链接卡 ×N（角色语义 Badge · 到期 Heat · 复制 / 撤销 · 展开「经此链接进入的人」= accepted_by）。
 * 复制成功 toast（§6.6）。
 */
export interface LinksSectionProps {
  pid: string
  links: ShareLink[]
  canManage: boolean
  /** 链接表读取中：无缓存数据时显骨架，压住「尚无分享链接」假空态闪烁 */
  loading?: boolean
  /** 链接表读失败（非 501）：错误行 + 重试 */
  error?: string | null
  onRetry?: () => void
  onCreate: (role: Exclude<Role, 'owner'>, expiresInDays: number | null) => void
  onRevoke: (token: string) => void
}

export function LinksSection({ links, canManage, loading = false, error = null, onRetry, onCreate, onRevoke }: LinksSectionProps) {
  const { locale, tr } = useI18n()
  const uid = useId()
  const toast = useStudio((s) => s.toast)
  const [role, setRole] = useState<ShareRole>('viewer')
  const [expiry, setExpiry] = useState<Expiry>('7')
  const [copied, markCopied] = useCopied<string>()

  const copy = async (l: ShareLink) => {
    if (await copyText(l.url)) {
      markCopied(l.token)
      toast(tr('链接已复制', 'Link copied'), 'success')
    } else toast(copyFailMsg(locale), 'error')
  }

  return (
    <div className="flex flex-col gap-2 p-3 text-sm" data-slot="LinksSection" data-testid="collab-links">
      <SectionHead>{tr('登录协作链接', 'Member Invite Links')}</SectionHead>
      {canManage && (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-sunken p-2" data-testid="collab-link-form">
          <div className="flex gap-2">
            <div className="flex flex-1 flex-col gap-1">
              <Label htmlFor={`${uid}-role`} className="text-xs text-fg-muted">{tr('角色', 'Role')}</Label>
              <RoleSelect value={role} options={SHARE_ROLES} onChange={setRole} label={tr('链接角色', 'Link role')} id={`${uid}-role`} size="sm" testId="collab-link-role" />
            </div>
            <div className="flex flex-1 flex-col gap-1">
              <Label htmlFor={`${uid}-expiry`} className="text-xs text-fg-muted">{tr('有效期', 'Expires')}</Label>
              <Select value={expiry} onValueChange={(v) => setExpiry(v as Expiry)}>
                <SelectTrigger id={`${uid}-expiry`} size="sm" data-testid="collab-link-expiry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(EXPIRY_LABEL) as Expiry[]).map((k) => (
                    <SelectItem key={k} value={k}>{expiryLabel(k, locale)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button type="button" variant="secondary" size="sm" className="self-end" onClick={() => onCreate(role, expiryDays(expiry))} data-testid="collab-link-create">
            <Link2 aria-hidden />
            {tr('生成链接', 'Create Link')}
          </Button>
        </div>
      )}

      {error && onRetry && (/_501_|未开启|账号/.test(error)
        ? <EmptyLine testId="collab-links-unavailable">{tr('分享链接未开启（当前部署未开账号功能 / 返回 501）。', 'Invite links are disabled (authentication off / 501).')}</EmptyLine>
        : <ErrorLine label={tr('链接列表加载失败', 'Failed to load links')} error={error} onRetry={onRetry} testId="collab-links-error" />)}

      {loading && !error && links.length === 0 ? (
        <div className="flex flex-col gap-2 py-1" role="status" aria-label={tr('加载中', 'Loading')} data-testid="collab-links-loading">
          <span className="sr-only">{tr('加载中…', 'Loading…')}</span>
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-md-control" />
          <Skeleton className="h-md-control" />
        </div>
      ) : (
        <>
          <p className="text-xs text-fg-muted" data-testid="collab-links-summary">
            {tr('链接', 'Links')} <span className="tabular-nums text-fg">{links.length}</span> · {tr('经链接进入', 'Joined')}{' '}
            <span className="tabular-nums text-fg">{links.reduce((n, l) => n + (l.accepted_by?.length ?? 0), 0)}</span>{tr(' 人', '')}
          </p>
          {links.length === 0 ? (
            !error && <EmptyLine testId="collab-links-empty">{tr('尚无分享链接。', 'No invite links yet.')}</EmptyLine>
          ) : (
            <ul className="flex flex-col gap-2" aria-label={tr('分享链接', 'Invite links')}>
              {links.map((l) => (
                <LinkCard key={l.token} link={l} canManage={canManage} copied={copied === l.token} onCopy={() => void copy(l)} onRevoke={() => onRevoke(l.token)} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

interface LinkCardProps {
  link: ShareLink
  canManage: boolean
  copied: boolean
  onCopy: () => void
  onRevoke: () => void
}

function LinkCard({ link: l, canManage, copied, onCopy, onRevoke }: LinkCardProps) {
  const { locale, tr } = useI18n()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const accepted = l.accepted_by ?? []
  const listId = `collab-link-accepted-${l.token}`
  const expiryText = fmtExpiry(l, undefined, locale)
  const expired = expiryText === tr('已过期', 'Expired')
  const daysLeft = daysLeftOf(l.expires_at)
  const roleTxt = roleLabel(l.role, locale)
  return (
    <li
      className={cn('flex flex-col gap-1.5 rounded-md border border-border bg-panel p-2.5', expired && 'bg-sunken opacity-70')}
      title={l.url}
      data-slot="LinkCard"
      data-testid="collab-link-row"
      data-token={l.token}
      data-role={l.role}
    >
      <div className="flex items-center gap-1.5">
        <Badge tone={ROLE_TONE[l.role]}>{roleTxt}</Badge>
        <span className="min-w-0 flex-1" />
        {expired ? (
          <Badge tone="danger">{expiryText}</Badge>
        ) : daysLeft == null ? (
          <span className="text-xs text-fg-muted">{expiryText}</span>
        ) : (
          <Heat daysLeft={daysLeft} title={expiryText}>{expiryText}</Heat>
        )}
        <Button variant="ghost" size="xs" aria-label={copied ? tr('已复制', 'Copied') : tr(`复制 ${roleTxt} 链接`, `Copy ${roleTxt} link`)} onClick={onCopy} data-testid={`collab-link-copy-${l.token}`}>
          {copied ? <Check className="text-ok-fg" aria-hidden /> : <Copy aria-hidden />}
          {copied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
        </Button>
        {canManage && (
          confirming ? (
            <span className="flex shrink-0 items-center gap-1" role="group" aria-label={tr(`确认撤销 ${roleTxt} 链接`, `Confirm revoking ${roleTxt} link`)}>
              <span className="text-xs text-danger-fg">{tr('撤销？', 'Revoke?')}</span>
              <Button variant="danger" size="xs" onClick={() => { setConfirming(false); onRevoke() }} data-testid={`collab-link-revoke-confirm-${l.token}`}>
                {tr('确认', 'Confirm')}
              </Button>
              <Button variant="ghost" size="icon-xs" aria-label={tr('取消', 'Cancel')} onClick={() => setConfirming(false)} data-testid={`collab-link-revoke-cancel-${l.token}`}>
                <X aria-hidden />
              </Button>
            </span>
          ) : (
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-fg-muted hover:text-danger-fg"
              aria-label={tr(`撤销 ${roleTxt} 链接`, `Revoke ${roleTxt} link`)}
              title={tr('撤销链接', 'Revoke link')}
              onClick={() => setConfirming(true)}
              data-testid={`collab-link-revoke-${l.token}`}
            >
              <Trash2 aria-hidden />
            </Button>
          )
        )}
      </div>
      <code className="truncate font-mono text-xs text-fg-muted" aria-label={tr('链接地址', 'Link URL')}>{l.url.replace(/^https?:\/\//, '')}</code>
      {accepted.length === 0 ? (
        <span className="text-xs text-fg-muted" data-testid={`collab-link-accepted-none-${l.token}`}>{tr('尚无人经此链接进入', 'No one has joined via this link yet')}</span>
      ) : (
        <>
          <button
            type="button"
            className={cn('inline-flex min-h-xs-control items-center gap-1 self-start rounded-sm text-xs text-fg-muted hover:text-fg', FOCUS_RING)}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((o) => !o)}
            data-testid={`collab-link-accepted-toggle-${l.token}`}
          >
            <ChevronDown className={cn('size-3.5 transition-transform motion-reduce:transition-none', open ? 'rotate-0' : '-rotate-90')} aria-hidden />
            <span className="tabular-nums text-fg">{accepted.length}</span> {tr('人经此链接进入', 'joined via this link')}
          </button>
          {open && (
            <ul id={listId} className="flex flex-col divide-y divide-border" aria-label={tr('经此链接进入的人', 'Users who joined via this link')} data-testid={`collab-link-accepted-${l.token}`}>
              {accepted.map((a) => {
                const name = a.display_name || a.email
                return (
                  <li key={a.user_id} className="flex min-h-md-control items-center gap-2 text-xs">
                    <Avatar name={name} user={a} />
                    <span className="min-w-0 flex-1 truncate text-fg" title={name}>{name}</span>
                    <span className="shrink-0 text-fg-muted">{fmtSeen(a.accepted_at, undefined, locale)}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </li>
  )
}
