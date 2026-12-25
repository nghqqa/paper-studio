import {
  BarChart3,
  BookOpen,
  Eye,
  EyeOff,
  FilePenLine,
  Lock,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Reply,
  Settings2,
  Sparkles,
  SquareFunction,
  Users,
  X,
} from 'lucide-react'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { NotificationBell } from '@/components/shell/NotificationBell'
import { PresenceAvatars } from '@/components/shell/PresenceAvatars'
import { Button } from '@/components/ui/button'
import type { LatexFileInfo } from '@/lib/api/latex'
import type { PresencePeer } from '@/lib/api/presence'
import { brandName, useI18n } from '@/lib/i18n'
import type { CollabStatus } from '../latexCollabClient'

export type LatexSideTab = 'comments' | 'library' | 'proposals' | 'rebuttal' | null

export function LatexTopBar({
  title,
  engine,
  main,
  canEdit,
  hasActiveFile = true,
  fileLoading = false,
  dirty,
  saving,
  building,
  canceling = false,
  permLost,
  autoBuild,
  sideTab,
  settingsOpen,
  files,
  onShare,
  onToggleSideTab,
  onToggleAutoBuild,
  onSaveNow,
  onBuildNow,
  onCancelBuild,
  onToggleSettings,
  onApplySettings,
  onOpenFigures,
  onLeaveDashboard,
  peers = [],
  selfClientId,
  collabStatus,
  collabPeerCount = 1,
  trackChanges = false,
  trackChangesLocked = false,
  onToggleTrackChanges,
}: {
  title: string
  engine: string
  main: string
  canEdit: boolean
  hasActiveFile?: boolean
  fileLoading?: boolean
  dirty: boolean
  saving: boolean
  building: boolean
  canceling?: boolean
  permLost: boolean
  autoBuild: boolean
  sideTab: LatexSideTab
  settingsOpen: boolean
  files: LatexFileInfo[]
  onShare: () => void
  onToggleSideTab: (tab: Exclude<LatexSideTab, null>) => void
  onToggleAutoBuild: () => void
  onSaveNow: () => void
  onBuildNow: () => void
  onCancelBuild: () => void
  onToggleSettings: () => void
  onApplySettings: (nextMain: string, nextEngine: string) => Promise<void>
  onOpenFigures?: () => void
  onLeaveDashboard?: () => void | Promise<void>
  peers?: PresencePeer[]
  selfClientId?: string
  collabStatus?: CollabStatus
  collabPeerCount?: number
  trackChanges?: boolean
  trackChangesLocked?: boolean
  onToggleTrackChanges?: () => void
}) {
  const { tr, locale } = useI18n()
  const statusDotClass =
    collabStatus === 'connected'
      ? 'bg-ok-dot'
      : collabStatus === 'reconnecting' || collabStatus === 'connecting'
        ? 'bg-warn-dot'
        : 'bg-fg-subtle'
  const statusLabel =
    collabStatus === 'connected'
      ? tr(`实时协同中 · ${collabPeerCount} 人`, `Live · ${collabPeerCount}`)
      : collabStatus === 'reconnecting'
        ? tr('断线重连中，已暂存本地草稿', 'Reconnecting (draft saved locally)')
        : collabStatus === 'connecting'
          ? tr('正在连接协同…', 'Connecting…')
          : tr('离线降级保存模式', 'Offline fallback save')
  return (
    <header className="flex min-h-14 w-full min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-3 py-2" data-testid="latex-topbar">
      <div className="flex min-w-0 max-w-full flex-1 items-center gap-2 lg:flex-initial">
        <a
          className="latex-brand shrink-0"
          href="#/"
          aria-label={tr('返回项目列表', 'Back to papers')}
          onClick={(e) => {
            if (!onLeaveDashboard) return
            e.preventDefault()
            void onLeaveDashboard()
          }}
        >
          <img src="/logo-mark.svg" alt="" />
          {brandName(locale)}
        </a>
        <SquareFunction aria-hidden className="hidden size-4 shrink-0 text-fg-muted sm:block" />
        <h1 className="min-w-0 truncate text-sm font-semibold text-fg-strong" title={title}>
          {title}
        </h1>
        <span className="hidden shrink-0 rounded bg-panel px-1.5 py-0.5 text-xs font-normal text-fg-muted md:inline-block">
          LaTeX · {engine} · {main}
        </span>
      </div>
      <div
        className="flex w-full min-w-0 max-w-full flex-col gap-1.5 lg:ml-auto lg:w-auto lg:flex-row lg:flex-wrap lg:items-center lg:gap-2"
        data-testid="latex-topbar-actions"
      >
        <div
          role="toolbar"
          aria-label={tr('辅助工具', 'Workbench tools')}
          className="latex-topbar-secondary flex min-w-0 max-w-full items-center gap-1 overflow-x-auto lg:flex-wrap lg:overflow-visible lg:gap-2"
        >
          <PresenceAvatars peers={peers} selfClientId={selfClientId} />
          {collabStatus && (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-app px-2 py-0.5 text-2xs font-medium text-fg-muted"
              data-testid="latex-collab-status"
              data-status={collabStatus}
              title={statusLabel}
            >
              <span aria-hidden className={`size-1.5 rounded-full ${statusDotClass}`} />
              <span className="whitespace-nowrap">{statusLabel}</span>
            </span>
          )}
          {onToggleTrackChanges && (
            <Button
              variant={trackChanges ? 'secondary' : 'ghost'}
              size="sm"
              disabled={trackChangesLocked}
              onClick={onToggleTrackChanges}
              aria-pressed={trackChanges}
              data-testid="latex-track-changes-toggle"
              title={
                trackChangesLocked
                  ? tr('审阅者角色已锁定在建议模式，修改将以人工建议提交审阅', 'Reviewer role is locked to Suggesting mode; edits submit as human suggestions')
                  : trackChanges
                    ? tr('建议模式已开启：输入将生成待采纳人工建议（不直接改写正文）', 'Suggesting mode ON: edits become proposals for review')
                    : tr('编辑模式：点击切换至建议模式（Track Changes）', 'Editing mode: click to switch to Suggesting mode (Track Changes)')
              }
            >
              {trackChangesLocked ? (
                <Lock aria-hidden className="size-3.5" />
              ) : (
                <FilePenLine aria-hidden className="size-3.5" />
              )}
              {trackChanges ? tr('建议模式', 'Suggesting') : tr('编辑模式', 'Editing')}
            </Button>
          )}
          {onOpenFigures && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onOpenFigures}
              data-testid="latex-figures-toggle"
              title={tr('科研绘图与方法图', 'Scientific figures & diagrams')}
            >
              <BarChart3 aria-hidden className="size-4" />
              {tr('图表', 'Figures')}
            </Button>
          )}
          <LanguageToggle />
          <NotificationBell />
          <Button
            variant="ghost"
            size="sm"
            onClick={onShare}
            data-testid="latex-share"
            title={tr('邀请导师与协作者（导师按行批注，学生回复；抽屉内按角色显示可执行操作）', 'Invite advisors and collaborators (inline comments & role-based permissions)')}
          >
            <Users aria-hidden className="size-4" />
            {tr('分享', 'Share')}
          </Button>
          <Button
            variant={sideTab === 'comments' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => onToggleSideTab('comments')}
            aria-pressed={sideTab === 'comments'}
            data-testid="latex-comments-toggle"
            title={tr('批注侧栏', 'Comments sidebar')}
          >
            <MessageSquarePlus aria-hidden className="size-4" />
            {tr('批注', 'Comments')}
          </Button>
          <Button
            variant={sideTab === 'library' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => onToggleSideTab('library')}
            aria-pressed={sideTab === 'library'}
            data-testid="latex-library-toggle"
            title={tr('文献管理（导入 / DOI·arXiv 查询 / 引用插入 / 去重）', 'Reference library (Import / DOI·arXiv lookup / Insert cite / Deduplicate)')}
          >
            <BookOpen aria-hidden className="size-4" />
            {tr('文献', 'Refs')}
          </Button>
          <Button
            variant={sideTab === 'proposals' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => onToggleSideTab('proposals')}
            aria-pressed={sideTab === 'proposals'}
            data-testid="latex-proposals-toggle"
            title={tr('论文助手（精读 / 写作 / 润色 / 去AI味 → 差异审阅 → 安全采纳）', 'Paper Assistant (Read / Write / Polish / De-AI → Diff review → Safe apply)')}
          >
            <Sparkles aria-hidden className="size-4" />
            {tr('论文助手', 'AI Assistant')}
          </Button>
          <Button
            variant={sideTab === 'rebuttal' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => onToggleSideTab('rebuttal')}
            aria-pressed={sideTab === 'rebuttal'}
            data-testid="latex-rebuttal-toggle"
            title={tr('审稿回复信（意见拆条 / 进度跟踪 / AI 草稿 / 导出 Response Letter）', 'Rebuttal Letter (Split points / Track progress / AI drafts / Export)')}
          >
            <Reply aria-hidden className="size-4" />
            {tr('回复信', 'Rebuttal')}
          </Button>
          {canEdit && (
            <Button
              variant={autoBuild ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onToggleAutoBuild}
              aria-pressed={autoBuild}
              data-testid="latex-auto-toggle"
              title={
                autoBuild
                  ? tr('自动保存与自动编译均开启；点击仅关闭自动编译（自动保存保持开启）', 'Auto-save and auto-build are on; click to disable auto-build only')
                  : tr('自动编译已关（自动保存仍会在停顿后进行）；点击重新开启', 'Auto-build is off (auto-save stays active); click to re-enable')
              }
            >
              {autoBuild ? <Eye aria-hidden className="size-4" /> : <EyeOff aria-hidden className="size-4" />}
              {tr('自动编译', 'Auto-build')}
            </Button>
          )}
        </div>
        <div
          className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 lg:gap-2"
          data-testid="latex-topbar-primary"
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (onLeaveDashboard) void onLeaveDashboard()
              else window.location.assign('#/')
            }}
            data-testid="latex-back"
          >
            {tr('所有项目', 'All Papers')}
          </Button>
          {canEdit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onSaveNow}
              disabled={!dirty || saving || permLost || fileLoading || !hasActiveFile}
              data-testid="latex-save"
              title={permLost ? tr('当前账号无写入权限', 'No write permission for this account') : undefined}
            >
              {tr('保存', 'Save')}{dirty ? ' *' : ''}
            </Button>
          )}
          <Button size="sm" onClick={onBuildNow} disabled={building} data-testid="latex-build">
            {building ? <RefreshCw aria-hidden className="size-4 animate-spin" /> : <Play aria-hidden className="size-4" />}
            {tr('编译', 'Build')}
          </Button>
          {building && (
            <Button
              variant="ghost"
              size="sm"
              disabled={canceling}
              onClick={onCancelBuild}
              data-testid="latex-build-cancel"
              title={tr('终止编译进程，保留已有产物', 'Stop current build while keeping existing artifacts')}
            >
              <X aria-hidden className="size-4" />
              {canceling ? tr('取消中…', 'Canceling…') : tr('取消', 'Cancel')}
            </Button>
          )}
          {canEdit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onToggleSettings}
              data-testid="latex-settings-toggle"
              title={tr('主文件与编译引擎', 'Main file and compiler engine')}
            >
              <Settings2 aria-hidden className="size-4" />
              {tr('编译设置', 'Settings')}
            </Button>
          )}
        </div>
      </div>
      {settingsOpen && (
        <div className="flex w-full flex-wrap items-center gap-3 border-t border-border bg-panel px-4 py-3 text-sm" data-testid="latex-settings">
          <label className="flex items-center gap-2">
            <span className="text-xs text-fg-muted">{tr('主文件', 'Main file')}</span>
            <select
              className="rounded-sm border border-border bg-app px-2 py-1 text-xs"
              value={main}
              onChange={(e) => void onApplySettings(e.target.value, engine)}
              data-testid="latex-settings-main"
            >
              {files
                .filter((f) => f.path.toLowerCase().endsWith('.tex'))
                .map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.path}
                  </option>
                ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-xs text-fg-muted">{tr('引擎', 'Engine')}</span>
            <select
              className="rounded-sm border border-border bg-app px-2 py-1 text-xs"
              value={engine}
              onChange={(e) => void onApplySettings(main, e.target.value)}
              data-testid="latex-settings-engine"
            >
              <option value="pdflatex">pdfLaTeX</option>
              <option value="xelatex">{tr('XeLaTeX（中文推荐）', 'XeLaTeX (CJK recommended)')}</option>
              <option value="lualatex">LuaLaTeX</option>
            </select>
          </label>
          <span className="text-2xs text-fg-muted">
            {tr('保存后立即持久化；旧构建将标记为「旧配置」。中文工程建议 XeLaTeX。', 'Saved immediately; older builds are marked stale. Use XeLaTeX for CJK projects.')}
          </span>
        </div>
      )}
    </header>
  )
}
