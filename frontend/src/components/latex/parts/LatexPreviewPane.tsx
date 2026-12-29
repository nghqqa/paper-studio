import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { FileDown, Package, RefreshCw } from 'lucide-react'
import type { SyncTexTarget } from '@/components/pdf/LatexPdfViewer'
import { SubmissionExportDialog } from '../SubmissionExportDialog'
import {
  latexApi,
  type LatexBuildInfo,
  type LatexBuildOutcome,
  type LatexDiagnostic,
  type LatexDiagnosticSeverity,
  type WordExportManifest,
  type WordExportProfile,
} from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { shortId } from '../hooks/useLatexSession'
import { diagSeverity } from '../latexHoverAndDiagnostics'

// pdf.js 体积大且依赖 DOMMatrix：随预览栏 lazy 加载，避免拉进测试环境
const LatexPdfViewer = lazy(() => import('@/components/pdf/LatexPdfViewer'))

export function LatexPreviewPane({
  pid,
  title,
  engine,
  building,
  canceling = false,
  dirty,
  outcome,
  latest,
  builds,
  previewState,
  pdfUrl,
  pdfDownloadUrl,
  previewScroll,
  diagList,
  active,
  wordProfile,
  wordExporting,
  wordResult,
  wordExportErr,
  wordHistory,
  onSelectWordProfile,
  onRunWordExport,
  onCloseWordResult,
  onJumpDiag,
  onInverseSync,
}: {
  pid: string
  title: string
  engine: string
  building: boolean
  canceling?: boolean
  dirty: boolean
  outcome: LatexBuildOutcome | null
  latest: LatexBuildInfo | undefined
  builds: LatexBuildInfo[]
  previewState: string
  pdfUrl: string | null
  pdfDownloadUrl: string | null
  previewScroll: SyncTexTarget | null
  diagList: LatexDiagnostic[]
  active: string | null
  wordProfile: WordExportProfile
  wordExporting: boolean
  wordResult: WordExportManifest | null
  wordExportErr: string
  wordHistory: WordExportManifest[]
  onSelectWordProfile: (p: WordExportProfile) => void
  onRunWordExport: () => void
  onCloseWordResult: () => void
  onJumpDiag: (file: string, line: number | null) => void
  onInverseSync: (info: { page: number; xPt: number; yPt: number }) => void
}) {
  const { tr } = useI18n()
  const [submissionOpen, setSubmissionOpen] = useState(false)
  const diagCounts = useMemo(() => {
    let error = 0
    let warning = 0
    let badbox = 0
    for (const d of diagList) {
      const sev = diagSeverity(d)
      if (sev === 'error') error += 1
      else if (sev === 'warning') warning += 1
      else badbox += 1
    }
    return { error, warning, badbox }
  }, [diagList])
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagFilter, setDiagFilter] = useState<LatexDiagnosticSeverity | 'all'>('all')
  useEffect(() => {
    if (diagCounts.error > 0) {
      setDiagOpen(true)
      setDiagFilter('all')
    } else if (diagList.length === 0) {
      setDiagOpen(false)
    }
  }, [diagCounts.error, diagList.length])
  const visibleDiags = useMemo(
    () => (diagFilter === 'all' ? diagList : diagList.filter((d) => diagSeverity(d) === diagFilter)),
    [diagList, diagFilter],
  )
  const toggleDiagBadge = (sev: LatexDiagnosticSeverity | 'all') => {
    if (diagOpen && diagFilter === sev) {
      setDiagOpen(false)
      return
    }
    setDiagFilter(sev)
    setDiagOpen(true)
  }
  return (
    <section aria-label={tr('编译与预览', 'Build & Preview')} className="flex h-full min-h-0 min-w-0 flex-col" data-testid="latex-preview">
      <div
        className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 border-b border-line px-2 py-1 text-xs"
        data-testid="latex-build-status"
      >
        {building ? (
          <>
            <RefreshCw aria-hidden className="size-3.5 animate-spin" />
            <span>{canceling ? tr('取消中…', 'Canceling…') : tr('编译中…', 'Building…')}</span>
          </>
        ) : (
          <>
            <span className={cn(outcome && outcome.status === 'error' ? 'text-danger' : 'text-fg-muted')}>
              {outcome
                ? tr(
                    `构建 ${shortId(outcome.build_id)} · ${outcome.status === 'ok' ? '成功' : outcome.status === 'canceled' ? '已取消' : '失败'} · ${engine} · ${outcome.duration_ms}ms`,
                    `Build ${shortId(outcome.build_id)} · ${outcome.status === 'ok' ? 'Succeeded' : outcome.status === 'canceled' ? 'Canceled' : 'Failed'} · ${engine} · ${outcome.duration_ms}ms`,
                  )
                : latest
                  ? tr(
                      `最近构建 ${shortId(latest.build_id)} · ${latest.status === 'ok' ? '成功' : latest.status === 'canceled' ? '已取消' : '失败'}`,
                      `Latest ${shortId(latest.build_id)} · ${latest.status === 'ok' ? 'Succeeded' : latest.status === 'canceled' ? 'Canceled' : 'Failed'}`,
                    )
                  : tr('尚未编译', 'Not built yet')}
            </span>
            {previewState === 'old-ok' && <span className="text-warning">{tr('（展示的是历史成功构建，非本次结果）', ' (showing previous successful build)')}</span>}
            {previewState === 'stale' && <span className="text-warning">{tr('（源码已修改，预览可能过期）', ' (source edited, preview may be stale)')}</span>}
            {previewState === 'last-failed' && <span className="text-danger">{tr('（最近一次编译失败）', ' (latest build failed)')}</span>}
            {outcome && outcome.status === 'canceled' && <span className="text-warning">{tr('（已手动取消）', ' (canceled)')}</span>}
            {diagList.length > 0 && (
              <span className="inline-flex items-center gap-1" data-testid="latex-diag-badges">
                {(diagCounts.error > 0 || diagCounts.warning > 0) && (
                  <button
                    type="button"
                    onClick={() => toggleDiagBadge(diagCounts.error > 0 ? 'all' : 'warning')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium transition-colors',
                      diagCounts.error > 0
                        ? 'bg-danger-bg text-danger-fg hover:opacity-90'
                        : 'bg-warn-bg text-warn-fg hover:opacity-90',
                    )}
                    title={tr('点击展开或折叠编译诊断列表', 'Click to toggle build diagnostics')}
                    data-testid="latex-diag-badge-summary"
                  >
                    {tr(
                      `${diagCounts.error} 错误 · ${diagCounts.warning} 警告`,
                      `${diagCounts.error} err · ${diagCounts.warning} warn`,
                    )}
                  </button>
                )}
                {diagCounts.badbox > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleDiagBadge('badbox')}
                    className="inline-flex items-center rounded-full bg-info-bg px-1.5 py-0.5 text-2xs font-medium text-info-fg transition-colors hover:opacity-90"
                    title={tr('点击查看版心溢出（Overfull/Underfull）行', 'Click to inspect Overfull/Underfull badbox lines')}
                    data-testid="latex-diag-badge-badbox"
                  >
                    {tr(`${diagCounts.badbox} 溢出`, `${diagCounts.badbox} badbox`)}
                  </button>
                )}
              </span>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-1">
              {pdfDownloadUrl && (
                <a
                  href={pdfDownloadUrl}
                  download={`${title || pid}.pdf`}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover hover:text-fg"
                  title={tr('下载当前预览 PDF', 'Download preview PDF')}
                  data-testid="latex-download-pdf"
                >
                  <FileDown aria-hidden className="size-3.5" />
                  {tr('下载 PDF', 'PDF')}
                </a>
              )}
              <select
                aria-label={tr('Word 导出版式', 'Word export layout')}
                value={wordProfile}
                onChange={(e) => onSelectWordProfile(e.target.value as WordExportProfile)}
                disabled={wordExporting}
                className="max-w-full rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg focus:outline-none"
                title={tr('选择 Word 导出版式', 'Select Word export layout')}
                data-testid="latex-word-profile"
              >
                <option value="academic">{tr('标准单栏', 'Standard 1-Col')}</option>
                <option value="thesis">{tr('学位论文（大论文）', 'Thesis')}</option>
                <option value="jcip">{tr('中文信息学报（双栏）', 'JCIP (2-Col)')}</option>
              </select>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
                onClick={onRunWordExport}
                disabled={wordExporting || dirty}
                title={
                  dirty
                    ? tr('请先保存（自动保存进行中或手动 Ctrl+S）后再导出', 'Save changes first (Ctrl+S or wait for auto-save) before exporting')
                    : tr('导出 Word（自动中英文排版、公式居中编号靠右、图表编号与 GB/T 7714 参考文献）', 'Export Word (bilingual layout, numbered OMML equations, figures/tables & GB/T 7714 refs)')
                }
                data-testid="latex-export-word"
              >
                <FileDown aria-hidden className="size-3.5" />
                {wordExporting ? tr('导出中…', 'Exporting…') : tr('导出 Word', 'Export Word')}
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover hover:text-fg"
                onClick={() => setSubmissionOpen(true)}
                title={tr('生成干净投稿 ZIP（自动去注释、附带 .bbl 并裁剪未引用图片）', 'Create clean submission ZIP (strips comments, adds .bbl, prunes unused figures)')}
                data-testid="latex-submission-export-btn"
              >
                <Package aria-hidden className="size-3.5" />
                {tr('投稿打包', 'Submission ZIP')}
              </button>
            </div>
          </>
        )}
      </div>

      {submissionOpen && (
        <SubmissionExportDialog pid={pid} open={submissionOpen} onOpenChange={setSubmissionOpen} />
      )}

      {wordExportErr && (
        <div role="alert" className="shrink-0 border-b border-line px-2 py-1 text-xs text-danger" data-testid="latex-word-error">
          {wordExportErr}
        </div>
      )}

      {wordResult && (
        <div className="shrink-0 border-b border-line px-2 py-1 text-xs" data-testid="latex-word-result">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'font-medium',
                wordResult.status === 'pass' && 'text-success',
                wordResult.status === 'degraded' && 'text-warning',
                wordResult.status === 'blocked' && 'text-danger',
              )}
            >
              {tr('Word 导出（', 'Word Export (')}
              {wordResult.profile_display ||
                (wordResult.profile === 'jcip'
                  ? tr('中文信息学报双栏', 'JCIP Two-Column')
                  : wordResult.profile === 'thesis'
                    ? tr('学位论文（按章编号）', 'Thesis (by Chapter)')
                    : tr('标准学术单栏', 'Standard Academic'))}
              {tr('）· ', ') · ')}
              {wordResult.status === 'pass' ? tr('完成', 'Done') : wordResult.status === 'degraded' ? tr('完成（有提示）', 'Done (with notes)') : tr('已阻断', 'Blocked')}
            </span>
            {wordResult.artifacts?.['paper.docx'] && (
              <a
                className="font-medium text-accent underline hover:no-underline"
                href={latexApi.wordArtifactUrl(pid, wordResult.export_id, 'paper.docx')}
                download
                data-testid="latex-word-download"
              >
                {tr('下载 paper.docx', 'Download paper.docx')}
              </a>
            )}
            <span className="ml-auto text-fg-muted" title={`pandoc ${wordResult.tool.pandoc || '?'} · ${wordResult.tool.duration_ms}ms`}>
              {wordResult.tool.duration_ms}ms
            </span>
            <button
              type="button"
              onClick={onCloseWordResult}
              className="rounded px-1 text-fg-muted hover:bg-hover hover:text-fg"
              aria-label={tr('关闭导出结果', 'Close export result')}
            >
              ×
            </button>
          </div>
          {wordResult.degrades.length > 0 && (
            <ul className="mt-0.5 space-y-0.5 text-warning">
              {wordResult.degrades.map((d, i) => (
                <li key={i}>· {d}</li>
              ))}
            </ul>
          )}
          <div className="mt-1 border-t border-line pt-1 leading-5 text-fg-muted" data-testid="latex-word-scope">
            {tr('已按', 'Exported using ')}
            {wordResult.profile === 'jcip'
              ? tr('中文信息学报双栏', 'JCIP Two-Column')
              : wordResult.profile === 'thesis'
                ? tr('学位论文（按章编号）', 'Thesis (by Chapter)')
                : tr('标准学术单栏', 'Standard Academic')}
            {tr(
              '版式生成 Word（含 OMML 公式居中/编号右对齐、三线表与参考文献）， 建议在 Word 中快速核对复杂自定义宏或跨栏浮动体。',
              ' layout (OMML equations, booktabs tables, and bibliography). Please verify complex custom macros or spanning floats in Word.',
            )}
          </div>
          {wordHistory.length > 0 && (
            <div className="mt-1 text-fg-muted" data-testid="latex-word-history">
              {tr('最近导出：', 'Recent exports:')}
              <ul className="mt-0.5 space-y-0.5">
                {wordHistory.map((h) => (
                  <li key={h.export_id} className="flex items-center gap-2">
                    <span className="font-mono text-2xs">{h.export_id}</span>
                    {h.profile_display && <span>{h.profile_display}</span>}
                    {h.stale && <span className="text-warning">{tr('（旧内容）', ' (stale)')}</span>}
                    {h.artifacts?.['paper.docx'] && !h.stale && (
                      <a className="underline hover:no-underline" href={latexApi.wordArtifactUrl(pid, h.export_id, 'paper.docx')} download>
                        {tr('下载', 'Download')}
                      </a>
                    )}
                    {h.status !== 'pass' && <span className="text-warning">{h.status === 'degraded' ? tr('有提示', 'Warnings') : tr('已阻断', 'Blocked')}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {diagList.length > 0 && (diagOpen || diagCounts.error > 0) && (
        <div className="max-h-36 shrink-0 overflow-auto border-b border-line px-2 py-1" data-testid="latex-diagnostics">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs font-medium">
            <span className={cn(diagCounts.error > 0 ? 'text-danger' : diagCounts.warning > 0 ? 'text-warn-fg' : 'text-info-fg')}>
              {tr(`诊断（${visibleDiags.length}）`, `Diagnostics (${visibleDiags.length})`)}
            </span>
            {diagFilter !== 'all' && (
              <button
                type="button"
                className="text-2xs text-fg-muted underline hover:text-fg"
                onClick={() => setDiagFilter('all')}
              >
                {tr('显示全部', 'Show all')}
              </button>
            )}
          </div>
          <ul className="space-y-0.5">
            {visibleDiags.map((d, i) => {
              const targetFile = d.file.replace(/^\.\//, '')
              const sev = diagSeverity(d)
              const sevTone =
                sev === 'error' ? 'text-danger' : sev === 'warning' ? 'text-warn-fg' : 'text-info-fg'
              const sevTag =
                sev === 'error' ? tr('错误', 'ERR') : sev === 'warning' ? tr('警告', 'WARN') : tr('溢出', 'BOX')
              return (
                <li key={i} data-severity={sev}>
                  <button
                    className={cn('w-full truncate text-left text-xs hover:underline', sevTone)}
                    onClick={() => onJumpDiag(targetFile, d.line ?? null)}
                    title={targetFile !== active ? tr(`切换到 ${targetFile} 并跳转`, `Switch to ${targetFile} and jump`) : tr('点击跳到源码行', 'Click to jump to line')}
                  >
                    <span className="mr-1 font-mono text-2xs uppercase opacity-80">[{sevTag}]</span>
                    {d.file}
                    {d.line != null ? `:${d.line}` : ''} — {d.message}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {pdfUrl ? (
          <Suspense fallback={<div className="p-3 text-xs text-fg-muted">{tr('加载 PDF…', 'Loading PDF…')}</div>}>
            <LatexPdfViewer
              url={pdfUrl}
              downloadUrl={pdfDownloadUrl}
              downloadFilename={`${title || pid}.pdf`}
              jumpTarget={previewScroll}
              onInverseSync={onInverseSync}
              building={building}
              stale={previewState === 'stale' || previewState === 'old-ok' || previewState === 'stale-config'}
            />
          </Suspense>
        ) : (
          <div className="p-3 text-xs text-fg-muted" data-testid="latex-pdf-empty">
            {builds.some((b) => b.status === 'error') && !builds.some((b) => b.status === 'ok')
              ? tr('编译失败，无 PDF；可修复诊断后重新编译。', 'Build failed; no PDF generated. Fix diagnostics and rebuild.')
              : tr('编译成功后将在此显示 PDF。', 'PDF preview will appear here after a successful build.')}
          </div>
        )}
      </div>
    </section>
  )
}
