import { useEffect, useMemo, useState, type ClipboardEvent } from 'react'
import katex from 'katex'
import { AlertTriangle, Check, ImagePlus, Loader2, ScanText, Sigma, Table2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { latexApi, type VisionLatexReply } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { detectMissingLatexPackages } from '@/lib/latexTable'
import { cn } from '@/lib/utils'

export type PasteImageMode = 'figure' | 'formula' | 'table'

const VISION_MAX_BYTES = 10 * 1024 * 1024
const VISION_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const VISION_ALLOWED_EXT_RE = /\.(png|jpe?g|webp)$/i

function deriveStem(file: File | null): string {
  if (!file) return `fig-${Math.floor(Date.now() / 1000)}`
  const base = file.name.replace(/\.[^.]+$/, '')
  const safe = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return safe || `fig-${Math.floor(Date.now() / 1000)}`
}

function fileExt(file: File | null): string {
  if (!file) return 'png'
  const m = file.name.toLowerCase().match(/\.(png|jpe?g|webp|svg|pdf)$/)
  if (m) return m[1] === 'jpeg' ? 'jpg' : m[1]
  if (file.type === 'image/jpeg') return 'jpg'
  if (file.type === 'image/webp') return 'webp'
  if (file.type === 'image/svg+xml') return 'svg'
  if (file.type === 'application/pdf') return 'pdf'
  return 'png'
}

/** 将常见 LaTeX 行间公式环境规范化为 KaTeX 可直接渲染的形式。 */
export function prepareTexForKatex(raw: string): string {
  let s = raw.trim()
  s = s.replace(/\\label\{[^}]*\}/g, '')
  s = s.replace(/\\begin\{equation\*?\}([\s\S]*?)\\end\{equation\*?\}/g, '$1')
  s = s.replace(/\\begin\{displaymath\}([\s\S]*?)\\end\{displaymath\}/g, '$1')
  s = s.replace(/\\begin\{align\*?\}([\s\S]*?)\\end\{align\*?\}/g, '\\begin{aligned}$1\\end{aligned}')
  s = s.replace(/\\begin\{gather\*?\}([\s\S]*?)\\end\{gather\*?\}/g, '\\begin{gathered}$1\\end{gathered}')
  s = s.replace(/\\begin\{multline\*?\}([\s\S]*?)\\end\{multline\*?\}/g, '\\begin{gathered}$1\\end{gathered}')
  s = s.replace(/^\\\[([\s\S]*)\\\]$/g, '$1')
  s = s.replace(/^\$\$([\s\S]*)\$\$$/g, '$1')
  return s.trim()
}

function validateVisionFile(file: File, tr: (zh: string, en: string) => string): string | null {
  if (file.size > VISION_MAX_BYTES) {
    return tr('图片超过 10 MB 上限，请压缩后再试。', 'Image exceeds the 10 MB limit. Please compress and retry.')
  }
  const typeOk = !file.type || VISION_ALLOWED_TYPES.has(file.type.toLowerCase())
  const extOk = !file.name || !/\.[A-Za-z0-9]+$/.test(file.name) || VISION_ALLOWED_EXT_RE.test(file.name)
  if (!typeOk || !extOk) {
    return tr(
      '多模态识别仅支持 PNG / JPEG / WebP 图片。',
      'Vision recognition only supports PNG, JPEG, or WebP images.',
    )
  }
  return null
}

function summarizeLatexTable(tex: string): { rows: number; cols: number; usesBooktabs: boolean; usesMultirow: boolean; usesThreeparttable: boolean } {
  const colMatch = tex.match(/\\begin\{tabular\}(?:\[[^\]]*\])?\{([^}]*)\}/)
  let cols = 0
  if (colMatch?.[1]) {
    cols = (colMatch[1].replace(/@\{[^}]*\}/g, '').replace(/p\{[^}]*\}/g, 'l').match(/[lcrLmMbBpP]/g) ?? []).length
  }
  const bodyMatch = tex.match(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/)
  const body = bodyMatch?.[0] ?? tex
  const rows = (body.match(/\\\\/g) ?? []).length
  return {
    rows,
    cols,
    usesBooktabs: /\\(?:toprule|midrule|bottomrule)\b/.test(tex),
    usesMultirow: /\\multirow\b/.test(tex),
    usesThreeparttable: /\\begin\{threeparttable\}/.test(tex),
  }
}

export function PasteImageDialog({
  pid,
  open,
  initialFile,
  initialMode = 'figure',
  existingPaths,
  preambleSources = [],
  onOpenChange,
  onUploaded,
  onInsert,
}: {
  pid: string
  open: boolean
  initialFile: File | null
  initialMode?: PasteImageMode
  existingPaths: Set<string>
  preambleSources?: string[]
  onOpenChange: (open: boolean) => void
  onUploaded: () => void
  onInsert: (snippet: string) => void
}) {
  const { tr } = useI18n()
  const [mode, setMode] = useState<PasteImageMode>(initialMode)
  const [file, setFile] = useState<File | null>(initialFile)
  const [stem, setStem] = useState('')
  const [caption, setCaption] = useState('')
  const [label, setLabel] = useState('')
  const [width, setWidth] = useState('0.8\\linewidth')
  const [overwrite, setOverwrite] = useState(false)
  const [hint, setHint] = useState('')
  const [visionResult, setVisionResult] = useState<VisionLatexReply | null>(null)
  const [editedLatex, setEditedLatex] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')

  useEffect(() => {
    if (!open) return
    setMode(initialMode)
    setFile(initialFile)
    const nextStem = deriveStem(initialFile)
    setStem(nextStem)
    setCaption('')
    setLabel(`fig:${nextStem}`)
    setOverwrite(false)
    setHint('')
    setVisionResult(null)
    setEditedLatex('')
    setErr('')
  }, [open, initialFile, initialMode])

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) {
      setPreviewUrl('')
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const ext = fileExt(file)
  const cleanStem = (stem.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'figure').slice(0, 80)
  const relPath = `figures/${cleanStem}.${ext}`
  const exists = existingPaths.has(relPath)
  const isVisionMode = mode === 'formula' || mode === 'table'

  const missingPackages = useMemo(() => {
    if (!isVisionMode || !visionResult) return []
    const inferred = new Set(visionResult.packages ?? [])
    if (/\\(?:toprule|midrule|bottomrule|cmidrule)\b/.test(editedLatex)) inferred.add('booktabs')
    if (/\\multirow\b/.test(editedLatex)) inferred.add('multirow')
    if (/\\begin\{threeparttable\}/.test(editedLatex)) inferred.add('threeparttable')
    if (/\\begin\{(?:align|equation|gather|multline|cases|bmatrix|pmatrix)\*?\}/.test(editedLatex)) inferred.add('amsmath')
    return detectMissingLatexPackages(preambleSources, Array.from(inferred))
  }, [isVisionMode, visionResult, editedLatex, preambleSources])

  const katexHtml = useMemo(() => {
    if (mode !== 'formula' || !editedLatex.trim()) return ''
    try {
      return katex.renderToString(prepareTexForKatex(editedLatex), {
        throwOnError: false,
        displayMode: true,
      })
    } catch {
      return ''
    }
  }, [mode, editedLatex])

  const tableSummary = useMemo(() => (mode === 'table' && editedLatex.trim() ? summarizeLatexTable(editedLatex) : null), [mode, editedLatex])

  const pickFile = (picked: File | null) => {
    if (!picked) return
    setFile(picked)
    const nextStem = deriveStem(picked)
    setStem(nextStem)
    setLabel(`fig:${nextStem}`)
    setVisionResult(null)
    setEditedLatex('')
    setErr('')
  }

  const handleDialogPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.clipboardData?.files ?? [])
    const img = items.find((f) => f.type.startsWith('image/'))
    if (img) {
      e.preventDefault()
      pickFile(img)
    }
  }

  const handleModeChange = (next: PasteImageMode) => {
    if (busy || next === mode) return
    setMode(next)
    setErr('')
    if (next !== 'figure' && visionResult && visionResult.kind !== next) {
      setVisionResult(null)
      setEditedLatex('')
    }
  }

  const handleUploadFigure = async () => {
    if (!file || busy) return
    if (exists && !overwrite) {
      setErr(tr('同名图片已存在，请修改文件名或勾选「覆盖已有同名文件」', 'File already exists; rename it or check "Overwrite existing file"'))
      return
    }
    setBusy(true)
    setErr('')
    try {
      const r = await latexApi.uploadFile(pid, relPath, file, overwrite)
      onUploaded()
      const cap = caption.trim() || cleanStem
      const lbl = label.trim() || `fig:${cleanStem}`
      const snippet = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=${width}]{${r.path}}\n  \\caption{${cap}}\n  \\label{${lbl}}\n\\end{figure}\n`
      onInsert(snippet)
      onOpenChange(false)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleRecognize = async () => {
    if (!file || busy || !isVisionMode) return
    const validationErr = validateVisionFile(file, tr)
    if (validationErr) {
      setErr(validationErr)
      return
    }
    setBusy(true)
    setErr('')
    try {
      const res = await latexApi.visionToLatex(pid, file, mode, hint)
      setVisionResult(res)
      setEditedLatex(res.latex)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleInsertVisionLatex = () => {
    const tex = editedLatex.trim()
    if (!tex) return
    onInsert(`\n${tex}\n`)
    onOpenChange(false)
  }

  const tabs: { id: PasteImageMode; labelZh: string; labelEn: string; icon: typeof ImagePlus }[] = [
    { id: 'figure', labelZh: '保存为插图', labelEn: 'Save as Figure', icon: ImagePlus },
    { id: 'formula', labelZh: '识别为公式', labelEn: 'Formula OCR', icon: Sigma },
    { id: 'table', labelZh: '识别为三线表', labelEn: 'Table OCR', icon: Table2 },
  ]

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent
        size={isVisionMode ? 'lg' : 'sm'}
        className={cn('max-h-[90dvh] overflow-y-auto text-xs', isVisionMode && 'max-w-3xl')}
        onPaste={handleDialogPaste}
        data-testid="paste-image-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5 text-sm">
            {isVisionMode ? (
              <ScanText aria-hidden className="size-4 text-primary" />
            ) : (
              <ImagePlus aria-hidden className="size-4 text-primary" />
            )}
            {mode === 'figure'
              ? tr('上传插图并插入 figure 环境', 'Upload Image & Insert Figure')
              : mode === 'formula'
                ? tr('截图识别为 LaTeX 公式', 'Screenshot to LaTeX Formula')
                : tr('截图识别为 booktabs 三线表', 'Screenshot to Booktabs Table')}
          </DialogTitle>
          <p className="text-xs text-fg-muted">
            {mode === 'figure'
              ? tr(
                  `图片将上传至工程 ${relPath} 并自动在光标处生成可编译的 LaTeX 插图代码。`,
                  `Uploads to ${relPath} and inserts a compilable LaTeX figure environment at the cursor.`,
                )
              : tr(
                  '识别结果需经核对编辑并点击「插入光标处」才会写入源码（支持 Ctrl+V 直接粘贴截图，上限 10 MB）。',
                  'Review and edit the recognized LaTeX before inserting at the cursor (Ctrl+V paste supported, max 10 MB).',
                )}
          </p>
        </DialogHeader>

        <div
          role="tablist"
          aria-label={tr('图片处理方式', 'Image action mode')}
          className="grid grid-cols-3 gap-1 rounded-md border border-border bg-sunken p-1"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon
            const active = mode === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busy}
                onClick={() => handleModeChange(tab.id)}
                data-testid={`paste-mode-${tab.id}`}
                className={cn(
                  'flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                  active
                    ? 'bg-panel text-primary shadow-sm'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{tr(tab.labelZh, tab.labelEn)}</span>
              </button>
            )
          })}
        </div>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-panel px-2 py-1 hover:bg-hover">
              <Upload aria-hidden className="size-3.5" />
              {file ? tr('更换图片', 'Replace image') : tr('选择本地图片', 'Choose image')}
              <input
                type="file"
                accept={
                  isVisionMode
                    ? 'image/png,image/jpeg,image/webp'
                    : 'image/png,image/jpeg,image/webp,image/svg+xml,application/pdf'
                }
                className="hidden"
                data-testid="paste-image-file-input"
                onChange={(e) => {
                  pickFile(e.target.files?.[0] ?? null)
                  e.target.value = ''
                }}
              />
            </label>
            <span className="min-w-0 truncate text-fg-muted">
              {file
                ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`
                : tr('未选择文件（亦可在弹窗或编辑器中 Ctrl+V 粘贴截图）', 'No file chosen (you can also press Ctrl+V to paste a screenshot)')}
            </span>
          </div>

          {previewUrl && (
            <div className="flex max-h-40 justify-center overflow-hidden rounded border border-border bg-panel p-1.5">
              <img src={previewUrl} alt={tr('待处理图片预览', 'Image preview')} className="max-h-36 object-contain" />
            </div>
          )}

          {mode === 'figure' ? (
            <>
              <div>
                <label htmlFor="paste-img-stem" className="mb-1 block text-fg-muted">
                  {tr(`保存文件名（figures/<名称>.${ext}）`, `Filename (figures/<name>.${ext})`)}
                </label>
                <Input
                  id="paste-img-stem"
                  size="sm"
                  value={stem}
                  onChange={(e) => setStem(e.target.value)}
                  data-testid="paste-image-stem"
                />
                {exists && (
                  <label className="mt-1 flex cursor-pointer items-center gap-1.5 text-warn-fg">
                    <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                    <span>{tr(`目标路径 ${relPath} 已存在，勾选以覆盖`, `${relPath} already exists — check to overwrite`)}</span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="paste-img-cap" className="mb-1 block text-fg-muted">{tr('图注（\\caption）', 'Caption (\\caption)')}</label>
                  <Input id="paste-img-cap" size="sm" value={caption} placeholder={cleanStem} onChange={(e) => setCaption(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="paste-img-lbl" className="mb-1 block text-fg-muted">{tr('标签（\\label）', 'Label (\\label)')}</label>
                  <Input id="paste-img-lbl" size="sm" value={label} onChange={(e) => setLabel(e.target.value)} />
                </div>
              </div>

              <div>
                <label htmlFor="paste-img-width" className="mb-1 block text-fg-muted">{tr('排版宽度', 'Width')}</label>
                <select
                  id="paste-img-width"
                  value={width}
                  onChange={(e) => setWidth(e.target.value)}
                  className="h-sm w-full rounded border border-border bg-panel px-2 text-xs"
                >
                  <option value="0.8\\linewidth">{tr('0.8\\linewidth（单栏常用）', '0.8\\linewidth (Single-column)')}</option>
                  <option value="\\linewidth">{tr('\\linewidth（满栏宽）', '\\linewidth (Full width)')}</option>
                  <option value="0.6\\linewidth">{tr('0.6\\linewidth（紧凑）', '0.6\\linewidth (Compact)')}</option>
                  <option value="0.45\\textwidth">{tr('0.45\\textwidth（并排子图）', '0.45\\textwidth (Side-by-side)')}</option>
                </select>
              </div>
            </>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <label htmlFor="vision-hint-input" className="mb-1 block text-fg-muted">
                    {tr('可选补充提示（≤ 200 字，如：用 align 环境、保留粗体）', 'Optional hint (≤ 200 chars, e.g., use align, keep bold)')}
                  </label>
                  <Input
                    id="vision-hint-input"
                    size="sm"
                    maxLength={200}
                    value={hint}
                    onChange={(e) => setHint(e.target.value)}
                    placeholder={
                      mode === 'formula'
                        ? tr('例如：使用 cases 分段函数', 'e.g., use cases environment')
                        : tr('例如：包含两级合并表头', 'e.g., keep two-level spanning header')
                    }
                    data-testid="vision-hint-input"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!file || busy}
                  onClick={() => void handleRecognize()}
                  data-testid="vision-recognize-btn"
                >
                  {busy ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <ScanText aria-hidden className="size-3.5" />}
                  {visionResult ? tr('重新识别', 'Re-recognize') : tr('开始识别', 'Recognize')}
                </Button>
              </div>

              {missingPackages.length > 0 && (
                <div
                  className="flex items-start gap-1.5 rounded border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-2xs text-fg"
                  data-testid="vision-missing-packages"
                >
                  <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
                  <span>
                    {tr('检测到当前文档/主文件导言区可能缺少宏包：', 'Detected packages possibly missing from preamble: ')}
                    <code className="font-mono font-medium">
                      {`\\usepackage{${missingPackages.join(',')}}`}
                    </code>
                  </span>
                </div>
              )}

              {(visionResult || editedLatex) && (
                <div className="grid gap-2.5 md:grid-cols-2" data-testid="vision-result-area">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="vision-latex-editor" className="text-fg-muted">
                      {tr('可编辑 LaTeX 源码（确认无误后插入）', 'Editable LaTeX Source (review before inserting)')}
                    </label>
                    <Textarea
                      id="vision-latex-editor"
                      rows={8}
                      value={editedLatex}
                      onChange={(e) => setEditedLatex(e.target.value)}
                      className="min-h-40 font-mono text-xs leading-relaxed"
                      data-testid="vision-latex-editor"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-fg-muted">
                      {mode === 'formula'
                        ? tr('KaTeX 实时预览', 'Live KaTeX Preview')
                        : tr('三线表结构与宏包预览', 'Table Structure & Package Summary')}
                    </span>
                    <div className="flex min-h-40 flex-1 flex-col gap-2 overflow-auto rounded-md border border-border bg-panel p-3">
                      {mode === 'formula' ? (
                        katexHtml ? (
                          <div
                            className="my-auto overflow-x-auto text-fg-strong"
                            data-testid="vision-katex-preview"
                            dangerouslySetInnerHTML={{ __html: katexHtml }}
                          />
                        ) : (
                          <p className="my-auto text-center text-fg-muted">
                            {tr('输入公式代码后将在此实时渲染预览', 'Formula preview will render here')}
                          </p>
                        )
                      ) : (
                        <div className="space-y-2 text-xs" data-testid="vision-table-summary">
                          {tableSummary && (
                            <div className="flex flex-wrap gap-1.5">
                              <span className="rounded bg-sunken px-2 py-0.5 tabular-nums text-fg">
                                {tr(`约 ${tableSummary.rows} 行 × ${tableSummary.cols} 列`, `~${tableSummary.rows} rows × ${tableSummary.cols} cols`)}
                              </span>
                              {tableSummary.usesBooktabs && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-primary-soft px-2 py-0.5 text-primary">
                                  <Check aria-hidden className="size-3" /> booktabs
                                </span>
                              )}
                              {tableSummary.usesMultirow && (
                                <span className="rounded bg-sunken px-2 py-0.5 text-fg">multirow</span>
                              )}
                              {tableSummary.usesThreeparttable && (
                                <span className="rounded bg-sunken px-2 py-0.5 text-fg">threeparttable</span>
                              )}
                            </div>
                          )}
                          {visionResult?.packages && visionResult.packages.length > 0 && (
                            <p className="text-2xs text-fg-muted">
                              {tr('所需宏包：', 'Required packages: ')}
                              <code className="font-mono text-fg">{visionResult.packages.join(', ')}</code>
                            </p>
                          )}
                          <p className="text-2xs text-fg-muted">
                            {tr('提示：表格编译效果请在插入后点击编译查看 PDF 预览。', 'Tip: compile after inserting to inspect the final PDF table rendering.')}
                          </p>
                        </div>
                      )}
                      {visionResult?.notes && (
                        <p className="mt-auto border-t border-line pt-2 text-2xs text-fg-muted">
                          <strong className="font-medium text-fg">{tr('核对提示：', 'Check note: ')}</strong>
                          {visionResult.notes}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {err && <p role="alert" className="text-xs text-danger-fg">{err}</p>}

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
            {tr('取消', 'Cancel')}
          </Button>
          {mode === 'figure' ? (
            <Button
              type="button"
              size="sm"
              disabled={!file || busy || (exists && !overwrite)}
              onClick={() => void handleUploadFigure()}
              data-testid="paste-image-confirm"
            >
              {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
              {tr('上传并插入光标', 'Upload & Insert')}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!editedLatex.trim() || busy}
              onClick={handleInsertVisionLatex}
              data-testid="vision-insert-confirm"
            >
              {tr('插入光标处', 'Insert at cursor')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
