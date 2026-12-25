import { useEffect, useMemo, useRef, useState } from 'react'
import { Archive, ArrowDownUp, BookOpen, CalendarDays, Check, ChevronDown, Columns3, Download, FileText, Filter, FolderOpen, Grid2X2, Image, Kanban, LayoutTemplate, List, Loader2, Package, Pencil, Plus, Rows3, Search, Sparkles, Tag, Trash2, Upload, UserRound, Users, X } from 'lucide-react'
import { UserMenu } from '@/components/auth/UserMenu'
import { ScientificFigures } from '@/components/figures/ScientificFigures'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { NewPaperProjectDialog } from '@/components/shell/NewPaperProjectDialog'
import { NotificationBell } from '@/components/shell/NotificationBell'
import { Toasts } from '@/components/shell/Toasts'
import { ImportDialog } from '@/components/latex/ImportDialog'
import { archiveApi } from '@/lib/api/archive'
import { deadlinesApi } from '@/lib/api/deadlines'
import { brandName, useI18n } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { pageTitle } from '@/lib/brand'
import { csvDateStamp, downloadCsv, toCsv } from '@/lib/csv'
import { downloadFile } from '@/lib/download'
import { coreApi } from '@/lib/api/core'
import { latexApi } from '@/lib/api/latex'
import { lifecycleApi } from '@/lib/api/lifecycle'
import { wordApi } from '@/lib/api/word'
import { fmtRelative, fmtRelativeWords, fmtFull } from '@/lib/format'
import { projectHash } from '@/lib/hash'
import type { ProjectSummary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useStudio, type DashScope } from '@/store'
import { RowActions } from './RowActions'
import { DeadlineCalendar } from './DeadlineCalendar'
import { PaperProjectInfo } from './PaperProjectInfo'
import { SharedAssetsView } from './SharedAssetsView'
import {
  deadlineDays,
  formatLabel,
  groupPaperRows,
  PAPER_GROUPS,
  PAPER_SORTS,
  PAPER_STAGES,
  paperOwner,
  paperOwnerKey,
  paperStage,
  paperTags,
  sortPaperRows,
  stageLabel,
  type PaperGroup,
  type PaperSort,
  type PaperStage,
} from './paperProjects'
import './paper-dashboard.css'

type Area = 'projects' | 'venues' | 'figures' | 'assets'
type Quick = '' | 'soon' | 'overdue' | 'missing'
const SCOPES: { id: DashScope; zh: string; en: string; icon: typeof Grid2X2 }[] = [
  { id: 'all', zh: '所有项目', en: 'All Papers', icon: Grid2X2 },
  { id: 'mine', zh: '我的项目', en: 'My Papers', icon: UserRound },
  { id: 'shared', zh: '与我共享', en: 'Shared with Me', icon: Users },
  { id: 'archived', zh: '归档项目', en: 'Archived', icon: Archive },
  { id: 'trash', zh: '回收站', en: 'Trash', icon: Trash2 },
]
const COLUMNS = [
  { id: 'stage', zh: '写作阶段', en: 'Stage' },
  { id: 'owner', zh: '负责人', en: 'Owner' },
  { id: 'venue', zh: '投稿目标', en: 'Venue' },
  { id: 'field', zh: '学科领域', en: 'Field' },
  { id: 'rank', zh: '等级分区', en: 'Rank' },
  { id: 'deadline', zh: '投稿截止', en: 'Deadline' },
  { id: 'tags', zh: '标签', en: 'Tags' },
  { id: 'modified', zh: '最后修改', en: 'Modified' },
] as const
type Column = typeof COLUMNS[number]['id']
type Columns = Record<Column, boolean>
const DEFAULT_COLUMNS: Columns = { stage: true, owner: true, venue: true, field: false, rank: false, deadline: true, tags: false, modified: true }
const PREFS_KEY = 'paper-project-view-v2'
function readPreferences(): { compact: boolean; columns: Columns } {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
    return { compact: stored.compact === true, columns: Object.fromEntries(COLUMNS.map(({ id }) => [id, typeof stored.columns?.[id] === 'boolean' ? stored.columns[id] : DEFAULT_COLUMNS[id]])) as Columns }
  } catch { return { compact: false, columns: DEFAULT_COLUMNS } }
}

/** Independent of legacy board stages, tags and view preferences. */
export function paperScopeRows(projects: ProjectSummary[], scope: DashScope, authOff: boolean): ProjectSummary[] {
  return projects.filter((p) => {
    const state = p.list_state ?? 'active'
    if (scope === 'archived') return state === 'archived'
    if (scope === 'trash') return state === 'trashed'
    if (state !== 'active') return false
    if (scope === 'mine') return authOff || p.my_role === 'owner'
    if (scope === 'shared') return !authOff && p.my_role != null && p.my_role !== 'owner'
    return true
  })
}
function Format({ row }: { row: ProjectSummary }) {
  const { locale } = useI18n()
  return <span className="paper-format" data-format={row.source_format}>{formatLabel(row, locale)}</span>
}
function Stage({ row }: { row: ProjectSummary }) {
  const { locale } = useI18n()
  return <span className="paper-stage" data-stage={paperStage(row)}>{stageLabel(paperStage(row), locale)}</span>
}

export function PaperDashboard() {
  const projects = useStudio((s) => s.projects)
  const loading = useStudio((s) => s.dashLoading)
  const error = useStudio((s) => s.projectsError)
  const load = useStudio((s) => s.loadDashboard)
  const authOff = useStudio((s) => s.authStatus === 'off')
  const user = useStudio((s) => s.user)
  const dialog = useStudio((s) => s.dialog)
  const openDialog = useStudio((s) => s.openDialog)
  const closeDialog = useStudio((s) => s.closeDialog)
  const scope = useStudio((s) => s.dashScope)
  const setScope = useStudio((s) => s.setDashScope)
  const setListState = useStudio((s) => s.setListState)
  const deleteProject = useStudio((s) => s.deleteProject)
  const density = useStudio((s) => s.density)
  const setDensity = useStudio((s) => s.setDensity)
  const { locale, t, tr } = useI18n()
  const archiveInput = useRef<HTMLInputElement>(null)
  const [area, setArea] = useState<Area>('projects')
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState('all')
  const [stage, setStage] = useState('all')
  const [tag, setTag] = useState('')
  const [owner, setOwner] = useState('')
  const [quick, setQuick] = useState<Quick>('')
  const [sort, setSort] = useState<PaperSort>('recent')
  const [group, setGroup] = useState<PaperGroup>('none')
  const [venueMode, setVenueMode] = useState<'list' | 'calendar'>('list')
  const [viewPref, setView] = useState<'list' | 'board'>('list')
  // 看板=写作生命周期管理，只对活水项目有意义；归档/回收站是死态平铺列表，强制列表视图
  const boardable = scope !== 'archived' && scope !== 'trash'
  const view = boardable ? viewPref : 'list'
  // 密度联动（C2）：首次使用（从未写过本地偏好）时继承全局密度；已有本地偏好则本地优先。
  // 「紧凑」按钮双向写（本地 + 全局），账号页改密度经 effect 镜像回本地，两处始终一致。
  const [prefs, setPrefs] = useState(() => {
    try {
      if (localStorage.getItem(PREFS_KEY) === null) return { ...readPreferences(), compact: useStudio.getState().density === 'compact' }
    } catch {
      return { ...readPreferences(), compact: useStudio.getState().density === 'compact' }
    }
    return readPreferences()
  })
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [editing, setEditing] = useState<ProjectSummary | null>(null)
  const [dragProjectId, setDragProjectId] = useState<string | null>(null)
  const [dragOverStage, setDragOverStage] = useState<PaperStage | null>(null)
  const [stageSavingId, setStageSavingId] = useState<string | null>(null)

  async function moveBoardStage(row: ProjectSummary, nextStage: PaperStage) {
    if (!writable(row)) {
      useStudio.getState().toast(tr('需要编辑以上权限才能调整论文阶段', 'Editor permission or higher is required to update the paper stage'), 'error')
      return
    }
    if (paperStage(row) === nextStage || stageSavingId === row.id) return
    setStageSavingId(row.id)
    try {
      await coreApi.saveSettings(row.id, {
        title: row.title,
        submission: {
          ...row.submission,
          stage: nextStage === 'unset' ? '' : nextStage,
        },
      })
      await load()
      useStudio.getState().toast(tr(`已将「${row.title || row.id}」移至 ${stageLabel(nextStage, locale)}`, `Moved "${row.title || row.id}" to ${stageLabel(nextStage, locale)}`), 'info')
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setStageSavingId(null)
    }
  }
  const search = useRef<HTMLInputElement>(null)
  const scopeEntry = SCOPES.find((s) => s.id === scope)!
  const title = area === 'venues' ? t('nav.venues') : area === 'figures' ? t('nav.figures') : area === 'assets' ? t('nav.assets') : tr(scopeEntry.zh, scopeEntry.en)
  useEffect(() => { void load() }, [load])
  useEffect(() => { document.title = pageTitle(title, locale) }, [title, locale])
  useEffect(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* optional preferences */ } }, [prefs])
  // 账号页等外部入口切换全局密度时，镜像到本页紧凑偏好（双向同步的另一半）。
  // prevRef 守卫：首渲染不镜像——本地已有偏好的老用户（compact=true + 全局 comfortable）
  // 不会被 mount 时的无关 effect 翻掉，只有密度真正变化后才跟随。
  const prevDensityRef = useRef(density)
  useEffect(() => {
    if (prevDensityRef.current === density) return
    prevDensityRef.current = density
    const compact = density === 'compact'
    setPrefs((p) => p.compact === compact ? p : { ...p, compact })
  }, [density])
  useEffect(() => {
    const focusSearch = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || (e.target as Element)?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return
      e.preventDefault(); search.current?.focus()
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])
  const base = paperScopeRows(projects, area === 'venues' ? 'all' : scope, authOff)
  const tags = [...new Set(base.flatMap(paperTags))].sort((a, b) => a.localeCompare(b, locale === 'en' ? 'en' : 'zh-CN'))
  const owners = [...new Map(base.map((r) => [paperOwnerKey(r, authOff), { key: paperOwnerKey(r, authOff), label: paperOwner(r, authOff, locale) }])).values()]
  const matchesQuick = (r: ProjectSummary, value: Quick) => {
    const days = deadlineDays(r.submission?.deadline)
    if (value === 'missing') return !r.submission?.venue?.trim()
    if (!value) return true
    if (paperStage(r) === 'accepted' || days == null) return false
    return value === 'soon' ? days >= 0 && days <= 7 : days < 0
  }
  const rows = useMemo(() => sortPaperRows(base.filter((p) => {
    const q = query.trim().toLowerCase()
    return (!q || [p.title, p.submission?.venue, p.submission?.field, p.submission?.rank, ...paperTags(p)].some((x) => x?.toLowerCase().includes(q)))
      && (format === 'all' || p.source_format === format) && (stage === 'all' || paperStage(p) === stage)
      && (!tag || paperTags(p).includes(tag)) && (!owner || paperOwnerKey(p, authOff) === owner) && matchesQuick(p, quick)
  }), sort, locale), [base, query, format, stage, tag, owner, quick, sort, authOff, locale])
  const selectedRows = rows.filter((r) => selected.includes(r.id))
  const writable = (p: ProjectSummary) => authOff || ['owner', 'editor', 'agent'].includes(p.my_role ?? '')
  const canPermanentDelete = (p: ProjectSummary) => authOff || Boolean(user?.is_superuser) || p.my_role === 'owner'
  const hasFilters = !!(query || format !== 'all' || stage !== 'all' || tag || owner || quick)
  const columns = COLUMNS.filter((c) => prefs.columns[c.id])
  function clearFilters() { setQuery(''); setFormat('all'); setStage('all'); setTag(''); setOwner(''); setQuick(''); setSelected([]) }
  function showScope(value: DashScope) { setScope(value); setArea('projects'); clearFilters() }
  function showArea(value: Area) { setArea(value); if (value === 'venues') { setScope('all'); setSort('deadline') } else if (value === 'projects') { setSort('recent') } clearFilters() }
  function toggleSelected(id: string) { setSelected((value) => value.includes(id) ? value.filter((v) => v !== id) : [...value, id]) }
  function exportRows() {
    const value = (r: ProjectSummary, key: Column) =>
      key === 'stage' ? stageLabel(paperStage(r), locale)
      : key === 'owner' ? paperOwner(r, authOff, locale)
      : key === 'venue' ? r.submission?.venue
      : key === 'field' ? r.submission?.field
      : key === 'rank' ? r.submission?.rank
      : key === 'deadline' ? r.submission?.deadline
      : key === 'tags' ? paperTags(r).join(locale === 'en' ? ', ' : '、')
      : new Date(r.mtime * 1000).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN')
    const safe = (v: string | undefined) => v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
    downloadCsv(`${tr('研稿-项目清单', 'paper-studio-list')}-${csvDateStamp()}`, toCsv(selectedRows.length ? selectedRows : rows, [
      { header: tr('论文名称', 'Paper Title'), value: (r) => safe(r.title) },
      { header: tr('文档类型', 'Format'), value: (r) => formatLabel(r, locale) },
      ...columns.map((c) => ({ header: tr(c.zh, c.en), value: (r: ProjectSummary) => safe(value(r, c.id)) })),
    ]))
  }
  async function deleteSelected() {
    if (!selectedRows.length || busy) return
    setBusy(true)
    let ok = true
    for (const row of selectedRows) {
      // 永久删除只在回收站视图提供（后端也要求项目在回收站中，否则 409）
      if (!(await deleteProject(row.id))) { ok = false; break }
    }
    if (ok) setSelected([])
    setBusy(false)
  }

  async function trashSelected() {
    if (busy || !selectedRows.length || selectedRows.some((r) => !writable(r))) return
    setBusy(true)
    try {
      const res = await lifecycleApi.bulk({ pids: selectedRows.map((r) => r.id), action: 'list_state', state: 'trashed' })
      const completed = res.results.filter((x) => x.ok).map((x) => x.pid)
      const failed = res.results.filter((x) => !x.ok)
      await load()
      setSelected((ids) => ids.filter((id) => !completed.includes(id)))
      if (failed.length > 0) {
        useStudio.getState().toast(tr(`${failed.length} 个项目移入回收站失败`, `${failed.length} projects failed to move to trash`), 'error')
      }
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally { setBusy(false) }
  }

  async function archiveSelected() {
    if (busy || !selectedRows.length || selectedRows.some((r) => !writable(r))) return
    setBusy(true)
    try {
      const target = scope === 'archived' || scope === 'trash' ? 'active' : 'archived'
      const res = await lifecycleApi.bulk({ pids: selectedRows.map((r) => r.id), action: 'list_state', state: target })
      const completed = res.results.filter((x) => x.ok).map((x) => x.pid)
      const failed = res.results.filter((x) => !x.ok)
      await load()
      setSelected((ids) => ids.filter((id) => !completed.includes(id)))
      if (failed.length > 0) {
        useStudio.getState().toast(tr(`${failed.length} 个项目状态更新失败`, `${failed.length} projects failed to update`), 'error')
      }
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally { setBusy(false) }
  }
  async function downloadRow(row: ProjectSummary) {
    try {
      if (row.source_format === 'docx') {
        const saved = await wordApi.state(row.id)
        if (saved.last_error) throw new Error(saved.last_error)
        if (saved.saving) throw new Error(tr('文档正在保存，请等待完成后再下载。', 'Document is currently saving. Please wait before downloading.'))
        const version = [...saved.versions].reverse().find((v) => v.sha === saved.sha)
        if (!version) throw new Error(tr('尚未找到已保存的 Word 版本，请打开项目确认保存后再下载。', 'No saved Word snapshot found. Open the paper and confirm a save before downloading.'))
        await downloadFile(wordApi.versionDownloadUrl(row.id, version.id), `${row.title || row.id}.docx`)
        useStudio.getState().toast(
          tr(
            `已发起服务器已保存版本 ${saved.version} 的下载；其他窗口尚未保存的修改不在其中。`,
            `Downloading saved server version ${saved.version}; unsaved edits in other windows are not included.`,
          ),
          'info',
        )
      }
      else if (row.source_format === 'latex') {
        const reply = await latexApi.builds(row.id)
        if (!reply.latest_ok_build_id) throw new Error(tr('暂无已成功编译的 PDF，请先编译', 'No compiled PDF available yet. Please compile first.'))
        await downloadFile(`/api/projects/${encodeURIComponent(row.id)}/latex/builds/${reply.latest_ok_build_id}/artifacts/out.pdf`, `${row.title || row.id}.pdf`)
      } else {
        useStudio.getState().toast(tr('该旧版格式暂不支持直接下载，请重新导入为 Word 或 LaTeX 论文项目。', 'This legacy format cannot be downloaded directly. Please re-import it as a Word or LaTeX paper project.'), 'info')
      }
    } catch (e) { useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error') }
  }

  async function handleImportArchiveFile(file: File) {
    setBusy(true)
    try {
      const res = await archiveApi.importArchive(file)
      await load()
      useStudio.getState().toast(
        tr(
          `${t('dash.import_archive_success')}：${res.project.title} (${res.restored_files} 个文件)`,
          `${t('dash.import_archive_success')}: ${res.project.title} (${res.restored_files} ${res.restored_files === 1 ? 'file' : 'files'})`,
        ),
        'success',
      )
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function exportArchiveRow(row: ProjectSummary) {
    if (busy) return
    setBusy(true)
    try {
      await archiveApi.downloadArchive(row.id, row.title)
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function exportDeadlinesIcs() {
    if (busy) return
    setBusy(true)
    try {
      await downloadFile(deadlinesApi.icsUrl(), 'paper-deadlines.ics')
    } catch (e) {
      useStudio.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  function rowActions(row: ProjectSummary) {
    const state = row.list_state ?? 'active'
    return <div className="paper-row-actions">
      <button disabled={!writable(row)} onClick={() => setEditing(row)} aria-label={tr(`编辑 ${row.title} 的项目信息`, `Edit info for ${row.title}`)} title={tr('项目信息', 'Paper Info')}><Pencil aria-hidden /></button>
      <button disabled={busy} onClick={() => void downloadRow(row)} aria-label={row.source_format === 'docx' ? tr(`下载 ${row.title} 的已保存 Word 版本`, `Download saved Word version of ${row.title}`) : tr(`下载 ${row.title}`, `Download ${row.title}`)} title={row.source_format === 'docx' ? tr('下载服务器已保存的 Word 版本；不含其他窗口尚未保存的修改', 'Download saved server Word version; excludes unsaved edits in other windows') : tr('下载最近编译的 PDF', 'Download latest compiled PDF')}><Download aria-hidden /></button>
      <button disabled={busy} onClick={() => void exportArchiveRow(row)} aria-label={tr(`导出 ${row.title} 整档`, `Export archive for ${row.title}`)} title={tr('导出便携整档 (.zip)', 'Export portable archive (.zip)')} data-testid={`row-export-archive-${row.id}`}><Package aria-hidden /></button>
      {scope !== 'archived' && scope !== 'trash' && state === 'active' && <button disabled={!writable(row)} onClick={() => void setListState(row.id, 'archived')} aria-label={tr(`归档 ${row.title}`, `Archive ${row.title}`)} title={tr('归档', 'Archive')}><Archive aria-hidden /></button>}
      {(scope === 'archived' || scope === 'trash') && <button disabled={!writable(row)} onClick={() => void setListState(row.id, scope === 'trash' ? 'active' : 'active')} aria-label={tr(`恢复 ${row.title}`, `Restore ${row.title}`)} title={scope === 'trash' ? tr('恢复到项目列表', 'Restore to Papers') : tr('取消归档', 'Unarchive')}><FolderOpen aria-hidden /></button>}
      {scope !== 'trash' && state === 'active' && <button disabled={!writable(row)} onClick={() => void setListState(row.id, 'trashed')} aria-label={tr(`移到回收站 ${row.title}`, `Move ${row.title} to Trash`)} title={tr('移到回收站', 'Move to Trash')}><Trash2 aria-hidden /></button>}
      {scope === 'archived' && <button disabled={!writable(row)} onClick={() => void setListState(row.id, 'trashed')} aria-label={tr(`移入回收站 ${row.title}`, `Move ${row.title} to Trash`)} title={tr('移入回收站', 'Move to Trash')}><Trash2 aria-hidden /></button>}
      {scope === 'trash' && canPermanentDelete(row) && <button disabled={busy} onClick={() => { if (confirm(tr(`确认永久删除「${row.title || row.id}」？此操作不可恢复。`, `Permanently delete "${row.title || row.id}"? This cannot be undone.`))) void deleteProject(row.id) }} aria-label={tr(`永久删除 ${row.title}`, `Permanently delete ${row.title}`)} title={tr('永久删除', 'Delete Permanently')}><Trash2 aria-hidden /></button>}
      <RowActions row={row} canEdit={writable(row)} iconStates />
    </div>
  }
  function cell(row: ProjectSummary, id: Column) {
    if (id === 'stage') return <Stage row={row} />
    if (id === 'owner') { const ownerName = paperOwner(row, authOff, locale); return <span className="paper-owner"><span className="paper-owner-avatar" aria-hidden>{ownerName === '—' ? '—' : ownerName.slice(0, 1)}</span>{ownerName}</span> }
    if (id === 'venue') return <span className="paper-venue" title={row.submission?.venue}>{row.submission?.venue || '—'}</span>
    if (id === 'field') return <span className="paper-venue" title={row.submission?.field}>{row.submission?.field || '—'}</span>
    if (id === 'rank') return <span className="paper-venue" title={row.submission?.rank}>{row.submission?.rank || '—'}</span>
    if (id === 'deadline') { const days = deadlineDays(row.submission?.deadline); return <span className="paper-date" data-urgent={days != null && days <= 7 && paperStage(row) !== 'accepted' || undefined}>{row.submission?.deadline || '—'}</span> }
    if (id === 'tags') return <span className="paper-tags">{paperTags(row).map((t) => <span key={t}>{t}</span>)}{!paperTags(row).length && '—'}</span>
    return <span className="paper-date" title={row.mtime ? fmtFull(row.mtime, locale) : undefined}>{row.mtime ? fmtRelativeWords(row.mtime * 1000, Date.now(), locale) : '—'}</span>
  }
  return <div className="paper-dashboard" data-testid="paper-dashboard" data-compact={prefs.compact} data-area={area}>
    <a className="paper-skip" href="#/" onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus() }}>{tr('跳到主内容', 'Skip to main content')}</a>
    <header className="paper-topbar">
      <a href="#/" className="paper-brand"><img src="/logo-mark.svg" alt="" /><span>{brandName(locale)}</span><span className="paper-brand-caption">{t('brand.caption')}</span></a>
      <nav className="paper-modules" aria-label={tr('工作区功能', 'Workspace navigation')}>
        <button aria-current={area === 'projects' ? 'page' : undefined} onClick={() => showArea('projects')}><FolderOpen aria-hidden />{t('nav.projects')}</button>
        <button aria-current={area === 'venues' ? 'page' : undefined} onClick={() => showArea('venues')}><CalendarDays aria-hidden />{t('nav.venues')}</button>
        <button aria-current={area === 'figures' ? 'page' : undefined} onClick={() => showArea('figures')}><Image aria-hidden />{t('nav.figures')}</button>
        <button aria-current={area === 'assets' ? 'page' : undefined} onClick={() => showArea('assets')} data-testid="paper-nav-assets"><BookOpen aria-hidden />{t('nav.assets')}</button>
        {user?.is_superuser && <a href="#/admin?tab=templates" data-testid="paper-manage-templates"><LayoutTemplate aria-hidden />{t('nav.templates')}</a>}
      </nav>
      <div className="paper-topbar-end"><div className="paper-search"><Search aria-hidden /><input ref={search} aria-label={tr('搜索项目', 'Search papers')} type="search" placeholder={t('dash.search_placeholder')} value={query} onChange={(e) => { setQuery(e.target.value); if (area === 'figures' || area === 'assets') setArea('projects') }} /><kbd>/</kbd></div><div className="paper-user flex items-center gap-1"><LanguageToggle />{authOff ? <span className="paper-local-user" title={tr('本地工作区', 'Local workspace')}><UserRound aria-hidden /></span> : <><NotificationBell /><UserMenu /></>}</div></div>
    </header>
    <div className="paper-body">
      <aside className="paper-sidebar" aria-label={tr('项目范围与筛选', 'Scopes and filters')}>
        <div className="paper-nav-caption">{t('dash.workspace')}</div>
        <nav aria-label={tr('项目范围', 'Project scopes')} className="paper-scopes">{SCOPES.map(({ id, zh, en, icon: Icon }) => <button key={id} aria-current={area !== 'figures' && area !== 'assets' && scope === id ? 'page' : undefined} onClick={() => showScope(id)}><Icon aria-hidden />{tr(zh, en)}<span>{paperScopeRows(projects, id, authOff).length}</span></button>)}</nav>
        <details className="paper-facet" open><summary><ChevronDown aria-hidden />{tr('写作阶段', 'Stage')}</summary><div>{PAPER_STAGES.filter((s) => base.some((r) => paperStage(r) === s.id) || stage === s.id).map((s) => <button key={s.id} aria-label={stageLabel(s.id, locale)} aria-pressed={stage === s.id} onClick={() => { setStage(stage === s.id ? 'all' : s.id); setSelected([]) }}><span className="paper-stage" data-stage={s.id}>{stageLabel(s.id, locale)}</span><span className="paper-facet-count">{base.filter((r) => paperStage(r) === s.id).length}</span></button>)}{!base.length && <p>{tr('当前范围暂无项目', 'No papers in this scope')}</p>}</div></details>
        <details className="paper-facet" open><summary><ChevronDown aria-hidden />{tr('标签', 'Tags')}</summary><div>{tags.map((t) => <button key={t} aria-label={t} aria-pressed={tag === t} onClick={() => { setTag(tag === t ? '' : t); setSelected([]) }}><Tag aria-hidden />{t}<span className="paper-facet-count">{base.filter((r) => paperTags(r).includes(t)).length}</span></button>)}{!tags.length && <p>{tr('在项目信息中添加标签', 'Add tags in paper info')}</p>}</div></details>
        <details className="paper-facet"><summary><ChevronDown aria-hidden />{tr('负责人', 'Owner')}</summary><div>{owners.map((o) => <button key={o.key} aria-label={o.label} aria-pressed={owner === o.key} onClick={() => setOwner(owner === o.key ? '' : o.key)}><UserRound aria-hidden />{o.label}</button>)}</div></details>
        <div className="paper-sidebar-note"><BookOpen aria-hidden /><span>{tr('专注研究，沉淀成果。', 'Focus on research, write with clarity.')}<small>{tr('Word / LaTeX 论文写作', 'Word / LaTeX Academic Writing')}</small></span></div>
      </aside>
      <main id="main-content" className="paper-main" tabIndex={-1}>
        <div className="paper-page-heading"><div><p className="paper-eyebrow">{tr('工作空间', 'Workspace')} / {area === 'venues' ? t('nav.venues') : area === 'figures' ? t('nav.figures') : area === 'assets' ? t('nav.assets') : t('nav.projects')}</p><h1>{title}<span>{area !== 'figures' && area !== 'assets' && (locale === 'en' ? `${base.length} ${base.length === 1 ? 'paper' : 'papers'}` : `${base.length} 篇`)}</span></h1></div><div className="paper-heading-actions">{area !== 'figures' && area !== 'assets' && boardable && <div className="paper-view-toggle" role="group" aria-label={tr('项目视图', 'View mode')}><button aria-pressed={view === 'list'} onClick={() => { setView('list'); setSelected([]) }}><List aria-hidden />{t('dash.view_list')}</button><button aria-pressed={view === 'board'} onClick={() => { setView('board'); setSelected([]) }}><Kanban aria-hidden />{t('dash.view_board')}</button></div>}<input ref={archiveInput} type="file" accept=".zip" className="hidden" data-testid="paper-import-archive-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleImportArchiveFile(f) }} /><button className="paper-secondary" disabled={busy} onClick={() => archiveInput.current?.click()} data-testid="paper-import-archive"><Upload aria-hidden />{t('dash.import_archive')}</button><button className="paper-primary" onClick={() => openDialog('create')} data-testid="paper-create"><Plus aria-hidden />{t('dash.new_project')}</button></div></div>
        {area === 'figures' ? <div className="paper-figures-manage"><ScientificFigures /></div> : area === 'assets' ? <div className="paper-figures-manage"><SharedAssetsView /></div> : <>
          <div className="paper-today" aria-label={tr('投稿概览', 'Submission overview')}><span>{tr('近期关注', 'Upcoming')}</span>{(['overdue', 'soon', 'missing'] as const).map((q) => { const n = base.filter((r) => matchesQuick(r, q)).length; return n > 0 && <button key={q} aria-pressed={quick === q} data-tone={q} onClick={() => setQuick(quick === q ? '' : q)}>{q === 'overdue' ? tr('已过截止', 'Overdue') : q === 'soon' ? tr('7 天内截止', 'Due in 7 days') : tr('待补投稿目标', 'Missing venue')}<strong>{n}</strong></button> })}{!base.some((r) => matchesQuick(r, 'overdue') || matchesQuick(r, 'soon')) && <span className="paper-today-clear"><Check aria-hidden />{tr('暂无临近投稿截止', 'No upcoming deadlines')}</span>}</div>
          {area === 'venues' && (
            <div className="paper-section-note flex flex-wrap items-center justify-between gap-2">
              <span>{tr('按期刊、会议和截止日期安排投稿。点击行尾的编辑按钮更新计划。', 'Track submissions by journal, conference, and deadline. Click the edit icon at the end of a row to update.')}</span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant={venueMode === 'list' ? 'default' : 'outline'}
                  onClick={() => setVenueMode('list')}
                  data-testid="venues-mode-list"
                >
                  {tr('列表', 'List')}
                </Button>
                <Button
                  size="xs"
                  variant={venueMode === 'calendar' ? 'default' : 'outline'}
                  onClick={() => setVenueMode('calendar')}
                  data-testid="venues-mode-calendar"
                >
                  <CalendarDays aria-hidden className="size-3.5" />
                  {tr('截稿月历', 'Deadline Calendar')}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void exportDeadlinesIcs()}
                  data-testid="venues-export-ics"
                >
                  <Download aria-hidden className="size-3" />
                  {tr('导出 .ics', 'Export .ics')}
                </Button>
              </div>
            </div>
          )}
          {area === 'venues' && venueMode === 'calendar' ? (
            <DeadlineCalendar projects={rows} />
          ) : (
            <>
          <div className="paper-toolbar" role="toolbar" aria-label={tr('项目列表工具', 'Paper list toolbar')}>
            <label className="paper-tool-select"><span className="sr-only">{tr('分组方式', 'Group by')}</span><select aria-label={tr('分组方式', 'Group by')} value={group} disabled={view === 'board'} onChange={(e) => setGroup(e.target.value as PaperGroup)}>{PAPER_GROUPS.map((g) => <option key={g.id} value={g.id}>{tr(g.label, g.labelEn)}</option>)}</select></label>
            <Popover><PopoverTrigger><button className={cn('paper-tool', hasFilters && 'is-active')}><Filter aria-hidden />{tr('筛选', 'Filter')}{hasFilters && <span className="paper-filter-dot" />}</button></PopoverTrigger><PopoverContent className="paper-filter-popover w-64" aria-label={tr('筛选论文项目', 'Filter papers')}><label>{tr('写作阶段', 'Stage')}<select aria-label={tr('筛选写作阶段', 'Filter by stage')} value={stage} onChange={(e) => setStage(e.target.value)}><option value="all">{tr('全部阶段', 'All stages')}</option>{PAPER_STAGES.map((s) => <option key={s.id} value={s.id}>{stageLabel(s.id, locale)}</option>)}</select></label><label>{tr('负责人', 'Owner')}<select aria-label={tr('筛选负责人', 'Filter by owner')} value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">{tr('全部负责人', 'All owners')}</option>{owners.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></label><label>{tr('标签', 'Tag')}<select aria-label={tr('筛选标签', 'Filter by tag')} value={tag} onChange={(e) => setTag(e.target.value)}><option value="">{tr('全部标签', 'All tags')}</option>{tags.map((t) => <option key={t}>{t}</option>)}</select></label><button className="paper-tool" onClick={clearFilters}><X aria-hidden />{tr('清除筛选', 'Clear filters')}</button></PopoverContent></Popover>
            <select aria-label={tr('文档类型', 'Format')} className="paper-tool-select" value={format} onChange={(e) => setFormat(e.target.value)}><option value="all">{tr('全部格式', 'All formats')}</option><option value="docx">Word</option><option value="latex">LaTeX</option>{(base.some((p) => p.source_format === 'markdown') || format === 'markdown') && <option value="markdown">Markdown</option>}</select>
            <select aria-label={tr('排序方式', 'Sort by')} className="paper-tool-select" value={sort} onChange={(e) => setSort(e.target.value as PaperSort)}>{PAPER_SORTS.map((s) => <option key={s.id} value={s.id}>{tr(s.label, s.labelEn)}</option>)}</select>
            {hasFilters && <button className="paper-clear-filters" onClick={clearFilters}><X aria-hidden />{tr('清除', 'Clear')}</button>}
            <div className="paper-toolbar-end"><select className="paper-mobile-scope" aria-label={tr('项目范围', 'Project scope')} value={scope} onChange={(e) => showScope(e.target.value as DashScope)}>{SCOPES.map(({ id, zh, en }) => <option key={id} value={id}>{tr(zh, en)}</option>)}</select>{view === 'list' && <><Popover><PopoverTrigger><button className="paper-tool"><Columns3 aria-hidden />{tr('列', 'Columns')}</button></PopoverTrigger><PopoverContent align="end" className="w-48" aria-label={tr('显示的列', 'Visible columns')}>{COLUMNS.map((c) => <label className="paper-column-option" key={c.id}><Checkbox checked={prefs.columns[c.id]} onCheckedChange={(on) => setPrefs({ ...prefs, columns: { ...prefs.columns, [c.id]: on } })} />{tr(c.zh, c.en)}</label>)}</PopoverContent></Popover><button className="paper-tool paper-density" aria-pressed={prefs.compact} onClick={() => { const compact = !prefs.compact; setPrefs({ ...prefs, compact }); setDensity(compact ? 'compact' : 'comfortable') }}><Rows3 aria-hidden />{tr('紧凑', 'Compact')}</button></>}<button className="paper-tool paper-export" disabled={!rows.length} onClick={exportRows}><Download aria-hidden />{tr('导出清单', 'Export CSV')}</button></div>
          </div>
          {selectedRows.length > 0 && <div className="paper-bulk" role="toolbar" aria-label={tr('批量操作', 'Bulk actions')}><strong>{tr(`已选 ${selectedRows.length} 篇`, `${selectedRows.length} selected`)}</strong><button disabled={busy || selectedRows.some((r) => !writable(r))} onClick={() => void archiveSelected()}><Archive aria-hidden />{scope === 'archived' ? tr('取消归档', 'Unarchive') : scope === 'trash' ? tr('恢复项目', 'Restore') : tr('归档', 'Archive')}</button><button onClick={exportRows}><Download aria-hidden />{tr('导出所选清单', 'Export Selected')}</button>{scope === 'archived' && <button disabled={busy || selectedRows.some((r) => !writable(r))} onClick={() => void trashSelected()}><Trash2 aria-hidden />{tr('移入回收站', 'Move to Trash')}</button>}
{scope === 'trash' && selectedRows.every(canPermanentDelete) && <button disabled={busy} onClick={() => { if (confirm(tr(`确认永久删除所选 ${selectedRows.length} 篇论文？此操作不可恢复。`, `Permanently delete ${selectedRows.length} selected papers? This cannot be undone.`))) void deleteSelected() }}><Trash2 aria-hidden />{tr('永久删除', 'Delete Permanently')}</button>}<button aria-label={tr('取消选择', 'Clear selection')} onClick={() => setSelected([])}><X aria-hidden /></button></div>}
          {error && rows.length > 0 && <p role="alert" className="paper-list-error">{tr(`列表刷新失败：${error}`, `Failed to refresh list: ${error}`)}<button onClick={() => void load()}>{tr('重试', 'Retry')}</button></p>}
          <div className="paper-content">
            {rows.length > 0 && view === 'list' && <div className="paper-table-wrap"><table className="paper-project-table" aria-label={title}><thead><tr><th className="paper-select-cell"><Checkbox aria-label={tr('选择当前列表全部项目', 'Select all visible papers')} checked={selectedRows.length === rows.length ? true : selectedRows.length ? 'indeterminate' : false} onCheckedChange={(on) => setSelected(on ? rows.map((r) => r.id) : [])} /></th><th className="paper-title-cell">{tr('论文名称', 'Title')}</th>{columns.map((c) => <th key={c.id} data-column={c.id}>{c.id === 'modified' ? <button onClick={() => setSort(sort === 'oldest' ? 'recent' : 'oldest')} aria-label={sort === 'oldest' ? tr('按最近修改排序', 'Sort by newest') : tr('按最早修改排序', 'Sort by oldest')}>{tr(c.zh, c.en)}<ArrowDownUp aria-hidden /></button> : tr(c.zh, c.en)}</th>)}<th className="paper-actions-cell">{tr('操作', 'Actions')}</th></tr></thead>{groupPaperRows(rows, group, locale).map(([label, members]) => <tbody key={label}>{label && <tr className="paper-group-row"><th colSpan={columns.length + 3} scope="rowgroup"><ChevronDown aria-hidden />{label}<span>{members.length}</span></th></tr>}{members.map((row) => <tr key={row.id} data-testid={`paper-project-${row.id}`} data-selected={selected.includes(row.id) || undefined}><td className="paper-select-cell"><Checkbox aria-label={tr(`选择 ${row.title}`, `Select ${row.title}`)} checked={selected.includes(row.id)} onCheckedChange={() => toggleSelected(row.id)} /></td><td className="paper-title-cell"><a href={`#${projectHash(row.id)}`} className="paper-project-title"><span className="paper-file-tile" aria-hidden><FileText /></span><span className="paper-title-stack"><strong title={row.title}>{row.title || row.id}</strong><Format row={row} /></span></a></td>{columns.map((c) => <td key={c.id} data-column={c.id}>{cell(row, c.id)}</td>)}<td className="paper-actions-cell">{rowActions(row)}</td></tr>)}</tbody>)}</table></div>}
            {rows.length > 0 && view === 'board' && <div className="paper-board" aria-label={tr('论文阶段看板', 'Paper stage board')}>{PAPER_STAGES.filter((s) => dragProjectId !== null || rows.some((r) => paperStage(r) === s.id)).map((s) => <section key={s.id} className={cn('paper-board-column', dragOverStage === s.id && 'is-drop-target')} data-stage={s.id} aria-label={stageLabel(s.id, locale)} onDragOver={(e) => { if (!dragProjectId) return; e.preventDefault(); if (dragOverStage !== s.id) setDragOverStage(s.id) }} onDragLeave={() => setDragOverStage((v) => (v === s.id ? null : v))} onDrop={(e) => { e.preventDefault(); const droppedPid = dragProjectId || e.dataTransfer?.getData('text/plain') || ''; setDragProjectId(null); setDragOverStage(null); const row = rows.find((r) => r.id === droppedPid); if (row) void moveBoardStage(row, s.id) }}><h2><span className="paper-stage" data-stage={s.id}>{stageLabel(s.id, locale)}</span><span>{rows.filter((r) => paperStage(r) === s.id).length}</span></h2>{rows.filter((r) => paperStage(r) === s.id).map((row) => <article className={cn('paper-board-card', dragProjectId === row.id && 'is-dragging')} key={row.id} draggable={writable(row) && stageSavingId !== row.id} onDragStart={(e) => { if (!writable(row)) return; e.dataTransfer?.setData('text/plain', row.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; setDragProjectId(row.id) }} onDragEnd={() => { setDragProjectId(null); setDragOverStage(null) }} data-testid={`paper-project-${row.id}`}><div><Format row={row} />{rowActions(row)}</div><a href={`#${projectHash(row.id)}`}><strong>{row.title || row.id}</strong></a><p>{row.submission?.venue || tr('尚未设置投稿目标', 'No venue set')}</p><footer><span><UserRound aria-hidden />{paperOwner(row, authOff, locale)}</span><span>{row.submission?.deadline || fmtRelative(row.mtime * 1000, Date.now(), locale)}</span></footer></article>)}</section>)}</div>}
            {!rows.length && <div className="paper-empty" role="status">{loading ? <><Loader2 className="animate-spin" />{tr('正在加载项目…', 'Loading papers…')}</> : error ? <><h2>{tr('项目加载失败', 'Failed to load papers')}</h2><p>{error}</p><Button variant="outline" onClick={() => void load()}>{tr('重试', 'Retry')}</Button></> : <><img src="/paper-empty-art.png" alt="" width="160" height="128" loading="lazy" /><h2>{hasFilters ? tr('没有符合条件的论文', 'No matching papers') : scope === 'trash' ? tr('回收站是空的', 'Trash is empty') : scope === 'archived' ? tr('还没有归档项目', 'No archived papers') : t('dash.empty_title')}</h2><p>{hasFilters ? tr('调整关键词或筛选条件，继续寻找你的论文。', 'Try adjusting your search or filters to find papers.') : tr('选择期刊模板、导入 Word / LaTeX 工程，或一键加载全功能演示论文。', 'Pick a journal template, import a Word / LaTeX project, or load a full-featured demo paper.')}</p>{hasFilters ? <button className="paper-secondary" onClick={clearFilters}>{tr('清除筛选', 'Clear filters')}</button> : scope === 'all' && <div className="flex flex-wrap items-center justify-center gap-2"><button className="paper-primary" onClick={() => openDialog('create')}><Plus aria-hidden />{t('dash.new_project')}</button><button className="paper-secondary" disabled={busy} data-testid="paper-create-showcase" onClick={async () => { if (busy) return; setBusy(true); try { const p = await latexApi.createShowcaseDemo(); useStudio.getState().toast(tr('已创建全功能演示论文', 'Created full-featured demo paper'), 'success'); window.location.assign(`#${projectHash(p.id)}`) } catch (e) { useStudio.getState().toast((e as Error).message || tr('创建演示论文失败', 'Failed to create demo paper'), 'error') } finally { setBusy(false) } }}><Sparkles aria-hidden />{tr('加载演示论文', 'Load Demo Paper')}</button></div>}</>}</div>}
          </div>
          <footer className="paper-list-footer"><span>{loading ? tr('正在刷新…', 'Refreshing…') : tr(`显示 ${rows.length} / ${base.length} 篇论文`, `Showing ${rows.length} of ${base.length} ${base.length === 1 ? 'paper' : 'papers'}`)}</span><span>{view === 'board' ? tr('在项目信息中设置写作阶段', 'Set writing stage in Paper Info') : tr('点击论文名称继续写作', 'Click a paper title to continue writing')}</span></footer>
            </>
          )}
        </>}
      </main>
    </div>
    <NewPaperProjectDialog open={dialog === 'create'} onOpenChange={(o) => { if (!o) closeDialog() }} onZipImport={() => setImportOpen(true)} /><ImportDialog open={importOpen} onOpenChange={setImportOpen} onCreated={(pid) => window.location.assign(`#${projectHash(pid)}`)} />
    {editing && <PaperProjectInfo key={editing.id} row={editing} onClose={() => setEditing(null)} />}<Toasts />
  </div>
}
