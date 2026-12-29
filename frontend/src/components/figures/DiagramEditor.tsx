import { useEffect, useRef, useState } from 'react'
import '@excalidraw/excalidraw/index.css'
import { Excalidraw } from '@excalidraw/excalidraw'
import { Loader2, Download, Wand2 } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { figuresApi, type ProjectFigure } from '@/lib/api/projectFigures'
import { tr as trLive, useI18n } from '@/lib/i18n'
import { applyScene, blobToDataUrl, exportPng, exportSvg, mermaidToScene, restoreScene, serializeScene,
         type DiagramApi, type SceneData } from './diagramBridge'

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

/** 方法图编辑器弹窗：@excalidraw/* 唯一挂载点（本组件只经 ScientificFigures 的 React.lazy 按需加载）。
 *  编辑真源 = .excalidraw 场景 JSON（重开完整恢复节点位置与内嵌资源）；保存时同步导出高清 PNG。 */
export function DiagramEditor({ pid, figure, onClose, onSaved }: {
  pid: string
  figure: ProjectFigure | null
  onClose: () => void
  onSaved: (figure: ProjectFigure) => void
}) {
  const { tr } = useI18n()
  const apiRef = useRef<DiagramApi | null>(null)
  // 冷载竞态：场景请求先于 excalidrawAPI 回调就绪时暂存，API 挂上后再应用（BoardPage 同款兜底）
  const pendingRef = useRef<SceneData | null>(null)
  const [name, setName] = useState(figure?.name ?? '')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!!figure)
  const [err, setErr] = useState('')
  const [mermaidOpen, setMermaidOpen] = useState(false)
  const [mermaidCode, setMermaidCode] = useState('')

  useEffect(() => {
    if (!figure) return
    let alive = true
    figuresApi.getScene(pid, figure.id).then(async (reply) => {
      const data = await restoreScene(reply.scene)
      if (!alive) return
      const api = apiRef.current
      if (api) applyScene(api, data)
      else pendingRef.current = data
    }).catch((error: unknown) => {
      if (alive) setErr(trLive(`场景加载失败：${errorText(error)}`, `Failed to load scene: ${errorText(error)}`))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [pid, figure])

  function onApi(api: DiagramApi) {
    apiRef.current = api
    if (pendingRef.current) {
      applyScene(api, pendingRef.current)
      pendingRef.current = null
    }
  }

  async function save() {
    const api = apiRef.current
    if (!api || busy) return
    setBusy(true); setErr('')
    try {
      const scene = serializeScene(api)
      const { blob } = await exportPng(api)
      const png_data_url = await blobToDataUrl(blob)
      let svgText: string | undefined
      try {
        const svgBlob = await exportSvg(api)
        const text = await svgBlob.text()
        if (text && text.includes('<svg')) svgText = text
      } catch {
        // 环境不支持矢量导出时静默降级，不阻塞 PNG 主链路保存
      }
      const reply = figure
        ? await figuresApi.updateDiagram(pid, figure.id, {
            name: name || figure.name, scene, png_data_url,
            ...(svgText ? { svg: svgText } : {}),
            expected_version: figure.version ?? 1,
          })
        : await figuresApi.createDiagram(pid, {
            name: name || tr('未命名方法图', 'Untitled Diagram'),
            scene,
            png_data_url,
            ...(svgText ? { svg: svgText } : {}),
          })
      onSaved(reply.figure)
    } catch (error) {
      setErr(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function downloadSvg() {
    const api = apiRef.current
    if (!api || busy) return
    setBusy(true); setErr('')
    try {
      const blob = await exportSvg(api)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const base = (name || figure?.name || 'diagram').trim().replace(/[\\/:*?"<>|]+/g, '_')
      a.download = `${base}.svg`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (error) {
      setErr(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function applyMermaid() {
    const api = apiRef.current
    const code = mermaidCode.trim()
    if (!api || !code || busy) return
    // 已有内容的画布被 Mermaid 覆盖必须显式确认：保存过的 .excalidraw 布局不可静默丢失。
    if (api.getSceneElements().length > 0
      && !confirm(tr('应用 Mermaid 将覆盖当前画布布局与内容，确认继续？', 'Applying Mermaid will overwrite the current canvas layout and contents. Continue?'))) return
    setBusy(true); setErr('')
    try {
      applyScene(api, await mermaidToScene(code))
      setMermaidOpen(false); setMermaidCode('')
    } catch (error) {
      setErr(tr(`Mermaid 解析失败：${errorText(error)}`, `Mermaid parse failed: ${errorText(error)}`))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="diagram-editor-dialog" size="lg" data-testid="diagram-editor">
        <DialogHeader>
          <DialogTitle>{figure ? tr(`编辑方法图 · v${figure.version ?? 1}`, `Edit Diagram · v${figure.version ?? 1}`) : tr('新建方法图', 'New Diagram')}</DialogTitle>
          <div className="diagram-editor-toolbar">
            <label htmlFor="diagram-editor-name" className="sr-only">{tr('方法图名称', 'Diagram name')}</label>
            <input id="diagram-editor-name" data-testid="diagram-editor-name" value={name}
              onChange={(e) => setName(e.target.value)} placeholder={tr('例如：模型总体架构', 'e.g. Overall Architecture')} maxLength={120} />
            <button type="button" className="paper-secondary" data-testid="diagram-editor-export-svg"
              onClick={() => void downloadSvg()} disabled={busy || loading}>
              <Download aria-hidden /> {tr('导出 SVG', 'Export SVG')}
            </button>
            <button type="button" className="paper-secondary" data-testid="diagram-editor-mermaid"
              onClick={() => setMermaidOpen((v) => !v)} disabled={busy}>
              <Wand2 aria-hidden /> {mermaidOpen ? tr('收起 Mermaid', 'Hide Mermaid') : tr('Mermaid 导入', 'Import Mermaid')}
            </button>
          </div>
          {mermaidOpen && (
            <div className="diagram-editor-mermaid">
              <textarea data-testid="diagram-editor-mermaid-code" rows={4} value={mermaidCode}
                onChange={(e) => setMermaidCode(e.target.value)}
                placeholder={tr('graph TD\n  A[数据] --> B[模型] --> C[输出]', 'graph TD\n  A[Data] --> B[Model] --> C[Output]')} />
              <button type="button" className="paper-secondary" data-testid="diagram-editor-mermaid-apply"
                onClick={() => void applyMermaid()} disabled={busy || !mermaidCode.trim()}>
                {tr('应用到画布', 'Apply to Canvas')}
              </button>
            </div>
          )}
        </DialogHeader>
        {err && <p className="paper-figures-error" role="alert">{err}</p>}
        <div className="diagram-editor-canvas" data-testid="diagram-editor-canvas">
          {loading && <p role="status"><Loader2 className="paper-figures-loading" aria-hidden />{tr('正在加载场景…', 'Loading scene…')}</p>}
          <Excalidraw excalidrawAPI={onApi} theme="light" />
        </div>
        <DialogFooter>
          <button type="button" className="paper-secondary" onClick={onClose} disabled={busy}>{tr('取消', 'Cancel')}</button>
          <button type="button" className="paper-primary" data-testid="diagram-editor-save"
            onClick={() => void save()} disabled={busy || loading}>
            {busy && <Loader2 className="paper-figures-loading-inline" aria-hidden />}
            {figure ? tr('保存更新', 'Save Changes') : tr('保存到图表库', 'Save to Figures')}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default DiagramEditor
