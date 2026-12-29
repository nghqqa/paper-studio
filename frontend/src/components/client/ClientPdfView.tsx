import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfDocumentOptions } from '@/lib/pdfjs'
import 'react-pdf/dist/Page/TextLayer.css'
import { CircleAlert, FileText, RefreshCw } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { A4_RATIO, A4_WIDTH_PX } from '@/components/pdf/pdfZoom'
import { withFetchTimeout } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { FOCUS_RING_INSET, cn } from '@/lib/utils'

const GAP = 16
const OVERSCAN = 1
const MIN_PAGE_WIDTH = 240
/** 1440 下适宽到 max-w 1280 会把 A4 放大近两倍；封顶到 A4 实际尺寸 ×1.1，仍居中 */
const MAX_PAGE_WIDTH = Math.round(A4_WIDTH_PX * 1.1)

interface Props {
  url: string
  /** meta.pdf_ready=false：后端尚无 PDF，显示空态而不发请求 */
  ready: boolean
  className?: string
  /** 视口顶部所在页 / 总页数（顶部 PDF 工具条显示） */
  onPage?: (current: number, total: number) => void
  /** 文本层拖选文本回调（用于发起划词批注） */
  onTextSelect?: (quote: string, page: number) => void
}

/**
 * 客户审阅页 PDF（21 §4.5）：真实 LibreOffice PDF（后端已加水印页脚），连续页、适宽、只渲染视口 ± 1 页；
 * pdf.js 文字层开启 → 拖选 / 长按出「有意见」（选区由 ClientReviewPage 监听）。无缩放工具条、无下载按钮（下载按 meta.allow_download 放在顶栏）。
 */
export function ClientPdfView({ url, ready, className, onPage, onTextSelect }: Props) {
  const { tr } = useI18n()
  const scroller = useRef<HTMLDivElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const [box, setBox] = useState(600)
  const [loaded, setLoaded] = useState<{ url: string; data: Uint8Array | null } | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [pageRatios, setPageRatios] = useState<Record<number, number>>({})
  const [defaultRatio, setDefaultRatio] = useState(A4_RATIO)
  const [retryTick, setRetryTick] = useState(0)
  const [renderFailed, setRenderFailed] = useState<string | null>(null)
  const data = loaded?.url === url ? loaded.data : null
  const file = useMemo(() => (data ? { data } : null), [data])
  const failed = (loaded?.url === url && loaded.data === null) || renderFailed === url
  const [range, setRange] = useState({ from: 1, to: 1 + OVERSCAN * 2 })
  const [current, setCurrent] = useState(1)

  const pageWidth = Math.max(MIN_PAGE_WIDTH, Math.min(MAX_PAGE_WIDTH, box))
  const getPageHeight = useCallback(
    (n: number) => Math.round(pageWidth * (pageRatios[n] ?? defaultRatio)),
    [pageWidth, pageRatios, defaultRatio],
  )
  const pageTops = useMemo(() => {
    const tops: number[] = []
    let y = 0
    const count = Math.max(1, numPages)
    for (let i = 1; i <= count; i += 1) {
      tops.push(y)
      y += getPageHeight(i) + GAP
    }
    return tops
  }, [numPages, getPageHeight])
  const defaultPageHeight = Math.round(pageWidth * defaultRatio)

  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setBox(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!ready) return
    void Promise.resolve(docRef.current?.destroy?.()).catch(() => undefined)
    docRef.current = null
    const ctrl = new AbortController()
    void (async () => {
      try {
        const res = await fetch(url, { signal: withFetchTimeout(ctrl.signal), cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = new Uint8Array(await res.arrayBuffer())
        if (!ctrl.signal.aborted) {
          setRenderFailed(null)
          setLoaded({ url, data })
        }
      } catch {
        if (!ctrl.signal.aborted) setLoaded({ url, data: null })
      }
    })()
    return () => ctrl.abort()
  }, [url, ready, retryTick])

  const updateRange = useCallback(() => {
    const el = scroller.current
    if (!el || pageTops.length === 0) return
    const viewTop = el.scrollTop
    const viewBottom = el.scrollTop + el.clientHeight
    const probeY = el.scrollTop + el.clientHeight / 3
    let first = 1
    let last = 1
    let curPage = 1
    for (let i = 0; i < pageTops.length; i += 1) {
      const n = i + 1
      const top = pageTops[i]
      const bottom = top + getPageHeight(n)
      if (bottom >= viewTop && first === 1 && n > 1 && pageTops[i - 1] + getPageHeight(n - 1) < viewTop) {
        first = n
      }
      if (top <= viewBottom) last = n
      if (top <= probeY) curPage = n
    }
    setCurrent(Math.min(Math.max(1, curPage), Math.max(1, numPages)))
    setRange((r) => {
      const from = Math.max(1, first - OVERSCAN)
      const to = last + OVERSCAN
      return r.from === from && r.to === to ? r : { from, to }
    })
  }, [pageTops, getPageHeight, numPages])

  useEffect(() => {
    updateRange()
  }, [updateRange, numPages])

  useEffect(() => {
    onPage?.(current, numPages)
  }, [onPage, current, numPages])

  const raf = useRef(0)
  useEffect(() => () => {
    if (raf.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf.current)
    void Promise.resolve(docRef.current?.destroy?.()).catch(() => undefined)
    docRef.current = null
  }, [])
  const onScroll = useCallback(() => {
    if (raf.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      updateRange()
    })
  }, [updateRange])

  const options = useMemo(() => ({ ...pdfDocumentOptions }), [])

  const handleMouseUp = useCallback(() => {
    if (!onTextSelect) return
    const sel = window.getSelection()
    const raw = (sel?.toString() ?? '').replace(/\s+/g, ' ').trim()
    if (!raw) {
      onTextSelect('', current)
      return
    }
    const anchorNode = sel?.anchorNode
    const el =
      anchorNode instanceof Element
        ? anchorNode
        : anchorNode?.parentElement ?? null
    const pageHost = el?.closest<HTMLElement>('[data-page]')
    const pageNo = pageHost ? Number.parseInt(pageHost.dataset.page || '', 10) : current
    onTextSelect(raw.slice(0, 240), Number.isFinite(pageNo) && pageNo > 0 ? pageNo : current)
  }, [onTextSelect, current])

  if (!ready) {
    return (
      <div className={cn('flex h-full items-center justify-center bg-paper-canvas', className)} data-testid="client-pdf-pending">
        <EmptyState
          icon={FileText}
          title={tr('PDF 尚未生成', 'PDF Not Ready')}
          reason={tr('作者尚未编译或导出本版 PDF，请稍后刷新重试。', 'The PDF for this version has not been compiled yet. Please refresh later.')}
        />
      </div>
    )
  }

  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      onMouseUp={handleMouseUp}
      role="region"
      aria-label={tr('PDF 审阅', 'PDF Review')}
      tabIndex={0}
      className={cn('relative h-full overflow-y-auto overflow-x-hidden bg-paper-canvas p-page-m md:px-5 md:py-5', FOCUS_RING_INSET, className)}
      data-testid="client-pdf"
    >
      {failed ? (
        <Alert variant="danger" className="mx-auto flex w-fit flex-wrap items-center gap-3" data-testid="client-pdf-failed">
          <CircleAlert aria-hidden />
          <span>{tr('PDF 加载失败，请重试', 'Failed to load PDF. Please try again.')}</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setLoaded(null)
              setRenderFailed(null)
              setRetryTick((t) => t + 1)
            }}
            data-testid="client-pdf-retry"
          >
            <RefreshCw className="size-3" aria-hidden />
            {tr('重试', 'Retry')}
          </Button>
        </Alert>
      ) : !file ? (
        <div className="mx-auto flex flex-col gap-4" style={{ width: pageWidth }} data-testid="client-pdf-loading">
          <Skeleton className="bg-paper shadow-paper" style={{ height: defaultPageHeight }} />
          <span className="sr-only" role="status">{tr('正在加载 PDF…', 'Loading PDF…')}</span>
        </div>
      ) : (
        <div className="mx-auto flex flex-col items-center" style={{ width: pageWidth }} data-testid="client-pdf-doc">
          <Document
            file={file}
            options={options}
            loading={null}
            error={<div className="p-6 text-sm text-danger-fg">{tr('PDF 加载失败', 'Failed to load PDF')}</div>}
            onLoadSuccess={(doc) => {
              if (docRef.current && docRef.current !== doc) {
                void Promise.resolve(docRef.current.destroy?.()).catch(() => undefined)
              }
              docRef.current = doc
              setNumPages(doc.numPages)
              setPageRatios({})
              if (typeof doc.getPage === 'function') {
                void doc.getPage(1).then((p) => {
                  const vp = p.getViewport({ scale: 1 })
                  if (vp.width > 0 && vp.height > 0) {
                    const r = vp.height / vp.width
                    setDefaultRatio(r)
                    setPageRatios((prev) => ({ ...prev, 1: r }))
                  }
                }).catch(() => undefined)
              }
            }}
            onLoadError={() => setRenderFailed(url)}
            className="flex flex-col items-center"
          >
            {Array.from({ length: numPages }, (_, i) => {
              const n = i + 1
              const inRange = n >= range.from && n <= range.to
              const h = getPageHeight(n)
              return (
                <div key={n} style={{ width: pageWidth, height: h, marginBottom: GAP }} className="relative bg-paper text-paper-fg shadow-paper" data-page={n}>
                  {inRange && (
                    <Page
                      pageNumber={n}
                      width={pageWidth}
                      renderAnnotationLayer={false}
                      loading={null}
                      onLoadSuccess={(page) => {
                        const vp = page.getViewport({ scale: 1 })
                        if (vp.width > 0 && vp.height > 0) {
                          const r = vp.height / vp.width
                          setPageRatios((prev) => (prev[n] != null && Math.abs(prev[n] - r) < 0.002 ? prev : { ...prev, [n]: r }))
                        }
                      }}
                    />
                  )}
                  <span className="pointer-events-none absolute -bottom-4 right-0 text-2xs tabular-nums text-fg-muted">
                    {n} / {numPages}
                  </span>
                </div>
              )
            })}
          </Document>
        </div>
      )}
    </div>
  )
}
