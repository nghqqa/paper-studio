import { useState } from 'react'
import { ShieldCheck, UserRoundX, UserRoundCheck, Users, X } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { getLocale, tr, useI18n, type Locale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { userColor } from '@/lib/colors'
import { PAPER_USER_TITLES, shownUserTitle, userTitleLabel, type AdminUser, type AdminUserIn, type UserTitle } from '@/types/account'

export interface MemberTableProps {
  rows: AdminUser[]
  /** 当前登录用户 id：不能禁用自己 / 撤销自己的超管 */
  selfId: string | null
  loading: boolean
  unavailable: boolean
  error: string | null
  onUpdate(userId: string, patch: AdminUserIn): void
  mobile?: boolean
}

export function fmtLastLogin(iso: string | null, locale: Locale = getLocale()): string {
  if (!iso) return tr('从未登录', 'Never', locale)
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const diff = Date.now() - d.getTime()
  const day = 86_400_000
  if (diff < 3_600_000) return tr('1 小时内', '< 1h ago', locale)
  if (diff < day) {
    const hrs = Math.floor(diff / 3_600_000)
    return tr(`${hrs} 小时前`, `${hrs}h ago`, locale)
  }
  if (diff < 30 * day) {
    const days = Math.floor(diff / day)
    return tr(`${days} 天前`, `${days}d ago`, locale)
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const NONE = '__none__'

function MemberAvatar({ u, size }: { u: AdminUser; size: 'sm' | 'md' }) {
  return <Avatar size={size} name={u.display_name || u.email} color={userColor(u)} className={cn(!u.is_active && 'opacity-40')} aria-hidden />
}

function TitleSelect({ u, disabled, mobile, onChange }: { u: AdminUser; disabled: boolean; mobile: boolean; onChange(t: UserTitle): void }) {
  const { locale, tr } = useI18n()
  return (
    <Select value={shownUserTitle(u.title) || NONE} disabled={disabled} onValueChange={(v) => onChange((v === NONE ? '' : v) as UserTitle)}>
      <SelectTrigger size={mobile ? 'lg' : 'sm'} className={mobile ? 'w-full' : 'w-28'} aria-label={tr(`${u.email} 的头衔`, `Title for ${u.email}`)} data-testid="member-title">
        <SelectValue placeholder={tr('无头衔', 'No title')} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{tr('无头衔', 'No title')}</SelectItem>
        {PAPER_USER_TITLES.map((t) => (
          <SelectItem key={t} value={t}>
            {userTitleLabel(t, locale)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ActiveBadge({ active }: { active: boolean }) {
  const { tr } = useI18n()
  return (
    <Badge tone={active ? 'ok' : 'neutral'}>
      {active ? tr('正常', 'Active') : tr('已禁用', 'Disabled')}
    </Badge>
  )
}

/**
 * 成员列表：头像 · 邮箱 / 显示名 · 头衔（Select）· 角色 · 最近登录 · 状态 · 启用 / 禁用。
 * 与案件台账同一 Table 原语（只有横线、36 表头 / 40 行）；375 转卡片（同一份 rows）。
 * 对自己、对最后一位可用管理员的禁用 / 降级开关禁用（后端同样 409，这里只是不让人点了再报错）。
 */
export function MemberTable({ rows, selfId, loading, unavailable, error, onUpdate, mobile = false }: MemberTableProps) {
  const { locale, tr } = useI18n()
  // 高权限动作（授/撤超管、禁用账号）一键即写，与案内「移除成员」同规两阶确认；「启用」是恢复向不设防
  const [armed, setArmed] = useState<{ id: string; label: string; patch: AdminUserIn } | null>(null)
  if (loading && rows.length === 0 && !unavailable && !error) {
    return (
      <div className="grid gap-2" role="status" aria-label={tr('正在加载成员', 'Loading members')} data-testid="member-table-empty">
        <Skeleton className="h-row w-full" />
        <Skeleton className="h-row w-full" />
        <Skeleton className="h-row w-2/3" />
      </div>
    )
  }
  if (unavailable || error || rows.length === 0) {
    const title = unavailable ? tr('成员接口尚未实现', 'Member API Not Implemented') : error ? tr('成员列表加载失败', 'Failed to Load Members') : tr('还没有成员', 'No Members Yet')
    const reason = unavailable
      ? tr('成员管理暂不可用，请稍后重试。', 'Member management is unavailable. Please try again later.')
      : error
        ? error
        : tr('新成员注册后会出现在这里；在论文项目的「协作」中邀请合作者。', 'Registered members appear here. Invite collaborators from a paper\'s Collaboration drawer.')
    return <EmptyState icon={Users} size="sm" title={title} reason={reason} role="status" data-testid="member-table-empty" className="rounded-md border border-dashed border-border" />
  }

  const admins = rows.filter((u) => u.is_superuser && u.is_active)
  const lastAdminId = admins.length === 1 ? admins[0].id : null
  const actions = (u: AdminUser) => {
    const self = u.id === selfId
    const locked = self || u.id === lastAdminId
    if (armed?.id === u.id) {
      return (
        <span className="flex shrink-0 items-center gap-1" role="group" aria-label={tr(`确认${armed.label}：${u.email}`, `Confirm ${armed.label} for ${u.email}`)}>
          <span className="text-xs text-danger-fg">{armed.label}{tr('？', '?')}</span>
          <Button variant="danger" size="xs" onClick={() => { const patch = armed.patch; setArmed(null); onUpdate(u.id, patch) }} data-testid={`member-confirm-${u.id}`}>
            {tr('确认', 'Confirm')}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label={tr('取消', 'Cancel')} onClick={() => setArmed(null)} data-testid={`member-cancel-${u.id}`}>
            <X aria-hidden />
          </Button>
        </span>
      )
    }
    return (
      <div className={cn('flex items-center', mobile ? 'w-full gap-group-m [&>button]:flex-1' : 'gap-1')}>
        <Button
          variant="ghost"
          size={mobile ? 'md' : 'sm'}
          disabled={locked}
          onClick={() => setArmed({ id: u.id, label: u.is_superuser ? tr('撤销超管', 'Revoke Admin') : tr('授予超管', 'Grant Admin'), patch: { is_superuser: !u.is_superuser } })}
          aria-pressed={u.is_superuser}
          aria-label={u.is_superuser ? tr(`撤销超级管理员：${u.email}`, `Revoke admin for ${u.email}`) : tr(`设为超级管理员：${u.email}`, `Grant admin to ${u.email}`)}
          data-testid="member-toggle-super"
        >
          <ShieldCheck aria-hidden className={cn(u.is_superuser ? 'text-link' : 'text-fg-muted')} />
          {u.is_superuser ? tr('管理员', 'Admin') : tr('成员', 'Member')}
        </Button>
        <Button
          variant="secondary"
          size={mobile ? 'md' : 'sm'}
          disabled={locked}
          onClick={() => (u.is_active ? setArmed({ id: u.id, label: tr('禁用账号', 'Disable Account'), patch: { is_active: false } }) : onUpdate(u.id, { is_active: true }))}
          aria-label={u.is_active ? tr(`禁用：${u.email}`, `Disable ${u.email}`) : tr(`启用：${u.email}`, `Enable ${u.email}`)}
          data-testid="member-toggle-active"
        >
          {u.is_active ? <UserRoundX aria-hidden /> : <UserRoundCheck aria-hidden />}
          {u.is_active ? tr('禁用', 'Disable') : tr('启用', 'Enable')}
        </Button>
      </div>
    )
  }

  if (mobile) {
    return (
      <ul className="grid gap-cards-m" data-slot="MemberTable" data-variant="mobile" data-testid="member-table" aria-busy={loading || undefined}>
        {rows.map((u) => (
          <li key={u.id} className={cn('grid gap-group-m rounded-md border border-border bg-panel p-card-m', !u.is_active && 'opacity-70')} data-testid="member-row" data-active={u.is_active}>
            <div className="flex items-center gap-3">
              <MemberAvatar u={u} size="md" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-base font-medium text-fg-strong" title={u.display_name || u.email}>{u.display_name || u.email}</div>
                <div className="truncate text-xs text-fg-muted" title={u.email}>{u.email}</div>
              </div>
              <ActiveBadge active={u.is_active} />
            </div>
            <TitleSelect u={u} disabled={loading} mobile onChange={(t) => onUpdate(u.id, { title: t })} />
            <div className="text-xs text-fg-muted">{tr('最近登录', 'Last login')} · {fmtLastLogin(u.last_login_at, locale)}</div>
            {actions(u)}
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="rounded-md border border-border bg-panel" data-slot="MemberTable" data-variant="desktop">
      <Table data-testid="member-table" aria-busy={loading || undefined}>
        <TableHeader className="bg-panel">
          <TableRow className="hover:bg-transparent">
            <TableHead>{tr('成员', 'Member')}</TableHead>
            <TableHead className="w-36">{tr('头衔', 'Title')}</TableHead>
            <TableHead className="w-32">{tr('最近登录', 'Last Login')}</TableHead>
            <TableHead className="w-24">{tr('状态', 'Status')}</TableHead>
            <TableHead className="w-56 text-right">{tr('操作', 'Actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((u) => (
            <TableRow key={u.id} className={cn(!u.is_active && 'text-fg-muted')} data-testid="member-row" data-active={u.is_active}>
              <TableCell>
                <div className="flex items-center gap-3">
                  <MemberAvatar u={u} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-fg-strong" title={u.display_name || u.email}>{u.display_name || u.email}</div>
                    {u.display_name && <div className="truncate text-xs text-fg-muted" title={u.email}>{u.email}</div>}
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <TitleSelect u={u} disabled={loading} mobile={false} onChange={(t) => onUpdate(u.id, { title: t })} />
              </TableCell>
              <TableCell className="text-xs tabular-nums text-fg-muted">{fmtLastLogin(u.last_login_at, locale)}</TableCell>
              <TableCell>
                <ActiveBadge active={u.is_active} />
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end">{actions(u)}</div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
