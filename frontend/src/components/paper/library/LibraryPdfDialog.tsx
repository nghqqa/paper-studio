import { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { libraryApi, type LibraryEntry } from '@/lib/api/library'
import { copyText } from '@/lib/download'
import { useI18n } from '@/lib/i18n'

export function LibraryPdfDialog({
  open,
  onOpenChange,
  pid,
  entry,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  pid: string
  entry: LibraryEntry
}) {
  const { tr } = useI18n()
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [text, setText] = useState('')
  const [pages, setPages] = useState<number>(entry.pdf?.pages ?? 0)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setErr('')
    setText('')
    setPages(entry.pdf?.pages ?? 0)
    libraryApi
      .entryPdfText(pid, entry.reference_id)
      .then((res) => {
        if (!active) return
        setText(res.text)
        setPages(res.pages)
      })
      .catch((e: unknown) => {
        if (active) setErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, pid, entry.reference_id, entry.pdf?.pages, entry.pdf?.uploaded_at])

  const pdfUrl = libraryApi.entryPdfUrl(pid, entry.reference_id, entry.pdf?.uploaded_at)

  const copyCite = async () => {
    const ok = await copyText(`\\cite{${entry.citation_key}}`)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } else {
      setErr(tr('无法复制，请允许浏览器访问剪贴板后重试', 'Unable to copy; please allow clipboard access and retry'))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-screen flex-col overflow-hidden sm:max-w-5xl" data-testid="library-pdf-dialog">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 text-sm">
            <FileText aria-hidden className="size-4 text-primary" />
            <span className="truncate">{entry.title || entry.citation_key}</span>
            <span className="rounded bg-sunken px-1.5 py-0.5 font-mono text-xs text-fg-muted">
              {entry.citation_key} · {tr(`${pages} 页`, `${pages} pp.`)}
            </span>
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 border-b border-line pb-2 text-xs text-fg-muted">
          <span className="truncate">
            {entry.authors.slice(0, 3).join(', ')}
            {entry.year ? ` (${entry.year})` : ''}
            {entry.venue ? ` · ${entry.venue}` : ''}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="xs" variant="outline" onClick={() => void copyCite()} data-testid="library-pdf-copy-cite">
              {copied ? <Check aria-hidden className="size-3" /> : <Copy aria-hidden className="size-3" />}
              {copied ? tr('已复制', 'Copied') : tr(`复制 \\cite{${entry.citation_key}}`, `Copy \\cite{${entry.citation_key}}`)}
            </Button>
            <Button asChild size="xs" variant="outline">
              <a href={pdfUrl} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden className="size-3" /> {tr('新窗口打开 PDF', 'Open PDF in New Tab')}
              </a>
            </Button>
          </div>
        </div>
        <div className="grid min-h-96 flex-1 grid-cols-1 gap-3 overflow-hidden md:grid-cols-2">
          <div className="min-h-80 overflow-hidden rounded border border-line bg-app">
            {err ? (
              <div className="flex h-full min-h-96 items-center justify-center p-4 text-center text-xs text-danger">
                {tr('PDF 加载失败：', 'Failed to load PDF: ')}{err}
              </div>
            ) : (
              <iframe src={pdfUrl} title={entry.title || entry.citation_key} className="h-full min-h-96 w-full border-0" />
            )}
          </div>
          <div className="flex min-h-80 flex-col overflow-hidden rounded border border-line bg-sunken p-2">
            <div className="mb-1 shrink-0 text-xs font-medium text-fg-strong">{tr('文字层全文摘录（前 12 页）', 'Extracted Text Excerpt (First 12 Pages)')}</div>
            {loading && <p className="text-xs text-fg-muted">{tr('正在加载文字层…', 'Loading text layer…')}</p>}
            {err && <p role="alert" className="text-xs text-danger">{err}</p>}
            {!loading && !err && (
              <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-5 text-fg" data-testid="library-pdf-extracted-text">
                {text || tr('（该 PDF 未检测到可提取的文字层）', '(No extractable text layer detected in this PDF)')}
              </pre>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
