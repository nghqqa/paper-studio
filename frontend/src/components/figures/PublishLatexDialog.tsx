import { useMemo, useState } from 'react'
import { Copy } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { figuresApi, type ProjectFigure } from '@/lib/api/projectFigures'
import { copyText } from '@/lib/download'
import { useI18n } from '@/lib/i18n'

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

/** 清洗图名为 LaTeX 文件名（仅 [A-Za-z0-9_-]）；纯中文等清洗为空时回退 fid。 */
function sanitizeStem(name: string, fid: string): string {
  const stem = (name || '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return stem.slice(0, 80) || fid
}

/** 发布到 LaTeX 弹窗：可编辑目标文件名 + 可选覆盖 + 片段复制（轻量，无 excalidraw）。 */
export function PublishLatexDialog({ pid, figure, onClose, onPublished }: {
  pid: string
  figure: ProjectFigure
  onClose: () => void
  onPublished: (path: string, snippet?: string) => void
}) {
  const { tr } = useI18n()
  const isChart = figure.kind !== 'diagram'
  const canDiagramVector = !isChart && Boolean(figure.has_svg)
  const initial = useMemo(() => sanitizeStem(figure.name, figure.id), [figure])
  const [stem, setStem] = useState(initial)
  const [overwrite, setOverwrite] = useState(false)
  const [format, setFormat] = useState<'pdf' | 'png' | 'svg'>(isChart ? 'pdf' : canDiagramVector ? 'svg' : 'png')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [snippet, setSnippet] = useState('')
  // 发布成功后展示服务端返回的真实落盘路径（stem 经服务端清洗，可能与输入不同）。
  const [publishedPath, setPublishedPath] = useState('')

  async function publish() {
    if (busy) return
    setBusy(true); setErr('')
    try {
      const payload = isChart || canDiagramVector
        ? { stem: stem.trim(), overwrite, format }
        : { stem: stem.trim(), overwrite }
      const reply = await figuresApi.publishLatex(pid, figure.id, payload)
      setSnippet(reply.snippet)
      setPublishedPath(reply.path)
      onPublished(reply.path, reply.snippet)
    } catch (error) {
      setErr(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function copySnippet() {
    const ok = await copyText(snippet)
    if (ok) setErr('')
    else setErr(tr('无法复制，请允许浏览器访问剪贴板后重试', 'Unable to copy; please allow clipboard access and retry'))
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="diagram-publish-dialog" data-testid="publish-latex-dialog">
        <DialogHeader>
          <DialogTitle>{tr('发布到 LaTeX', 'Publish to LaTeX')}</DialogTitle>
          <p>
            {tr(
              `把「${figure.name}」的${isChart ? '矢量 PDF 或高清 PNG' : ' PNG '}写入 LaTeX 工程 figures/ 目录，并生成可粘贴的 figure 片段。`,
              `Export "${figure.name}" as ${isChart ? 'vector PDF or high-res PNG' : 'PNG'} into figures/ in your LaTeX project with a ready-to-paste figure snippet.`,
            )}
          </p>
        </DialogHeader>
        {err && <p className="paper-figures-error" role="alert">{err}</p>}
        {snippet ? (
          <div>
            <p role="status">{tr(`已发布 ${publishedPath}，粘贴以下片段：`, `Published to ${publishedPath}. Paste this snippet:`)}</p>
            <pre data-testid="publish-latex-snippet">{snippet}</pre>
            <button type="button" className="paper-secondary" onClick={() => void copySnippet()}><Copy aria-hidden /> {tr('复制片段', 'Copy Snippet')}</button>
            <button type="button" className="paper-secondary" onClick={onClose}>{tr('关闭', 'Close')}</button>
          </div>
        ) : (
          <>
            {(isChart || canDiagramVector) && (
              <>
                <label htmlFor="publish-latex-format">{tr('导出格式', 'Export Format')}</label>
                <select
                  id="publish-latex-format"
                  data-testid="publish-latex-format"
                  value={format}
                  onChange={(e) => setFormat(e.target.value as 'pdf' | 'png' | 'svg')}
                >
                  {isChart ? (
                    <>
                      <option value="pdf">{tr('矢量 PDF（推荐，投稿清晰）', 'Vector PDF (recommended for publication)')}</option>
                      <option value="svg">{tr('矢量 SVG', 'Vector SVG')}</option>
                      <option value="png">{tr('高清 PNG', 'High-Res PNG')}</option>
                    </>
                  ) : (
                    <>
                      <option value="svg">{tr('矢量 SVG（推荐，架构图无损缩放）', 'Vector SVG (recommended, lossless diagram)')}</option>
                      <option value="pdf">{tr('矢量 PDF（需服务端转换支持）', 'Vector PDF (requires server converter)')}</option>
                      <option value="png">{tr('高清 PNG', 'High-Res PNG')}</option>
                    </>
                  )}
                </select>
              </>
            )}
            <label htmlFor="publish-latex-stem">{tr(`目标文件名（figures/<名称>.${isChart || canDiagramVector ? format : 'png'}）`, `Target filename (figures/<name>.${isChart || canDiagramVector ? format : 'png'})`)}</label>
            <input id="publish-latex-stem" data-testid="publish-latex-stem" value={stem}
              onChange={(e) => setStem(e.target.value)} />
            <label>
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              {tr('覆盖同名文件', 'Overwrite existing file')}
            </label>
            <DialogFooter>
              <button type="button" className="paper-secondary" onClick={onClose} disabled={busy}>{tr('取消', 'Cancel')}</button>
              <button type="button" className="paper-primary" data-testid="publish-latex-confirm"
                onClick={() => void publish()} disabled={busy}>{tr('发布', 'Publish')}</button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
