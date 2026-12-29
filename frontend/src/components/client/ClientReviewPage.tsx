import { useCallback, useEffect, useState, type ClipboardEvent, type CSSProperties } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  FileText,
  Link2Off,
  MessageSquarePlus,
  MessageSquareText,
  RefreshCw,
} from 'lucide-react'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { Toasts } from '@/components/shell/Toasts'
import { Button } from '@/components/ui/button'
import { Count } from '@/components/ui/count'
import { Countdown } from '@/components/ui/countdown'
import { EmptyState, NOT_IMPLEMENTED_TITLE } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusDot } from '@/components/ui/status-dot'
import { useIsDesktop } from '@/hooks/useMisc'
import { api } from '@/lib/api'
import { publicShareApi, type PublicRevisionsResponse } from '@/lib/api/public_share'
import { cn } from '@/lib/utils'
import { pageTitle } from '@/lib/brand'
import { fmtDateTime } from '@/lib/format'
import { tr, useI18n, type Locale } from '@/lib/i18n'
import { useStudio } from '@/store'
import { statusLabel } from '@/types/case'
import type { PublicShareMeta } from '@/types/public-share'
import type { PublicAnchor } from './anchor'
import { ClientPdfView } from './ClientPdfView'
import { CommentSheet } from './CommentSheet'
import { CommentThreads } from './CommentThreads'
import { ConfirmDialog } from './ConfirmDialog'

const DAY = 86400

function daysLeft(expiresAt: number | null): number | null {
  if (!expiresAt) return null
  return Math.ceil((expiresAt - Date.now() / 1000) / DAY)
}

function fmtDate(sec: number): string {
  return fmtDateTime(sec).slice(0, 10)
}

const XML_ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}
const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => XML_ESC[c])

const watermarkText = (meta: PublicShareMeta, locale: Locale) =>
  tr(
    `审阅版 · ${meta.org_name} · v${meta.version} · 仅供确认，请勿外传`,
    `Review Copy · ${meta.org_name} · v${meta.version} · Confidential`,
    locale,
  )

function watermarkMask(text: string): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="420" height="240" viewBox="0 0 420 240">' +
    '<text x="210" y="120" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="12" fill="currentColor" transform="rotate(-30 210 120)">' +
    escapeXml(text) +
    '</text></svg>'
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function permissionText(meta: PublicShareMeta, locale: Locale): string {
  const parts = [
    meta.scope === 'read'
      ? tr('仅阅读', 'View Only', locale)
      : meta.allow_comment
        ? tr('可批注', 'Can Comment', locale)
        : tr('不可批注', 'Comments Disabled', locale),
  ]
  if (meta.allow_download) parts.push(tr('可下载', 'Downloadable', locale))
  if (!meta.allow_copy) parts.push(tr('禁复制', 'No Copy', locale))
  if (meta.scope === 'confirm') parts.push(tr('需确认定稿', 'Approval Required', locale))
  return parts.join(' · ')
}

/** `#/c/<token>` 免登录公开论文审阅页（纯 PDF 审阅 + 页级批注 + 确认定稿） */
export function ClientReviewPage({ token }: { token: string }) {
  const { locale, tr: t } = useI18n()
  const desktop = useIsDesktop()
  const meta = useStudio((s) => s.publicMeta)
  const comments = useStudio((s) => s.publicComments)
  const loading = useStudio((s) => s.publicLoading)
  const expired = useStudio((s) => s.publicExpired)
  const revoked = useStudio((s) => s.publicRevoked)
  const invalid = useStudio((s) => s.publicInvalid)
  const unavailable = useStudio((s) => s.publicUnavailable)
  const error = useStudio((s) => s.publicError)
  const guestName = useStudio((s) => s.guestName)
  const toast = useStudio((s) => s.toast)
  const st = useStudio.getState

  const [composer, setComposer] = useState<{ open: boolean; anchor: PublicAnchor | null }>({ open: false, anchor: null })
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [page, setPage] = useState<{ current: number; total: number }>({ current: 1, total: 0 })
  const [revisions, setRevisions] = useState<PublicRevisionsResponse | null>(null)
  const [viewMode, setViewMode] = useState<'pdf' | 'diff'>('pdf')
  const [selectedText, setSelectedText] = useState<{ quote: string; page: number } | null>(null)
  const onPage = useCallback((current: number, total: number) => setPage({ current, total }), [])

  useEffect(() => {
    void st().openPublic(token)
    return () => st().resetPublic()
  }, [token, st])

  useEffect(() => {
    if (!meta || expired || invalid) return
    const ctrl = new AbortController()
    void publicShareApi
      .publicRevisions(token, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setRevisions(res)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setRevisions(null)
      })
    return () => ctrl.abort()
  }, [token, meta, expired, invalid])

  useEffect(() => {
    document.title = meta
      ? tr(`${meta.title} · 论文审阅`, `${meta.title} · Paper Review`, locale)
      : pageTitle(tr('论文审阅', 'Paper Review', locale), locale)
  }, [meta, locale])

  const openComposer = (anchor: PublicAnchor | null) => {
    setComposer({ open: true, anchor })
  }

  const allowCopy = meta?.allow_copy ?? true
  const onCopy = (e: ClipboardEvent) => {
    if (allowCopy) return
    e.preventDefault()
    toast(t('此链接不允许复制内容', 'Copying is disabled for this review link'), 'info')
  }

  const hasDiffPdf = revisions?.latest_diff?.kind === 'latexdiff'
  const effectiveViewMode = hasDiffPdf ? viewMode : 'pdf'
  const pdfUrl =
    effectiveViewMode === 'diff'
      ? publicShareApi.publicDiffPdfUrl(token, revisions?.latest_diff?.id ?? null)
      : api.publicPdfUrl(token, meta?.build_id)
  const canComment = meta != null && meta.scope !== 'read' && meta.allow_comment
  const canConfirm = meta?.scope === 'confirm'
  const latestVersion = meta ? Math.max(meta.version, meta.latest_version ?? meta.version) : 0
  const latestNeedsBuild = Boolean(meta?.latest_needs_build || (meta != null && !meta.pdf_ready))
  const confirmedThis =
    meta?.confirmation != null &&
    !latestNeedsBuild &&
    meta.confirmation.version === meta.version &&
    (!meta.sha || !meta.confirmation.sha || meta.confirmation.sha === meta.sha) &&
    (!meta.build_id || !meta.confirmation.build_id || meta.confirmation.build_id === meta.build_id)
  const canConfirmNow = canConfirm && !confirmedThis && Boolean(meta?.pdf_ready) && !latestNeedsBuild
  const left = daysLeft(meta?.expires_at ?? null)
  const openCount = comments.filter((c) => !c.resolved).length
  const owner = t('项目所有者', 'the project owner')
  const ready = meta != null && !expired && !invalid

  const currentPage = page.current
  const pageAnchor = useCallback((): PublicAnchor => {
    const n = Math.max(1, currentPage || 1)
    return { block_id: `pdf:page-${n}`, line: n, quote: tr(`第 ${n} 页`, `Page ${n}`, locale) }
  }, [currentPage, locale])

  const wmText = meta ? watermarkText(meta, locale) : ''
  const watermark = meta && (
    <div
      role="presentation"
      data-testid="client-watermark"
      data-text={wmText}
      className="pointer-events-none absolute inset-0 z-base bg-fg-subtle/40 [-webkit-mask-image:var(--client-watermark)] [mask-image:var(--client-watermark)] [print-color-adjust:exact]"
      style={{ '--client-watermark': watermarkMask(wmText) } as CSSProperties}
    />
  )

  return (
    <div data-slot="page" data-testid="page-client" className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] bg-app text-fg" onCopy={onCopy} onCut={onCopy}>
      <span hidden data-testid="client-token">{token}</span>

      <header className="flex h-mobile-topbar shrink-0 items-center gap-group-m border-b border-border bg-app px-page-m md:h-14 md:gap-3 md:px-4" data-testid="client-header">
        <span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm bg-primary text-primary-foreground md:size-8 md:rounded-md">
          <FileCheck2 className="size-4" strokeWidth={2.2} />
        </span>
        {meta ? (
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="truncate text-sm font-semibold text-fg-strong md:text-base" data-testid="client-title" title={meta.title}>{meta.title}</h1>
            <p className="flex min-w-0 items-center gap-1 truncate text-xs text-fg-muted" title={[meta.case_no, meta.org_name, t(`审阅版 v${meta.version}`, `Review v${meta.version}`)].filter(Boolean).join(' · ')}>
              {meta.case_no && (
                <>
                  <span className="font-mono tabular-nums">{meta.case_no}</span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span data-testid="client-org">{meta.org_name}</span>
              <span aria-hidden>·</span>
              <span>
                {t('审阅版', 'Review')} <span className="tabular-nums" data-testid="client-version">v{meta.version}</span>
              </span>
            </p>
          </div>
        ) : (
          <h1 className="flex-1 text-sm font-semibold text-fg-strong">{t('论文审阅', 'Paper Review')}</h1>
        )}
        <LanguageToggle />
        {ready && meta.allow_download && meta.pdf_ready && (
          <Button asChild variant="ghost" size={desktop ? 'md' : 'icon-md'} aria-label={t('下载 PDF', 'Download PDF')} title={t('下载 PDF', 'Download PDF')} data-testid="client-download">
            <a href={pdfUrl} download>
              <Download aria-hidden />
              {desktop && t('下载 PDF', 'Download PDF')}
            </a>
          </Button>
        )}
        {ready && !desktop && canComment && (
          <Button variant="ghost" size="icon-md" aria-label={t(`批注 ${comments.length} 条`, `${comments.length} comments`)} title={t(`批注 ${comments.length} 条`, `${comments.length} comments`)} onClick={() => openComposer(pageAnchor())} data-testid="client-comments-toggle" className="relative">
            <MessageSquareText aria-hidden />
            <Count value={comments.length} tone="brand" className="absolute top-0 right-0" />
          </Button>
        )}
      </header>

      {ready ? (
        <>
          <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_var(--w-companion)]">
            <main aria-label={t('文稿', 'Manuscript')} className="flex min-h-0 min-w-0 flex-col">
              <div
                className={cn(
                  'flex shrink-0 items-center whitespace-nowrap bg-app text-xs text-fg-muted',
                  desktop ? 'h-pdftb gap-2 border-b border-border px-3' : 'min-h-xs-control gap-card-m px-page-m pb-3',
                )}
                data-testid="client-doctb"
              >
                {page.total > 0 ? (
                  <span className="tabular-nums">
                    {t(`第 ${page.current} / ${page.total} 页`, `Page ${page.current} / ${page.total}`)}
                  </span>
                ) : (
                  <span>PDF</span>
                )}
                <span className="tabular-nums text-fg-subtle" data-testid="client-reviewing-badge">
                  {t(`正在审阅 v${meta.version}`, `Reviewing v${meta.version}`)}
                  {meta.build_id ? ` · ${meta.build_id.slice(-8)}` : ''}
                </span>
                {hasDiffPdf && (
                  <div className="inline-flex items-center rounded border border-border bg-sunken p-0.5 text-2xs" data-testid="client-diff-toggle">
                    <button
                      type="button"
                      onClick={() => {
                        setViewMode('pdf')
                        setSelectedText(null)
                      }}
                      className={cn(
                        'rounded px-1.5 py-0.5 transition-colors',
                        effectiveViewMode === 'pdf' ? 'bg-panel font-medium text-fg-strong shadow-xs' : 'text-fg-muted hover:text-fg',
                      )}
                      data-testid="client-view-mode-pdf"
                    >
                      {t('审阅稿', 'Review PDF')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setViewMode('diff')
                        setSelectedText(null)
                      }}
                      className={cn(
                        'rounded px-1.5 py-0.5 transition-colors',
                        effectiveViewMode === 'diff' ? 'bg-panel font-medium text-fg-strong shadow-xs' : 'text-fg-muted hover:text-fg',
                      )}
                      data-testid="client-view-mode-diff"
                    >
                      {t('修订对比版 (Diff)', 'Marked-up Diff')}
                    </button>
                  </div>
                )}
                <span className="flex-1" />
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void st().openPublic(token)}
                  data-testid="client-refresh-meta"
                  title={t('刷新最新版本与构建状态', 'Refresh latest version and build status')}
                >
                  <RefreshCw className="size-3" aria-hidden />
                  {t('刷新状态', 'Refresh')}
                </Button>
                {!desktop && meta.expires_at && (
                  <span className={cn('inline-flex items-center gap-inline-m tabular-nums', left != null && left <= 3 ? 'text-danger-fg' : 'text-fg-muted')} data-testid="client-deadline">
                    <Clock className="size-3.5" aria-hidden />
                    {t(`${fmtDate(meta.expires_at)} 前${canConfirm ? '确认' : '查看'}`, `${canConfirm ? 'Approve' : 'View'} by ${fmtDate(meta.expires_at)}`)}
                  </span>
                )}
                {!desktop && (
                  <span className="inline-flex items-center gap-inline-m tabular-nums">
                    <MessageSquareText className="size-3.5" aria-hidden />
                    {t(`批注 ${comments.length}`, `Comments ${comments.length}`)}
                  </span>
                )}
              </div>

              {latestNeedsBuild && (
                <div
                  role="status"
                  className="flex shrink-0 items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-xs text-fg-strong"
                  data-testid="client-version-status"
                >
                  <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
                  <span className="min-w-0 flex-1">
                    {meta.pdf_ready
                      ? latestVersion > meta.version
                        ? t(
                            `当前正在审阅 v${meta.version} 的已编译 PDF；作者已推进源码至 v${latestVersion}，v${latestVersion} 仍需编译，待编译完成后请刷新查看并重新确认。`,
                            `Currently reviewing compiled PDF for v${meta.version}; source has advanced to v${latestVersion} (not yet compiled). Refresh and re-approve once v${latestVersion} is built.`,
                          )
                        : t(
                            `当前正在审阅 v${meta.version} 的已编译 PDF；源码在 v${meta.version} 后已有未编译修改，仍需编译，待编译完成后请刷新确认。`,
                            `Currently reviewing compiled PDF for v${meta.version}; newer uncompiled edits exist. Refresh and confirm after the author rebuilds.`,
                          )
                      : t(
                          `当前最新源码为 v${latestVersion}，尚未编译生成 PDF，暂不能确认定稿；请等待作者编译完成后刷新。`,
                          `Latest source v${latestVersion} has not been compiled to PDF yet and cannot be approved until built.`,
                        )}
                  </span>
                </div>
              )}

              <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-paper-canvas" data-testid="client-main" data-view="pdf">
                <div className="mx-auto h-full w-full max-w-page">
                  {!meta.pdf_ready ? (
                    <div className="flex h-full items-center justify-center bg-paper-canvas p-page-m" data-testid="client-pdf-pending-paper">
                      <EmptyState
                        icon={FileText}
                        title={t('PDF 尚未生成', 'PDF Not Ready')}
                        reason={t('作者尚未编译或导出当前版本 PDF，请联系项目所有者生成后再试。', 'The author has not compiled or exported a PDF for this version yet. Please contact the project owner.')}
                      />
                    </div>
                  ) : (
                    <ClientPdfView
                      url={pdfUrl}
                      ready={effectiveViewMode === 'diff' ? true : meta.pdf_ready}
                      onPage={onPage}
                      onTextSelect={
                        canComment
                          ? (quote, pg) => setSelectedText(quote ? { quote, page: pg } : null)
                          : undefined
                      }
                    />
                  )}
                </div>
                {canComment && selectedText && (
                  <div
                    className="absolute bottom-4 left-1/2 z-sticky flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-panel px-3 py-1.5 text-xs shadow-lg"
                    data-testid="client-selection-bar"
                  >
                    <span className="max-w-56 truncate text-fg-muted" title={selectedText.quote}>
                      “{selectedText.quote}”
                    </span>
                    <Button
                      size="xs"
                      onClick={() => {
                        openComposer({
                          block_id: `pdf:page-${selectedText.page}`,
                          line: selectedText.page,
                          quote: selectedText.quote,
                        })
                        setSelectedText(null)
                      }}
                      data-testid="client-selection-comment-btn"
                    >
                      <MessageSquarePlus className="size-3.5" aria-hidden />
                      {t('批注所选句', 'Comment Selection')}
                    </Button>
                  </div>
                )}
                {watermark}
              </div>
            </main>

            <aside aria-label={t('批注', 'Comments')} className="hidden min-h-0 flex-col border-l border-border bg-panel lg:flex" data-testid="client-side">
              <div className="flex h-row shrink-0 items-center gap-2 border-b border-border px-4 text-sm font-medium text-fg-strong">
                <MessageSquareText className="size-4 text-fg-icon" aria-hidden />
                {t('批注', 'Comments')}
                <span className="text-xs font-normal text-fg-muted tabular-nums">{t(`${comments.length} 条 · ${openCount} 待处理`, `${comments.length} total · ${openCount} open`)}</span>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-b border-border px-4 py-3 text-xs" data-testid="client-side-meta">
                <dt className="text-fg-subtle">{t('状态', 'Status')}</dt>
                <dd className="text-fg">
                  <StatusDot status={meta.status} size="sm" label={statusLabel(meta.status, locale)} />
                </dd>
                <dt className="text-fg-subtle">{t('截止', 'Deadline')}</dt>
                <dd className="text-fg">
                  {meta.expires_at ? (
                    <Countdown
                      daysLeft={left}
                      size="md"
                      date={t(`${fmtDate(meta.expires_at)} 前${canConfirm ? '确认定稿' : '查看'}`, `${canConfirm ? 'Approve' : 'View'} by ${fmtDate(meta.expires_at)}`)}
                      className="[&>[data-slot=countdown-value]]:text-sm"
                    />
                  ) : (
                    t('长期有效', 'No expiry')
                  )}
                </dd>
                <dt className="text-fg-subtle">{t('权限', 'Access')}</dt>
                <dd className="text-fg">{permissionText(meta, locale)}</dd>
              </dl>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <CommentThreads comments={comments} canComment={canComment} />
              </div>
              {revisions && (revisions.versions.length > 0 || revisions.latest_diff) && (
                <details className="shrink-0 border-t border-border bg-panel px-4 py-2 text-xs" data-testid="client-revisions">
                  <summary className="cursor-pointer select-none font-medium text-fg-strong">
                    {t(`历史版本与修订摘要（${revisions.versions.length}）`, `Revision History (${revisions.versions.length})`)}
                  </summary>
                  <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
                    {revisions.versions.map((v, i) => (
                      <div key={String(v.id ?? i)} className="rounded border border-border bg-app px-2 py-1">
                        <div className="flex items-center justify-between gap-2 text-2xs text-fg-muted">
                          <span className="font-mono">{v.id ?? '—'}</span>
                          <span className="tabular-nums">
                            {v.added != null || v.deleted != null ? `+${v.added ?? 0} / -${v.deleted ?? 0}` : ''}
                          </span>
                        </div>
                        {(v.message || v.label) && (
                          <div className="mt-0.5 truncate text-fg">{v.message || v.label}</div>
                        )}
                      </div>
                    ))}
                    {revisions.latest_diff && (
                      <div className="rounded border border-border bg-app px-2 py-1.5 text-2xs text-fg-muted" data-testid="client-latest-diff">
                        <div className="font-medium text-fg-strong">
                          {revisions.latest_diff.kind === 'latexdiff'
                            ? t('最近差异对比（latexdiff）', 'Latest Diff (latexdiff)')
                            : t('最近差异摘要（Word）', 'Latest Diff Summary (Word)')}
                        </div>
                        {revisions.latest_diff.kind === 'latexdiff' ? (
                          <div className="mt-0.5 font-mono">
                            {String(revisions.latest_diff.base_ref ?? '').slice(0, 8)} → {String(revisions.latest_diff.target_ref ?? '').slice(0, 8)}
                          </div>
                        ) : revisions.latest_diff.redacted ? (
                          <div className="mt-0.5">{t('此链接禁复制，差异文本已脱敏隐藏', 'Diff text hidden (copying disabled)')}</div>
                        ) : (
                          <div className="mt-0.5 tabular-nums">
                            +{revisions.latest_diff.added ?? 0} / -{revisions.latest_diff.removed ?? 0}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </details>
              )}
            </aside>
          </div>

          <footer aria-label={t('确认操作', 'Review Actions')} className="z-sticky shrink-0 border-t border-border bg-panel pb-[env(safe-area-inset-bottom)]" data-testid="client-actionbar">
            <div className="flex h-action-bar items-center gap-group-m px-page-m md:gap-3 md:px-4">
              {confirmedThis && meta.confirmation ? (
                <p className="flex min-w-0 flex-1 items-center gap-2 text-sm text-fg" data-testid="client-confirmed">
                  <CheckCircle2 className="size-4 shrink-0 text-ok-dot" aria-hidden />
                  <span className="flex min-w-0 flex-col md:flex-row md:items-baseline md:gap-1">
                    <span className="truncate font-medium text-fg-strong" title={meta.confirmation.name}>{meta.confirmation.name}</span>
                    <span className="truncate text-xs text-fg-muted md:text-sm md:text-fg">
                      {t(`已于 ${fmtDateTime(meta.confirmation.confirmed_at)} 确认 v${meta.confirmation.version}`, `approved v${meta.confirmation.version} on ${fmtDateTime(meta.confirmation.confirmed_at)}`)}
                    </span>
                  </span>
                </p>
              ) : meta.scope === 'read' ? (
                <p className="flex-1 text-sm text-fg-muted" data-testid="client-readonly-hint">
                  {t(`此链接仅供阅读；如有意见请直接联系${owner}。`, `This link is view-only. Please contact ${owner} with any feedback.`)}
                </p>
              ) : latestNeedsBuild ? (
                <p className="hidden min-w-0 flex-1 truncate text-xs text-warning md:block" data-testid="client-needs-build-hint">
                  {latestVersion > meta.version
                    ? t(
                        `正在审阅 v${meta.version} · v${latestVersion} 仍需编译后重新确认`,
                        `Reviewing v${meta.version} · v${latestVersion} requires build before approval`,
                      )
                    : t(
                        `当前版本 v${latestVersion} 仍需编译生成 PDF 后才能确认定稿`,
                        `v${latestVersion} requires a compiled PDF before final approval`,
                      )}
                </p>
              ) : meta.confirmation ? (
                <p className="hidden min-w-0 flex-1 truncate text-xs text-fg-muted md:block" data-testid="client-confirmed-old">
                  {t(`v${meta.confirmation.version} 已于 ${fmtDateTime(meta.confirmation.confirmed_at)} 确认，本版 v${meta.version} 有更新，需重新确认`, `v${meta.confirmation.version} was approved on ${fmtDateTime(meta.confirmation.confirmed_at)}; v${meta.version} has updates and requires re-approval`)}
                </p>
              ) : (
                <p className="hidden min-w-0 flex-1 truncate text-xs text-fg-muted md:block">
                  {!desktop && openCount > 0 ? t(`${openCount} 条批注待${owner}处理 · `, `${openCount} open comments for ${owner} · `) : ''}
                  {canConfirm
                    ? t(`确认定稿后${owner}将进入投稿流程；仍可继续批注。`, `Once approved, ${owner} will proceed to submission; you can still add comments.`)
                    : t(`意见会实时同步给${owner}。`, `Comments are shared directly with ${owner}.`)}
                </p>
              )}
              {canComment && (
                <Button
                  variant={!desktop && !canConfirmNow ? 'default' : 'secondary'}
                  size="lg"
                  className={cn(!desktop && (confirmedThis ? 'shrink-0' : 'flex-1'))}
                  onClick={() => openComposer(pageAnchor())}
                  data-testid="client-comment"
                >
                  <MessageSquarePlus aria-hidden />
                  {t('有意见', 'Add Comment')}
                  {!desktop && comments.length > 0 && <span className="tabular-nums">({comments.length})</span>}
                </Button>
              )}
              {canConfirm && !confirmedThis && (
                <Button
                  size="lg"
                  className={cn('md:min-w-40', !desktop && 'flex-1')}
                  disabled={!canConfirmNow}
                  title={
                    latestNeedsBuild
                      ? t('最新版本尚未编译生成 PDF，暂不能确认定稿', 'Latest version is not compiled to PDF yet')
                      : undefined
                  }
                  onClick={() => setConfirmOpen(true)}
                  data-testid="client-confirm"
                >
                  <CheckCircle2 aria-hidden />
                  {t('确认定稿', 'Approve Final')}
                </Button>
              )}
            </div>
          </footer>

          <CommentSheet
            open={composer.open}
            onOpenChange={(open) => setComposer((c) => ({ ...c, open }))}
            anchor={composer.anchor}
            comments={comments}
            guestName={guestName}
            ownerLabel={owner}
            onGuestName={(n) => st().setGuestName(n)}
            onSubmit={async (body) => {
              const anchor = composer.anchor ?? pageAnchor()
              const ok = await st().addPublicComment({ anchor, body })
              if (ok) toast(t(`意见已发送给${owner}`, `Comment sent to ${owner}`), 'success')
              return ok
            }}
          />
          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            version={meta.version}
            guestName={guestName}
            ownerLabel={owner}
            isPaper
            onGuestName={(n) => st().setGuestName(n)}
            onConfirm={async (note) => {
              const targetVersion = meta.version
              const ok = await st().confirmPublic(note)
              if (ok) toast(t(`已确认定稿 v${targetVersion}`, `Approved final v${targetVersion}`), 'success')
              return ok
            }}
            lastError={error}
          />
        </>
      ) : (
        <main className="row-span-2 flex min-h-0 items-start justify-center overflow-y-auto bg-paper-canvas p-4" data-testid="client-main">
          {loading || (!error && !meta) ? (
            <div className="flex w-full max-w-sm flex-col gap-4 pt-6" data-testid="client-loading" role="status" aria-label={t('正在打开审阅链接', 'Opening review link')}>
              <Skeleton className="h-8 w-40 self-center" />
              <Skeleton className="aspect-[210/297] w-full bg-paper shadow-paper" />
            </div>
          ) : expired ? (
            <EmptyState
              icon={revoked ? Link2Off : Clock}
              title={
                revoked
                  ? t(`审阅链接已被撤销，请联系${owner}`, `Review link revoked — contact ${owner}`)
                  : t(`链接已过期，请联系${owner}`, `Link expired — contact ${owner}`)
              }
              reason={
                revoked
                  ? t(
                      `此审阅链接已被${owner}撤销；如需继续查看，请让${owner}重新发送新链接。`,
                      `This review link was revoked by ${owner}. Ask ${owner} to send a new link.`,
                    )
                  : t(
                      `审阅链接已过期；如需继续查看，请让${owner}重新发送链接。`,
                      `This review link has expired. Ask ${owner} to send a new link.`,
                    )
              }
              className="pt-10"
              data-testid="client-expired"
              data-revoked={revoked || undefined}
            />
          ) : invalid ? (
            <EmptyState
              icon={Link2Off}
              title={t('链接失效', 'Invalid Link')}
              reason={t(`这个审阅链接不存在或已被删除；请核对链接是否完整，或让${owner}重新发送。`, `This review link does not exist or has been removed. Check the URL or ask ${owner} for a new link.`)}
              className="pt-10"
              data-testid="client-invalid"
            />
          ) : unavailable ? (
            <EmptyState
              icon={FileCheck2}
              title={t(NOT_IMPLEMENTED_TITLE, 'Feature in Development')}
              reason={t(`公开审阅链接尚未在此部署开放，请联系${owner}获取文件。`, `Public review links are not enabled on this server. Please contact ${owner}.`)}
              className="pt-10"
              data-testid="client-unavailable"
            />
          ) : (
            <EmptyState
              icon={AlertTriangle}
              title={t('无法打开审阅链接', 'Unable to Open Review Link')}
              reason={error ?? t(`请检查链接是否完整，或联系${owner}。`, `Check the link URL or contact ${owner}.`)}
              className="pt-10"
              data-testid="client-error"
              action={
                <Button variant="secondary" size={desktop ? 'md' : 'xl'} onClick={() => void st().openPublic(token)} data-testid="client-retry">
                  <RefreshCw aria-hidden />
                  {t('重试', 'Retry')}
                </Button>
              }
            />
          )}
        </main>
      )}
      <Toasts />
    </div>
  )
}
