import { useEffect, useState, type DragEvent } from 'react'
import { BookOpen, ChevronDown, ChevronRight, CircleAlert, FilePlus2, FileUp, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { latexApi } from '@/lib/api/latex'
import { libraryApi, type ImportReply, type LibraryReply, type PdfExtractFileReport, type ZoteroImportSource } from '@/lib/api/library'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { errText } from './types'
import { ZoteroImportSection } from './ZoteroImportSection'

export function ImportTab({
  pid,
  lib,
  canEdit,
  onDone,
  onError,
}: {
  pid: string
  lib: LibraryReply | null
  canEdit: boolean
  onDone: (msg: string) => Promise<void>
  onError: (s: string) => void
}) {
  const { tr } = useI18n()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<ImportReply | null>(null)
  const [busy, setBusy] = useState(false)
  const [targets, setTargets] = useState<Set<number>>(new Set())
  const [targetBib, setTargetBib] = useState('')
  const [newBibName, setNewBibName] = useState('')
  const [renames, setRenames] = useState<Record<number, string>>({})
  const [previewSeq, setPreviewSeq] = useState(0)
  const [zotOpen, setZotOpen] = useState(false)
  const [zotSource, setZotSource] = useState<ZoteroImportSource | null>(null)
  const [pdfFiles, setPdfFiles] = useState<PdfExtractFileReport[] | null>(null)
  const [dragging, setDragging] = useState(false)

  const bibFiles = lib?.bib_files ?? []
  useEffect(() => {
    if (!targetBib && bibFiles.length) setTargetBib(bibFiles[0])
  }, [bibFiles, targetBib])

  const doPreview = async (raw?: string) => {
    const payload = raw ?? text
    if (!payload.trim()) return
    setBusy(true)
    try {
      const r = await libraryApi.import(pid, payload)
      setPreview(r)
      setPreviewSeq((n) => n + 1)
      setRenames({})
      setZotSource(null)
      setPdfFiles(null)
      setTargets(new Set(r.entries.map((_, i) => i)))
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const doExtractPdfs = async (fileList: FileList | File[]) => {
    const pdfs = Array.from(fileList).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf',
    )
    if (!pdfs.length) {
      onError(tr('请选择或拖入 .pdf 论文文件', 'Please select or drop .pdf paper files'))
      return
    }
    setBusy(true)
    try {
      const r = await libraryApi.extractPdf(pid, pdfs)
      setPreview(r)
      setPreviewSeq((n) => n + 1)
      setRenames({})
      setZotSource(null)
      setPdfFiles(r.files)
      setTargets(new Set(r.entries.map((_, i) => i)))
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const onDropFiles = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    if (busy || !e.dataTransfer.files?.length) return
    const dropped = Array.from(e.dataTransfer.files)
    const pdfs = dropped.filter((f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf')
    if (pdfs.length) {
      void doExtractPdfs(pdfs)
      return
    }
    const bib = dropped.find((f) => /\.(bib|txt)$/i.test(f.name))
    if (bib) {
      void bib.text().then((t) => {
        setText(t)
        return doPreview(t)
      })
    }
  }

  const doCommit = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const chosen = preview.entries.filter((_e, i) => targets.has(i))
      if (!chosen.length) return
      const entries = chosen.map((e) => {
        const origIdx = preview.entries.indexOf(e)
        const key = renames[origIdx] || e.citation_key
        return { ...e, citation_key: key }
      })
      let baseSha: string | null = null
      if (lib?.mode === 'bib') {
        const f = await latexApi.read(pid, targetBib)
        baseSha = f.sha
      }
      const r = await libraryApi.commit(
        pid,
        entries as unknown as Record<string, unknown>[],
        lib?.mode === 'bib' ? targetBib : null,
        baseSha,
        zotSource ?? undefined,
      )
      const pdfSuffix = r.attached_pdfs
        ? tr(`，已自动归档 ${r.attached_pdfs} 份 PDF 原文`, `, auto-attached ${r.attached_pdfs} PDF(s)`)
        : ''
      await onDone(
        tr(
          `已导入 ${r.reference_ids.length} 条${zotSource ? `（来自 Zotero「${zotSource.group_name}」）` : ''}到 ${lib?.mode === 'bib' ? targetBib : '项目文献清单'}${pdfSuffix}`,
          `Imported ${r.reference_ids.length} entr${r.reference_ids.length === 1 ? 'y' : 'ies'}${zotSource ? ` (from Zotero "${zotSource.group_name}")` : ''} into ${lib?.mode === 'bib' ? targetBib : 'project library'}${pdfSuffix}`,
        ),
      )
      setPreview(null)
      setPreviewSeq((n) => n + 1)
      setRenames({})
      setText('')
      setZotSource(null)
      setPdfFiles(null)
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const createBib = async () => {
    const name = newBibName.trim().endsWith('.bib') ? newBibName.trim() : `${newBibName.trim()}.bib`
    if (!name || name === '.bib') return
    setBusy(true)
    try {
      const r = await libraryApi.newBibFile(pid, name)
      await onDone(
        tr(
          `已创建 ${r.path}（记得在正文 \\bibliography{...} 中引用它）`,
          `Created ${r.path} (remember to reference it in \\bibliography{...})`,
        ),
      )
      setTargetBib(name)
      setNewBibName('')
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={cn(
        'min-h-0 flex-1 overflow-auto p-2 text-xs transition-colors',
        dragging && 'rounded border-2 border-dashed border-primary bg-primary-soft/30',
      )}
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDropFiles}
      data-testid="library-import"
    >
      <div className="mb-1 text-fg-muted">
        {tr(
          '粘贴 BibTeX / GB/T 7714 引文，上传 .bib，或直接拖拽论文 PDF 至此区域（自动提取 DOI / arXiv / 标题补全题录）：',
          'Paste BibTeX / GB/T 7714 citations, upload .bib, or drop paper PDFs here (auto-extracts DOI / arXiv / title metadata):',
        )}
      </div>
      <textarea
        className="h-32 w-full rounded border border-line bg-panel p-1.5 font-mono text-2xs"
        placeholder={'@article{key2020,\n  title = {…},\n  author = {…},\n  year = {2020}\n}'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        data-testid="library-import-text"
      />
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          className="h-6 px-2"
          disabled={busy || !text.trim()}
          onClick={() => void doPreview()}
          data-testid="library-import-preview"
        >
          {busy ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <Plus aria-hidden className="size-3" />} {tr('解析预览', 'Parse & Preview')}
        </Button>
        <label className="cursor-pointer rounded border border-line px-1.5 py-0.5 hover:bg-hover">
          {tr('上传 .bib', 'Upload .bib')}
          <input
            type="file"
            accept=".bib,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              void file.text().then((t) => {
                setText(t)
                return doPreview(t)
              })
            }}
          />
        </label>
        <label
          className="inline-flex cursor-pointer items-center gap-1 rounded border border-line px-1.5 py-0.5 hover:bg-hover"
          title={tr('上传或拖入 1~10 篇论文 PDF，自动提取 DOI/arXiv 联网补全题录', 'Upload or drop 1–10 paper PDFs to extract DOI/arXiv and look up metadata')}
        >
          <FileUp aria-hidden className="size-3" /> {tr('上传论文 PDF', 'Upload Paper PDF')}
          <input
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            data-testid="library-import-pdf-input"
            onChange={(e) => {
              if (e.target.files?.length) void doExtractPdfs(e.target.files)
              e.target.value = ''
            }}
          />
        </label>
        <button
          type="button"
          className="flex items-center gap-1 rounded border border-line px-1.5 py-0.5 transition-colors hover:bg-hover"
          aria-expanded={zotOpen}
          onClick={() => setZotOpen((v) => !v)}
          data-testid="library-zotero-toggle"
        >
          <BookOpen aria-hidden className="size-3" /> {tr('从 Zotero 群组导入', 'Import from Zotero')}
          {zotOpen ? <ChevronDown aria-hidden className="size-3" /> : <ChevronRight aria-hidden className="size-3" />}
        </button>
      </div>

      <ZoteroImportSection
        pid={pid}
        open={zotOpen}
        targetBib={targetBib}
        zotSource={zotSource}
        onSetZotSource={setZotSource}
        onPreviewEntries={(r, src) => {
          setPreview(r)
          setPreviewSeq((n) => n + 1)
          setRenames({})
          setZotSource(src)
          setTargets(new Set(r.entries.map((_, i) => i)))
        }}
        onDone={onDone}
        onError={onError}
      />

      {pdfFiles && pdfFiles.length > 0 && (
        <ul className="mt-2 space-y-1 rounded border border-line bg-panel p-1.5 text-2xs" data-testid="library-pdf-extract-summary">
          {pdfFiles.map((f, idx) => (
            <li key={`${f.filename}-${idx}`} className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-fg">{f.filename}</span>
              {f.status === 'matched' && (
                <span className="rounded bg-ok-bg px-1 text-ok-fg">{tr(`已匹配（${f.source ?? 'metadata'}）`, `Matched (${f.source ?? 'metadata'})`)}</span>
              )}
              {f.status === 'partial' && (
                <span className="rounded bg-warn-bg px-1 text-warn-fg">{f.warning ?? tr('仅部分字段', 'Partial fields')}</span>
              )}
              {f.status === 'failed' && (
                <span className="rounded bg-danger-bg px-1 text-danger-fg">{f.error ?? tr('提取失败', 'Extraction failed')}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <div className="mt-2" data-testid="library-import-preview">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span>
              {tr(
                `解析出 ${preview.entries.length} 条${preview.errors.length ? `，${preview.errors.length} 条损坏已跳过` : ''}。`,
                `Parsed ${preview.entries.length} entr${preview.entries.length === 1 ? 'y' : 'ies'}${preview.errors.length ? `, skipped ${preview.errors.length} malformed` : ''}.`,
              )}
            </span>
            {lib?.mode === 'bib' && (
              <>
                <select
                  className="rounded border border-line bg-app px-1 py-0.5"
                  value={targetBib}
                  onChange={(e) => setTargetBib(e.target.value)}
                  data-testid="library-import-target"
                >
                  {bibFiles.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <span className="flex items-center gap-1 text-fg-muted">
                  <FilePlus2 aria-hidden className="size-3" />
                  <input
                    className="w-28 rounded border border-line bg-app px-1 py-0.5"
                    placeholder={tr('新建 refs.bib', 'New refs.bib')}
                    value={newBibName}
                    onChange={(e) => setNewBibName(e.target.value)}
                  />
                  <Button variant="ghost" size="xs" disabled={!newBibName.trim() || !canEdit} onClick={() => void createBib()}>
                    {tr('新建', 'Create')}
                  </Button>
                </span>
              </>
            )}
            <Button
              size="sm"
              className="ml-auto h-6 px-2"
              disabled={busy || !canEdit || targets.size === 0 || (lib?.mode === 'bib' && !targetBib)}
              onClick={() => void doCommit()}
              data-testid="library-import-commit"
            >
              {tr(`确认导入 ${targets.size} 条`, `Confirm Import (${targets.size})`)}
            </Button>
          </div>
          <ul className="space-y-1">
            {preview.entries.map((e, i) => (
              <li key={`${previewSeq}-${e.citation_key}-${i}`} className="rounded border border-line bg-panel p-1.5">
                <label className="flex items-start gap-1.5">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={targets.has(i)}
                    onChange={() =>
                      setTargets((prev) => {
                        const next = new Set(prev)
                        if (next.has(i)) next.delete(i)
                        else next.add(i)
                        return next
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{e.title || tr(`（无标题）${e.citation_key}`, `(Untitled) ${e.citation_key}`)}</span>
                    <span className="flex flex-wrap items-center gap-1 text-fg-muted">
                      <input
                        className="w-40 rounded border border-line bg-app px-1"
                        value={renames[i] ?? e.citation_key}
                        onChange={(ev) => setRenames((p) => ({ ...p, [i]: ev.target.value.trim() }))}
                        title={tr('导入时的 citation key（可改）', 'Citation key on import (editable)')}
                        data-testid={`library-import-key-${i}`}
                      />
                      {e.year && <span>· {e.year}</span>}
                      {e.staged_pdf_token && (
                        <span className="rounded bg-info-bg px-1 text-2xs text-info-fg">
                          {tr('将自动归档 PDF', 'PDF will auto-attach')}
                        </span>
                      )}
                      {e.key_conflict && <span className="text-warning">{tr('key 与现有条目冲突', 'Key conflicts with existing entry')}</span>}
                      {e.duplicates.map((d) => (
                        <span key={d.kind} className="rounded bg-warning/10 px-1 text-warning">
                          {d.kind === 'doi' ? tr('DOI 与现有条目重复', 'Duplicate DOI') : d.kind === 'arxiv' ? tr('arXiv 与现有条目重复', 'Duplicate arXiv ID') : tr('疑似重复', 'Possible duplicate')}
                          {tr('：', ': ')}
                          {d.citation_key}
                        </span>
                      ))}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {preview.errors.map((err, i) => (
            <div key={i} className="mt-1 rounded border border-danger/30 bg-danger/5 p-1.5 text-danger" role="alert">
              <span className="inline-flex items-center gap-1">
                <CircleAlert aria-hidden className="size-3" /> {tr(`第 ${err.line} 行：${err.error}`, `Line ${err.line}: ${err.error}`)}
              </span>
              <pre className="mt-1 max-h-16 overflow-auto whitespace-pre-wrap text-2xs opacity-80">{err.raw}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
