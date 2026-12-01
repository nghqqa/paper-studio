import { useEffect } from 'react'
import { Building2, FilePlus2, FolderOpen, Keyboard, LayoutGrid, ScrollText, UserRound } from 'lucide-react'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from '@/components/ui/command'
import { useIsDesktop } from '@/hooks/useMisc'
import { goAccount, goAdmin, goAudit, goDashboard, goWorkbench } from '@/lib/hash'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'

/** ⌘K 全局命令面板：搜索论文项目、页面导航与快捷动作 */
export function CommandPalette() {
  const { tr } = useI18n()
  const open = useStudio((s) => s.dialog === 'palette')
  const projects = useStudio((s) => s.projects)
  const superuser = useStudio((s) => s.user?.is_superuser)
  const closeDialog = useStudio((s) => s.closeDialog)
  const isDesktop = useIsDesktop()

  useEffect(() => {
    if (open && projects.length === 0) void useStudio.getState().loadProjects()
  }, [open, projects.length])

  const run = (fn: () => void) => () => {
    closeDialog()
    fn()
  }

  return (
    <CommandDialog open={open} onOpenChange={(v) => (v ? undefined : closeDialog())} title={tr('命令面板', 'Command Palette')} data-testid="command-palette">
      <CommandInput placeholder={tr('搜索项目、页面或动作…', 'Search papers, pages, or actions…')} aria-label={tr('命令面板搜索', 'Search command palette')} />
      <CommandList>
        <CommandEmpty>{tr('没有匹配项', 'No matching results')}</CommandEmpty>
        <CommandGroup heading={tr('论文项目', 'Papers')}>
          {projects.map((p) => (
            <CommandItem
              key={p.id}
              value={`case:${p.id}`}
              keywords={[p.title, p.submission?.venue ?? '', p.id]}
              onSelect={run(() => goWorkbench(p.id))}
              data-testid={`palette-case-${p.id}`}
            >
              <FolderOpen aria-hidden />
              <span className="truncate">{p.title || p.id}</span>
              <span className="ml-auto truncate text-xs text-muted-foreground">
                {p.submission?.venue}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading={tr('页面', 'Pages')}>
          <CommandItem
            value="page:dashboard"
            keywords={tr('项目,论文,工作台,首页', 'papers,projects,dashboard,home').split(',')}
            onSelect={run(() => goDashboard())}
            data-testid="palette-dashboard"
          >
            <LayoutGrid aria-hidden />
            <span>{tr('项目列表', 'Papers')}</span>
          </CommandItem>
          <CommandItem
            value="page:account"
            keywords={tr('个人资料,账号,account', 'profile,account,user').split(',')}
            onSelect={run(() => goAccount())}
            data-testid="palette-account"
          >
            <UserRound aria-hidden />
            <span>{tr('个人资料', 'Profile')}</span>
          </CommandItem>
          {superuser && (
            <CommandItem
              value="page:admin"
              keywords={tr('平台,管理,admin', 'platform,admin,management').split(',')}
              onSelect={run(() => goAdmin())}
              data-testid="palette-admin"
            >
              <Building2 aria-hidden />
              <span>{tr('平台管理', 'Admin')}</span>
            </CommandItem>
          )}
          {superuser && (
            <CommandItem
              value="page:audit"
              keywords={tr('审计日志,audit,留痕,操作记录', 'audit,log,activity,history').split(',')}
              onSelect={run(() => goAudit())}
              data-testid="palette-audit"
            >
              <ScrollText aria-hidden />
              <span>{tr('审计日志', 'Audit Log')}</span>
            </CommandItem>
          )}
        </CommandGroup>
        <CommandGroup heading={tr('动作', 'Actions')}>
          <CommandItem
            value="act:create"
            keywords={tr('新建论文,创建项目,create', 'new paper,create project,new').split(',')}
            onSelect={run(() => useStudio.getState().openDialog('create'))}
            data-testid="palette-create"
          >
            <FilePlus2 aria-hidden />
            <span>{tr('新建论文项目', 'New Paper')}</span>
          </CommandItem>
          {isDesktop && (
            <CommandItem
              value="act:shortcuts"
              keywords={tr('快捷键,help,帮助', 'shortcuts,help,hotkeys').split(',')}
              onSelect={run(() => useStudio.getState().openDialog('shortcuts'))}
              data-testid="palette-shortcuts"
            >
              <Keyboard aria-hidden />
              <span>{tr('快捷键速查', 'Keyboard Shortcuts')}</span>
              <CommandShortcut>?</CommandShortcut>
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
