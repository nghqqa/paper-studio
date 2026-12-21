import { useEffect, useRef, useState } from 'react'
import { Document, Page } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfDocumentOptions } from '@/lib/pdfjs'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { Loader2, RotateCw } from 'lucide-react'
import { withFetchTimeout } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { Button } from '@/components/ui/button'

const destroyedDocs = new WeakSet<PDFDocumentProxy>()

function destroyDoc(doc?: PDFDocumentProxy | null) {
  if (!doc || typeof doc.destroy !== 'function' || destroyedDocs.has(doc)) return
  destroyedDocs.add(doc)
  void Promise.resolve(doc.destroy()).catch(() => undefined)
}

/**
 * 轻量 PDF 预览组件（Structured 预览、LaTeX 素材 PDF 弹层等通用只读场景）：
 * 由宿主 `lazy()` 引入，避免将依赖 DOMMatrix 的 pdfjs-dist 拉入测试环境。
 */
export default function SimplePdfView({ url, width: fixedWidth, scrollToPage, onPageClick }: {
  url: string
  width?: number
  scrollToPage?: number | null
  onPageClick?(info: { page: number; xPt: number; yPt: number }): void
}) {
  const { tr } = useI18n()
  const containerRef = useRef<HTMLDivElement>(null)
  const [pages, setPages] = useState(0)
  const [measuredWidth, setMeasuredWidth] = useState<number | undefined>(undefined)
  const width = fixedWidth != null ? Math.max(120, fixedWidth) : measuredWidth
  const pageSizePt = useRef<Record<number, { w: number; h: number }>>({})
  const pageWrapRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const intersectingRef = useRef<Set<number>>(new Set())
  const retryTimer = useRef<number | null>(null)
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2, 3, 4, 5]))
  const [file, setFile] = useState<{ data: Uint8Array } | null>(null)
  const [loadErr, setLoadErr] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const retriedFor = useRef<string | null>(null)
  const prevUrlRef = useRef(url)
  const docKey = `${url}:${retryTick}`
  const activeDocKeyRef = useRef(docKey)
  activeDocKeyRef.current = docKey

  useEffect(() => {
    if (fixedWidth != null) return
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const w = Math.min(794, Math.max(120, el.clientWidth - 24))
      setMeasuredWidth((prev) => (prev === w ? prev : w))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fixedWidth])

  useEffect(() => {
    if (!scrollToPage) return
    const el = pageWrapRefs.current[scrollToPage]
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }, [scrollToPage, pages])

  useEffect(() => {
    if (pages <= 5 || typeof IntersectionObserver === 'undefined') return
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset.pageNum)
          if (!p) continue
          if (e.isIntersecting) intersectingRef.current.add(p)
          else intersectingRef.current.delete(p)
        }
        const next = new Set<number>()
        if (intersectingRef.current.size === 0) {
          for (let i = 1; i <= Math.min(5, pages); i++) next.add(i)
        } else {
          for (const p of intersectingRef.current) {
            for (let d = -1; d <= 1; d++) {
              if (p + d >= 1 && p + d <= pages) next.add(p + d)
            }
          }
        }
        setVisiblePages((prev) => {
          if (prev.size === next.size && [...prev].every((p) => next.has(p))) return prev
          return next
        })
      },
      { rootMargin: '400px 0px' },
    )
    for (let i = 1; i <= pages; i++) {
      const el = pageWrapRefs.current[i]
      if (el) obs.observe(el)
    }
    return () => obs.disconnect()
  }, [pages, docKey])

  const scheduleRetry = (u: string) => {
    if (retriedFor.current === u) {
      setLoadErr(true)
      return
    }
    retriedFor.current = u
    if (retryTimer.current != null) window.clearTimeout(retryTimer.current)
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = null
      if (prevUrlRef.current === u) setRetryTick((t) => t + 1)
    }, 800)
  }

  useEffect(() => () => {
    if (retryTimer.current != null) window.clearTimeout(retryTimer.current)
  }, [])

  // 仅在 keyed <Document> 卸载/替换后销毁旧代理，防止仍挂载的组件引用已销毁对象。
  useEffect(() => {
    return () => {
      destroyDoc(docRef.current)
      docRef.current = null
    }
  }, [docKey])

  useEffect(() => {
    const urlChanged = prevUrlRef.current !== url
    prevUrlRef.current = url
    if (urlChanged) {
      retriedFor.current = null
      if (retryTimer.current != null) {
        window.clearTimeout(retryTimer.current)
        retryTimer.current = null
      }
    }
    intersectingRef.current.clear()
    pageSizePt.current = {}
    pageWrapRefs.current = {}
    setFile(null)
    setPages(0)
    setVisiblePages(new Set([1, 2, 3, 4, 5]))
    setLoadErr(false)
    const ctrl = new AbortController()
    fetch(url, { signal: withFetchTimeout(ctrl.signal), cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        if (ctrl.signal.aborted) return
        setLoadErr(false)
        setFile({ data: new Uint8Array(await r.arrayBuffer()) })
      })
      .catch(() => {
        if (!ctrl.signal.aborted) scheduleRetry(url)
      })
    return () => ctrl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, retryTick])

  return (
    <div
      className="flex flex-col items-center gap-3 p-3"
      ref={containerRef}
    >
      <Document
        key={docKey}
        file={file}
        options={pdfDocumentOptions}
        onLoadSuccess={(d) => {
          if (activeDocKeyRef.current !== docKey) {
            destroyDoc(d)
            return
          }
          if (docRef.current && docRef.current !== d) {
            destroyDoc(docRef.current)
          }
          docRef.current = d
          setPages(d.numPages)
        }}
        onLoadError={() => scheduleRetry(url)}
        loading={<Loader2 className="size-5 animate-spin text-fg-muted" aria-label={tr('加载中', 'Loading')} />}
        error={<FailBox onRetry={() => setRetryTick((t) => t + 1)} />}
        noData={
          loadErr ? (
            <FailBox onRetry={() => setRetryTick((t) => t + 1)} />
          ) : (
            <Loader2 className="size-5 animate-spin text-fg-muted" aria-label={tr('加载中', 'Loading')} />
          )
        }
      >
        {Array.from({ length: pages }, (_, i) => {
          const n = i + 1
          const shouldRender = pages <= 5 || typeof IntersectionObserver === 'undefined' || visiblePages.has(n) || scrollToPage === n
          const estH = width ? Math.round(width * 1.414) : 400
          return (
          <div
            key={i}
            data-page-num={n}
            className="mb-3 shadow-sm"
            style={!shouldRender ? { width, minHeight: estH } : undefined}
            ref={(el) => { pageWrapRefs.current[n] = el }}
            onClick={onPageClick && width
              ? (e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  if (rect.width === 0 || rect.height === 0) return
                  const dims = pageSizePt.current[n]
                  const rx = (e.clientX - rect.left) / rect.width
                  const ry = (e.clientY - rect.top) / rect.height
                  const wPt = dims?.w ?? rect.width * 0.75
                  const hPt = dims?.h ?? rect.height * 0.75
                  onPageClick({ page: n, xPt: rx * wPt, yPt: ry * hPt })
                }
              : undefined}
          >
            {shouldRender && (
              <Page
                pageNumber={n}
                width={width}
                renderAnnotationLayer={false}
                onLoadSuccess={onPageClick
                  ? (page) => {
                      const v = page.getViewport({ scale: 1 })
                      pageSizePt.current[page.pageNumber ?? n] = { w: v.width, h: v.height }
                    }
                  : undefined}
                error={
                  <p className="text-xs text-fg-muted" role="alert" data-testid="attachment-pdf-page-error">
                    {tr(`第 ${n} 页渲染失败`, `Failed to render page ${n}`)}
                  </p>
                }
              />
            )}
          </div>
          )
        })}
      </Document>
      {pages > 0 && <span className="text-xs text-fg-muted tabular">{tr(`${pages} 页`, `${pages} ${pages === 1 ? 'page' : 'pages'}`)}</span>}
    </div>
  )
}

function FailBox({ onRetry }: { onRetry: () => void }) {
  const { tr } = useI18n()
  return (
    <div className="flex flex-col items-center gap-2">
      <p className="text-xs text-danger-fg">{tr('PDF 加载失败', 'Failed to load PDF')}</p>
      <Button variant="ghost" size="sm" onClick={onRetry} data-testid="attachment-pdf-retry">
        <RotateCw aria-hidden className="size-3.5" />
        {tr('重试', 'Retry')}
      </Button>
    </div>
  )
}
