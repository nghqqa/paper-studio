import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleMinus, Database, Download, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { accountApi, type DataHealthReport, type DoctorCheck, type DoctorReport } from '@/lib/api/account'
import { downloadFile } from '@/lib/download'
import { getLocale, tr as staticTr, useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

function fmtMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const STATUS_META: Record<DoctorCheck['status'], { label: string; labelEn: string; cls: string; Icon: typeof CheckCircle2 }> = {
  ok: { label: '正常', labelEn: 'Healthy', cls: 'bg-ok/10 text-ok border-ok/20', Icon: CheckCircle2 },
  warn: { label: '建议优化', labelEn: 'Warning', cls: 'bg-warning/15 text-warning border-warning/30', Icon: AlertTriangle },
  error: { label: '需处理', labelEn: 'Error', cls: 'bg-danger/10 text-danger border-danger/30', Icon: XCircle },
  off: { label: '未启用', labelEn: 'Disabled', cls: 'bg-sunken text-fg-muted border-border', Icon: CircleMinus },
}

export function DoctorPanel() {
  const { isEn, tr } = useI18n()
  const [report, setReport] = useState<DoctorReport | null>(null)
  const [dataHealth, setDataHealth] = useState<DataHealthReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [error, setError] = useState('')

  const [doctorNotice, setDoctorNotice] = useState('')

  const run = useCallback(async () => {
    setLoading(true)
    setError('')
    setDoctorNotice('')
    const [dr, dhr] = await Promise.allSettled([
      accountApi.doctor(),
      accountApi.dataHealth(),
    ])
    if (dr.status === 'fulfilled') {
      setReport(dr.value)
    } else {
      setReport(null)
      const err = dr.reason as { status?: number; message?: string }
      if (err?.status === 501) {
        setDoctorNotice(
          staticTr(
            '当前为单机模式（PAPER_STUDIO_AUTH=off），账号与权限体检未启用；下方仍可查看存储健康度并导出平台备份。',
            'Single-user mode (PAPER_STUDIO_AUTH=off): account diagnostics are disabled. Storage health and backups remain available below.',
            getLocale(),
          ),
        )
      } else {
        setError(err?.message || staticTr('系统诊断执行失败', 'System diagnostics failed', getLocale()))
      }
    }
    if (dhr.status === 'fulfilled') {
      setDataHealth(dhr.value)
    } else {
      setDataHealth(null)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void run()
  }, [run])

  const downloadBackup = async (includeProjects: boolean) => {
    if (backupBusy) return
    setBackupBusy(true)
    setError('')
    try {
      await downloadFile(
        accountApi.dataBackupUrl(includeProjects),
        includeProjects ? 'paper-studio-full-backup.zip' : 'paper-studio-backup.zip',
      )
    } catch (e) {
      setError((e as Error).message || tr('导出备份失败', 'Failed to download backup'))
    } finally {
      setBackupBusy(false)
    }
  }

  return (
    <div className="grid gap-4" data-testid="admin-doctor-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel p-4">
        <div>
          <div className="text-sm font-semibold text-fg-strong">
            {tr('部署环境实时体检', 'Live Environment Diagnostics')}
            {report && (
              <span className={cn('ml-2 inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-medium', STATUS_META[report.overall].cls)}>
                {isEn ? STATUS_META[report.overall].labelEn : STATUS_META[report.overall].label}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            {tr('检查鉴权、磁盘空间、TeXLive/Pandoc/Poppler 工具链、ONLYOFFICE 连通性与 AI 接入状态（所有密钥均脱敏不回传）。', 'Checks authentication, disk space, TeXLive/Pandoc/Poppler toolchain, ONLYOFFICE connectivity, and AI configuration (secrets are masked).')}
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void run()} data-testid="doctor-refresh-btn">
          {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
          {tr('重新检测', 'Re-run')}
        </Button>
      </div>

      {doctorNotice && (
        <div role="status" className="rounded-lg border border-border bg-panel px-4 py-3 text-xs text-fg-muted" data-testid="doctor-auth-off-notice">
          {doctorNotice}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-xs text-danger">
          {error}
        </div>
      )}

      {loading && !report && (
        <div className="flex items-center gap-2 py-6 text-sm text-fg-muted">
          <Loader2 className="size-4 animate-spin" aria-hidden /> {tr('正在检测部署环境…', 'Running environment checks…')}
        </div>
      )}

      {report && (
        <ul className="grid gap-3">
          {report.checks.map((c) => {
            const meta = STATUS_META[c.status]
            const Icon = meta.Icon
            return (
              <li key={c.id} className="rounded-lg border border-border bg-panel p-4" data-testid={`doctor-check-${c.id}`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-medium text-fg-strong">
                    <Icon className={cn('size-4 shrink-0', c.status === 'ok' ? 'text-ok' : c.status === 'warn' ? 'text-warning' : c.status === 'error' ? 'text-danger' : 'text-fg-muted')} aria-hidden />
                    {c.name}
                  </div>
                  <span className={cn('shrink-0 rounded border px-2 py-0.5 text-xs', meta.cls)}>{isEn ? meta.labelEn : meta.label}</span>
                </div>
                <p className="mt-1.5 text-xs text-fg">{c.summary}</p>
                {c.hint && <p className="mt-1 text-xs text-fg-muted">{tr('建议：', 'Hint: ')}{c.hint}</p>}
              </li>
            )
          })}
        </ul>
      )}

      {dataHealth && (
        <section className="space-y-3 rounded-lg border border-border bg-panel p-4" data-testid="admin-data-health">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg-strong">
              <Database className="size-4 text-primary" aria-hidden />
              {tr('数据存储健康与平台备份', 'Storage Health & Platform Backup')}
              <span className={cn('rounded border px-1.5 py-0.5 text-xs font-normal', dataHealth.db.ok ? 'border-ok/20 bg-ok/10 text-ok' : 'border-danger/30 bg-danger/10 text-danger')}>
                SQLite: {dataHealth.db.ok ? tr('完整正常', 'Healthy') : dataHealth.db.message}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={backupBusy}
                onClick={() => void downloadBackup(false)}
                data-testid="admin-data-backup-btn"
              >
                <Download aria-hidden className="size-3.5" /> {tr('下载核心备份 (.zip)', 'Core Backup (.zip)')}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={backupBusy}
                onClick={() => void downloadBackup(true)}
                data-testid="admin-data-full-backup-btn"
              >
                <Download aria-hidden className="size-3.5" /> {tr('全量备份（含项目）', 'Full Backup (incl. projects)')}
              </Button>
            </div>
          </div>
          <div className="grid gap-2 text-xs text-fg sm:grid-cols-4">
            <div className="rounded border border-border bg-app p-2">
              <div className="text-fg-muted">{tr('项目总数', 'Total Papers')}</div>
              <div className="mt-0.5 font-semibold text-fg-strong">
                {tr(`${dataHealth.project_count} 篇`, `${dataHealth.project_count}`)}
                <span className="ml-1 font-normal text-fg-muted">
                  (LaTeX {dataHealth.formats.latex ?? 0} / Word {dataHealth.formats.docx ?? 0})
                </span>
              </div>
            </div>
            <div className="rounded border border-border bg-app p-2">
              <div className="text-fg-muted">{tr('总占用空间', 'Total Storage')}</div>
              <div className="mt-0.5 font-semibold text-fg-strong">{fmtMb(dataHealth.storage.total_bytes)}</div>
            </div>
            <div className="rounded border border-border bg-app p-2">
              <div className="text-fg-muted">{tr('编译与预览缓存', 'Build & Preview Cache')}</div>
              <div className="mt-0.5 font-semibold text-fg-strong">{fmtMb(dataHealth.storage.build_cache_bytes)}</div>
            </div>
            <div className="rounded border border-border bg-app p-2">
              <div className="text-fg-muted">{tr('磁盘剩余空间', 'Free Disk Space')}</div>
              <div className="mt-0.5 font-semibold text-fg-strong">{fmtMb(dataHealth.disk.free_bytes)}</div>
            </div>
          </div>
          {dataHealth.top_projects.length > 0 && (
            <div className="text-xs text-fg-muted">
              {tr('占用前五项目：', 'Top 5 projects by size: ')}
              {dataHealth.top_projects.slice(0, 5).map((p) => `${p.title} (${fmtMb(p.total_bytes)})`).join(' · ')}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
