import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Loader2, Plus, Trash2, Download, Copy, FileText, ImageUp, PencilLine, SendToBack } from 'lucide-react'
import { figuresApi, type FigureLayoutPreset, type FigurePalette, type ProjectFigure } from '@/lib/api/projectFigures'
import { req } from '@/lib/api/net'
import { copyText } from '@/lib/download'
import { extractNumericValue, parseDelimitedTable } from '@/lib/latexTable'
import { tr as trLocale, useI18n, type Locale } from '@/lib/i18n'
import type { ProjectSummary } from '@/lib/types'
import { useStudio } from '@/store'
import { PublishLatexDialog } from './PublishLatexDialog'

/** 方法图编辑器整包 lazy——@excalidraw/* 重资产只随本 chunk 在打开编辑器时下载（不进工作台首包）。 */
const DiagramEditor = lazy(() => import('./DiagramEditor').then((m) => ({ default: m.DiagramEditor })))

const getInitialData = (locale: Locale) =>
  trLocale(
    '{"categories":["基线","本文"],"series":[{"name":"精度","values":[0.82,0.91],"errors":[0.02,0.01]}]}',
    '{"categories":["Baseline","Ours"],"series":[{"name":"Accuracy","values":[0.82,0.91],"errors":[0.02,0.01]}]}',
    locale,
  )

function getSampleData(type: string, locale: Locale): string {
  const map: Record<string, string> = {
    line: '{"categories":["10k","20k","40k","80k"],"series":[{"name":"Baseline","values":[72.1,76.4,79.2,81.0],"errors":[0.6,0.5,0.4,0.4]},{"name":"Ours","values":[74.5,80.1,84.6,87.2],"errors":[0.5,0.4,0.3,0.3]}]}',
    bar: '{"categories":["C10","C100","TinyImg"],"series":[{"name":"Baseline","values":[88.0,71.2,62.4],"errors":[0.5,0.9,0.7]},{"name":"Ours","values":[92.5,76.1,67.8],"errors":[0.4,0.6,0.5]}]}',
    scatter: '{"categories":["0.1M","0.5M","1M","2M"],"series":[{"name":"Base","values":[64.2,71.0,75.4,78.1]},{"name":"Ours","values":[69.8,76.5,81.2,84.0]}]}',
    pie: trLocale(
      '{"categories":["计算耗时","通信开销","访存等待"],"series":[{"name":"耗时占比","values":[54,28,18]}]}',
      '{"categories":["Compute","Communication","Memory"],"series":[{"name":"Time Share","values":[54,28,18]}]}',
      locale,
    ),
    heatmap: trLocale(
      '{"categories":["lr=1e-3","lr=1e-4","lr=1e-5"],"series":[{"name":"4层","values":[0.81,0.88,0.84]},{"name":"8层","values":[0.83,0.91,0.87]},{"name":"12层","values":[0.80,0.89,0.86]}]}',
      '{"categories":["lr=1e-3","lr=1e-4","lr=1e-5"],"series":[{"name":"4 Layers","values":[0.81,0.88,0.84]},{"name":"8 Layers","values":[0.83,0.91,0.87]},{"name":"12 Layers","values":[0.80,0.89,0.86]}]}',
      locale,
    ),
    boxplot: '{"categories":["Seed1","Seed2","Seed3","Seed4","Seed5"],"series":[{"name":"Baseline","values":[81.0,82.5,80.2,83.1,81.9]},{"name":"Ablation","values":[83.4,84.1,82.9,84.8,83.7]},{"name":"Ours","values":[86.0,87.2,85.9,88.1,86.5]}]}',
    radar: trLocale(
      '{"categories":["准确率","召回率","延迟优度","显存效率","鲁棒性"],"series":[{"name":"Baseline","values":[78,74,69,72,70]},{"name":"Ours","values":[91,89,84,88,90]}]}',
      '{"categories":["Accuracy","Recall","Latency","Memory","Robustness"],"series":[{"name":"Baseline","values":[78,74,69,72,70]},{"name":"Ours","values":[91,89,84,88,90]}]}',
      locale,
    ),
    violin: '{"categories":["Fold1","Fold2","Fold3","Fold4","Fold5"],"series":[{"name":"Baseline","values":[79.2,80.5,78.1,81.3,79.9]},{"name":"Ours","values":[86.8,88.1,85.9,87.4,89.0]}]}',
    forest: '{"categories":["Subgroup A","Subgroup B","Subgroup C","Overall"],"series":[{"name":"Effect Size","values":[1.42,1.18,1.65,1.38],"errors":[0.21,0.18,0.29,0.12]}]}',
    grouped_bar: '{"categories":["MMLU","GSM8K","HumanEval"],"series":[{"name":"Base-7B","values":[64.2,58.1,49.5],"errors":[0.8,1.1,1.3]},{"name":"Ours-7B","values":[72.8,74.6,68.2],"errors":[0.6,0.7,0.9]}]}',
  }
  return map[type] ?? getInitialData(locale)
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

/** 项目图表库；项目切换时重建局部状态，权限跟随选定项目。 */
export function ScientificFigures({
  pid: initialPid,
  embedded = false,
  onPublishedLatex,
}: {
  pid?: string
  embedded?: boolean
  onPublishedLatex?: (path: string, snippet?: string) => void
}) {
  const allProjects = useStudio((s) => s.projects)
  const activeProject = useStudio((s) => s.project)
  const authStatus = useStudio((s) => s.authStatus)
  const superuser = useStudio((s) => s.user?.is_superuser ?? false)
  const projects = allProjects.filter((p) => (p.list_state ?? 'active') === 'active')
  const [pid, setPid] = useState(initialPid ?? '')
  useEffect(() => setPid(initialPid ?? ''), [initialPid])
  const project =
    projects.find((p) => p.id === pid) ??
    (activeProject?.id === pid ? (activeProject as (typeof projects)[number]) : undefined)
  const resolvedRole = project?.my_role ?? (project as { role?: string | null } | undefined)?.role ?? ''
  const canEdit = !!project && (authStatus === 'off' || (authStatus === 'authed'
    && (superuser || ['owner', 'agent', 'editor'].includes(resolvedRole))))

  return (
    <ProjectFigures
      key={project?.id ?? pid}
      pid={pid}
      project={project}
      projects={projects}
      canEdit={canEdit}
      embedded={embedded}
      onPublishedLatex={onPublishedLatex}
      onSelect={setPid}
    />
  )
}

function ProjectFigures({ pid, project, projects, canEdit, embedded, onPublishedLatex, onSelect }: {
  pid: string
  project?: ProjectSummary
  projects: ProjectSummary[]
  canEdit: boolean
  embedded: boolean
  onPublishedLatex?: (path: string, snippet?: string) => void
  onSelect: (pid: string) => void
}) {
  const { tr, locale } = useI18n()
  const [figures, setFigures] = useState<ProjectFigure[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState('line')
  const [palette, setPalette] = useState<FigurePalette>('academic')
  const [layoutPreset, setLayoutPreset] = useState<FigureLayoutPreset>('default')
  const [title, setTitle] = useState('')
  const [xLabel, setXLabel] = useState('')
  const [yLabel, setYLabel] = useState('')
  const [dataJson, setDataJson] = useState(() => getInitialData(locale))
  const [showValues, setShowValues] = useState(false)
  const [csvImportOpen, setCsvImportOpen] = useState(false)
  const [csvText, setCsvText] = useState('')
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  // 方法图编辑器：undefined=关闭，null=新建，ProjectFigure=编辑既有图。
  const [editorFig, setEditorFig] = useState<ProjectFigure | null | undefined>(undefined)
  const [publishFig, setPublishFig] = useState<ProjectFigure | null>(null)
  const [publishedMap, setPublishedMap] = useState<Record<string, { path: string; stem: string; snippet: string }>>({})
  const [visionBusy, setVisionBusy] = useState(false)
  const visionInputRef = useRef<HTMLInputElement>(null)
  const alive = useRef(false)
  const formKey = JSON.stringify([name, type, palette, layoutPreset, showValues, title, xLabel, yLabel, dataJson])
  const previewUrl = preview?.key === formKey ? preview.url : ''
  const available = !!project

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (!available) return
    let current = true
    setFigures([])
    setLoading(true)
    setLoadError('')
    figuresApi.list(pid).then((r) => {
      if (current) setFigures(r.figures)
    }).catch((error: unknown) => {
      if (current) setLoadError(errorText(error))
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [pid, available, loadAttempt])

  function chartData() {
    const parsed = JSON.parse(dataJson)
    return {
      type,
      palette,
      layout_preset: layoutPreset,
      show_values: showValues,
      title,
      x_label: xLabel,
      y_label: yLabel,
      categories: parsed.categories,
      series: parsed.series,
    }
  }

  function applyCsvToJson() {
    const { headers, rows } = parseDelimitedTable(csvText)
    if (headers.length < 2 || rows.length === 0) {
      setErr(tr('请至少粘贴表头与一行两列数据（首列为横轴类别，其余列为数值系列）', 'Paste at least a header row and one data row with two columns (first column = categories, rest = series)'))
      return
    }
    const categories = rows.map((r, i) => r[0] || tr(`项${i + 1}`, `Item ${i + 1}`))
    const series = headers.slice(1).map((sname, sIdx) => ({
      name: sname || tr(`系列${sIdx + 1}`, `Series ${sIdx + 1}`),
      values: rows.map((r) => extractNumericValue(r[sIdx + 1] ?? '') ?? 0),
    }))
    setErr('')
    if (!xLabel && headers[0]) setXLabel(headers[0])
    setDataJson(JSON.stringify({ categories, series }))
    setCsvImportOpen(false)
    setNotice(tr('已将 CSV/TSV 转换为图表数据，点击「预览」查看效果', 'Converted CSV/TSV to chart JSON; click Preview to render'))
  }

  async function handleVisionUpload(file: File) {
    if (!canEdit || visionBusy || busy) return
    setVisionBusy(true); setErr(''); setNotice(''); setPreview(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const payload = await req<{
        chart?: {
          type?: string
          title?: string
          x_label?: string
          y_label?: string
          categories?: string[]
          series?: { name: string; values: number[]; errors?: number[] }[]
        }
      }>('/api/charts/from-image', { method: 'POST', body: fd })
      if (!payload.chart) {
        throw new Error(tr('图片识别未返回有效图表数据', 'Vision OCR did not return valid chart data'))
      }
      const ch = payload.chart
      if (alive.current) {
        if (ch.type) setType(ch.type)
        if (ch.title != null) setTitle(ch.title)
        if (ch.x_label != null) setXLabel(ch.x_label)
        if (ch.y_label != null) setYLabel(ch.y_label)
        setDataJson(JSON.stringify({ categories: ch.categories ?? [], series: ch.series ?? [] }))
        setNotice(tr('已通过 Vision 模型从图片还原数据，请核对后点击「预览」', 'Extracted chart data via Vision model; review and click Preview'))
      }
    } catch (error) {
      if (alive.current) setErr(errorText(error))
    } finally {
      if (alive.current) setVisionBusy(false)
    }
  }

  async function renderPreview() {
    if (!canEdit || busy || visionBusy) return
    setBusy(true); setErr(''); setNotice(''); setPreview(null)
    try {
      const response = await req<{ data_url: string }>('/api/charts/render', {
        method: 'POST', body: JSON.stringify(chartData()),
      })
      if (alive.current) setPreview({ key: formKey, url: response.data_url })
    } catch (error) { if (alive.current) setErr(errorText(error)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function save() {
    if (!canEdit || busy || visionBusy || !previewUrl) return
    setBusy(true); setErr(''); setNotice('')
    try {
      // pid 属于本次挂载；切换项目后，旧请求仍只写入发起时的项目。
      const r = await figuresApi.create(pid, { name: name || tr('未命名图表', 'Untitled Chart'), ...chartData() })
      if (!alive.current) return
      setFigures((f) => [...f, r.figure])
      setShowForm(false); setName(''); setPreview(null)
      setNotice(tr('图表已保存到当前项目', 'Saved figure to current project'))
    } catch (error) { if (alive.current) setErr(errorText(error)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function remove(fid: string) {
    if (!canEdit || busy || visionBusy) return
    if (!confirm(tr('确认删除该图表？', 'Delete this figure?'))) return
    setBusy(true); setErr(''); setNotice('')
    try {
      await figuresApi.remove(pid, fid)
      if (alive.current) setFigures((f) => f.filter((x) => x.id !== fid))
    } catch (error) { if (alive.current) setErr(errorText(error)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function copyLatex(fid: string) {
    const fig = figures.find((x) => x.id === fid)
    if (!fig) return
    setErr(''); setNotice('')
    let code: string
    const cached = publishedMap[fid]
    if (cached?.snippet) {
      code = cached.snippet
    } else if (project?.source_format === 'latex' && canEdit) {
      try {
        setBusy(true)
        const res = await figuresApi.publishLatex(pid, fid, {})
        if (!alive.current) return
        setPublishedMap((m) => ({ ...m, [fid]: { path: res.path, stem: res.stem, snippet: res.snippet } }))
        onPublishedLatex?.(res.path, res.snippet)
        code = res.snippet
      } catch {
        setNotice(tr('该图表尚未发布到 LaTeX figures/ 目录，请先点击「发布到 LaTeX」确认文件名', 'Figure is not published to LaTeX figures/ yet — please click Publish to LaTeX first'))
        setPublishFig(fig)
        return
      } finally {
        if (alive.current) setBusy(false)
      }
    } else {
      const stem = (fig.name || fid).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '') || fid
      code = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.85\\linewidth]{figures/${stem}}\n  \\caption{${fig.title || fig.name}}\n  \\label{fig:${stem}}\n\\end{figure}`
    }
    const ok = await copyText(code)
    if (!alive.current) return
    if (ok) setNotice(tr('已复制 LaTeX 引用', 'Copied LaTeX snippet'))
    else setErr(tr('无法复制，请允许浏览器访问剪贴板后重试', 'Unable to copy; please allow clipboard access and retry'))
  }

  return (
    <div data-testid="scientific-figures">
      <div className="paper-figures-bar">
        {!embedded && (
          <>
            <label htmlFor="figures-project">{tr('论文项目', 'Paper Project')}</label>
            <select id="figures-project" value={project ? pid : ''} onChange={(e) => onSelect(e.target.value)}
              className="paper-figures-select" data-testid="figures-project-select">
              <option value="">{tr('选择项目…', 'Select a paper…')}</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title || p.id}</option>)}
            </select>
          </>
        )}
        {canEdit && !loading && !loadError && (
          <>
            <button type="button" className="paper-primary" onClick={() => setShowForm((v) => !v)} disabled={busy || visionBusy} data-testid="figures-new">
              <Plus aria-hidden /> {showForm ? tr('收起表单', 'Close Form') : tr('新建图表', 'New Chart')}
            </button>
            <button type="button" className="paper-primary" onClick={() => setEditorFig(null)} disabled={busy} data-testid="figures-new-diagram">
              <PencilLine aria-hidden /> {tr('新建方法图', 'New Diagram')}
            </button>
          </>
        )}
      </div>
      {err && <p className="paper-figures-error" role="alert">{err}</p>}
      {notice && <p role="status">{notice}</p>}
      {project?.source_format === 'docx' && <p>{tr('在 Word 项目中打开「插件 → LaTeX公式 → 科研图表」，可从本项目图表库插入。', 'In Word, open Plugins → LaTeX Equations → Scientific Figures to insert from this library.')}</p>}

      {!project ? (
        <div className="paper-figures-empty" data-testid="figures-no-project">
          <FileText aria-hidden />
          <strong>{tr('选择一个论文项目', 'Select a Paper Project')}</strong>
          <p>{pid ? tr('该项目不在可用列表中，请选择一个使用中的项目。', 'This project is not in the active list; please select an active paper.') : tr('选定项目后可创建和管理科研图表，并插入到该项目的论文中。', 'Select a project to create, manage, and insert scientific figures.')}</p>
        </div>
      ) : loading ? (
        <p role="status"><Loader2 className="paper-figures-loading" aria-hidden />{tr('正在加载图表…', 'Loading figures…')}</p>
      ) : loadError ? (
        <div className="paper-figures-error" role="alert">
          <p>{tr('图表加载失败：', 'Failed to load figures: ')}{loadError}</p>
          <button type="button" className="paper-secondary" onClick={() => setLoadAttempt((value) => value + 1)}>{tr('重试加载', 'Retry')}</button>
        </div>
      ) : (
        <>
          {showForm && canEdit && (
            <form className="paper-figures-form" data-testid="figures-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <div className="paper-figures-row">
                <div><label htmlFor="fig-name">{tr('图表名称', 'Figure Name')}</label><input id="fig-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('例如：两组方法精度对比', 'e.g. Accuracy Comparison')} /></div>
                <div><label htmlFor="fig-type">{tr('类型', 'Type')}</label>
                  <select id="fig-type" value={type} onChange={(e) => setType(e.target.value)}>
                    <option value="line">{tr('折线图', 'Line')}</option><option value="bar">{tr('柱状图', 'Bar')}</option>
                    <option value="scatter">{tr('散点图', 'Scatter')}</option><option value="pie">{tr('饼图', 'Pie')}</option>
                    <option value="heatmap">{tr('热力图 (Heatmap)', 'Heatmap')}</option>
                    <option value="boxplot">{tr('箱线图 (Boxplot)', 'Boxplot')}</option>
                    <option value="radar">{tr('雷达图 (Radar)', 'Radar')}</option>
                    <option value="violin">{tr('小提琴图 (Violin)', 'Violin')}</option>
                    <option value="forest">{tr('森林图 (Forest)', 'Forest')}</option>
                    <option value="grouped_bar">{tr('水平分组柱状图', 'Horizontal Grouped Bar')}</option>
                  </select>
                </div>
                <div><label htmlFor="fig-palette">{tr('配色风格', 'Palette')}</label>
                  <select id="fig-palette" value={palette} onChange={(e) => setPalette(e.target.value as FigurePalette)} data-testid="fig-palette">
                    <option value="academic">{tr('学术期刊', 'Academic Journal')}</option>
                    <option value="colorblind">{tr('色盲友好 (Okabe-Ito)', 'Colorblind-Safe (Okabe-Ito)')}</option>
                    <option value="grayscale">{tr('黑白印刷 (含线型区分)', 'Grayscale Print (with linestyles)')}</option>
                    <option value="default">{tr('经典默认', 'Classic Default')}</option>
                  </select>
                </div>
                <div><label htmlFor="fig-layout-preset">{tr('期刊栏宽预设', 'Journal Width Preset')}</label>
                  <select id="fig-layout-preset" value={layoutPreset} onChange={(e) => setLayoutPreset(e.target.value as FigureLayoutPreset)} data-testid="fig-layout-preset">
                    <option value="default">{tr('默认 (8.0×4.5 in)', 'Default (8.0×4.5 in)')}</option>
                    <option value="single_col">{tr('单栏 IEEE/ACM (3.5×2.4 in)', 'Single Column IEEE/ACM (3.5×2.4 in)')}</option>
                    <option value="double_col">{tr('双栏 IEEE/ACM (7.0×3.2 in)', 'Double Column IEEE/ACM (7.0×3.2 in)')}</option>
                    <option value="wide">{tr('宽幅通栏 (8.0×4.5 in)', 'Wide Full-Width (8.0×4.5 in)')}</option>
                  </select>
                </div>
              </div>
              <div><label htmlFor="fig-title">{tr('标题（可选，显示在图表上方）', 'Title (optional, shown above chart)')}</label><input id="fig-title" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
              <div className="paper-figures-row">
                <div><label htmlFor="fig-x">{tr('X 轴说明', 'X-Axis Label')}</label><input id="fig-x" value={xLabel} onChange={(e) => setXLabel(e.target.value)} /></div>
                <div><label htmlFor="fig-y">{tr('Y 轴说明', 'Y-Axis Label')}</label><input id="fig-y" value={yLabel} onChange={(e) => setYLabel(e.target.value)} /></div>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={showValues}
                    onChange={(e) => setShowValues(e.target.checked)}
                    data-testid="fig-show-values"
                  />
                  {tr('显示数值标注（show_values）', 'Show value labels (show_values)')}
                </label>
                <button
                  type="button"
                  className="text-link hover:underline"
                  onClick={() => {
                    setDataJson(getSampleData(type, locale))
                    setNotice(tr('已填入该图型的示例 JSON（折线/柱状图支持 errors 误差棒）', 'Filled sample JSON for this chart type (line/bar support errors)'))
                  }}
                  data-testid="fig-sample-btn"
                >
                  {tr('填入当前图型示例数据', 'Load Sample Data')}
                </button>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="fig-data">{tr('数据 JSON（categories 为横轴取值；series 每项支持可选 errors 误差棒）', 'Data JSON (categories = x-axis labels; series items support optional errors)')}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={visionInputRef}
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                      className="hidden"
                      data-testid="figure-vision-input"
                      onChange={(e) => {
                        const picked = e.target.files?.[0]
                        e.target.value = ''
                        if (picked) void handleVisionUpload(picked)
                      }}
                    />
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs text-link hover:underline"
                      disabled={busy || visionBusy}
                      onClick={() => visionInputRef.current?.click()}
                      data-testid="figure-vision-upload"
                    >
                      <ImageUp aria-hidden className="size-3.5" />
                      {visionBusy ? tr('识图中…', 'Extracting…') : tr('从图片识别数据 (Vision)', 'Extract from Image (Vision)')}
                    </button>
                    <button
                      type="button"
                      className="text-xs text-link hover:underline"
                      onClick={() => setCsvImportOpen((v) => !v)}
                      data-testid="fig-csv-toggle"
                    >
                      {csvImportOpen ? tr('收起 CSV 导入', 'Hide CSV Import') : tr('从 CSV/TSV 粘贴数据', 'Paste CSV/TSV')}
                    </button>
                  </div>
                </div>
                {csvImportOpen && (
                  <div className="my-2 grid gap-1.5 rounded border border-border bg-app p-2">
                    <textarea
                      rows={3}
                      value={csvText}
                      onChange={(e) => setCsvText(e.target.value)}
                      placeholder={tr('模型\tAcc\tF1\nBaseline\t84.2\t82.9\nOurs\t91.4\t90.8', 'Model\tAcc\tF1\nBaseline\t84.2\t82.9\nOurs\t91.4\t90.8')}
                      aria-label={tr('粘贴 CSV 或 TSV 表格数据', 'Paste CSV or TSV table data')}
                      data-testid="fig-csv-input"
                      className="paper-figures-json"
                    />
                    <div>
                      <button type="button" className="paper-secondary" onClick={applyCsvToJson} data-testid="fig-csv-apply">
                        {tr('转为图表 JSON', 'Convert to Chart JSON')}
                      </button>
                    </div>
                  </div>
                )}
                <textarea id="fig-data" rows={4} value={dataJson} onChange={(e) => setDataJson(e.target.value)} className="paper-figures-json" />
              </div>
              <div className="paper-figures-form-actions">
                <button type="button" className="paper-secondary" onClick={renderPreview} disabled={busy || visionBusy}>{tr('预览', 'Preview')}</button>
                <button type="submit" className="paper-primary" disabled={busy || visionBusy || previewUrl === ''}>{tr('保存', 'Save')}</button>
                {(busy || visionBusy) && <Loader2 className="paper-figures-loading-inline" aria-hidden />}
              </div>
              {previewUrl && <img src={previewUrl} alt={tr('预览', 'Preview')} className="paper-figures-preview" />}
            </form>
          )}

          {figures.length === 0 ? (
            <div className="paper-figures-empty" data-testid="figures-empty">
              <FileText aria-hidden />
              <strong>{tr('暂无图表', 'No Figures Yet')}</strong>
              <p>{canEdit ? tr('点击「新建图表」创建第一幅。', 'Click New Chart to create your first figure.') : tr('此项目还没有科研图表。', 'This project has no figures yet.')}</p>
            </div>
          ) : (
            <div className="paper-figures-grid" data-testid="figures-grid">
              {figures.map((f) => (
                <figure key={f.id} className="paper-figures-card" data-testid="figure-card">
                  <img src={figuresApi.pngUrl(pid, f.id, f.kind === 'diagram' ? f.version : undefined)} alt={f.name} loading="lazy" />
                  <strong title={f.name}>{f.name}</strong>
                  <span className="paper-figures-meta">
                    {f.kind === 'diagram'
                      ? tr(`方法图 · v${f.version} · ${new Date((f.updated_at ?? f.created_at) * 1000).toLocaleDateString('zh-CN')}`, `Diagram · v${f.version} · ${new Date((f.updated_at ?? f.created_at) * 1000).toLocaleDateString('en-US')}`)
                      : `${f.type} · ${new Date(f.created_at * 1000).toLocaleDateString(locale === 'en' ? 'en-US' : 'zh-CN')}`}
                  </span>
                  <figcaption className="paper-figures-actions">
                    {f.kind === 'diagram' && canEdit && (
                      <button type="button" title={tr('编辑方法图', 'Edit Diagram')} aria-label={tr(`编辑 ${f.name}`, `Edit ${f.name}`)} onClick={() => setEditorFig(f)}><PencilLine aria-hidden /></button>
                    )}
                    <a href={figuresApi.pngUrl(pid, f.id, f.kind === 'diagram' ? f.version : undefined)} download={`${f.name}.png`} title={tr('下载 PNG', 'Download PNG')} aria-label={tr(`下载 ${f.name}`, `Download ${f.name}`)}><Download aria-hidden /></a>
                    {f.kind === 'diagram' && f.has_svg && (
                      <>
                        <a href={figuresApi.exportUrl(pid, f.id, 'svg', 300)} download={`${f.name}.svg`} title={tr('下载矢量 SVG', 'Download Vector SVG')} data-testid="diagram-export-svg" className="paper-figures-export-chip font-mono">SVG</a>
                        <a href={figuresApi.exportUrl(pid, f.id, 'pdf', 300)} download={`${f.name}.pdf`} title={tr('下载矢量 PDF', 'Download Vector PDF')} data-testid="diagram-export-pdf" className="paper-figures-export-chip font-mono">PDF</a>
                      </>
                    )}
                    {f.kind !== 'diagram' && (
                      <>
                        <a href={figuresApi.exportUrl(pid, f.id, 'png', 300)} download={`${f.name}-300dpi.png`} title={tr('下载 300 DPI 投稿高清 PNG', 'Download 300 DPI PNG')} data-testid="figure-export-300" className="paper-figures-export-chip font-mono">300dpi</a>
                        <a href={figuresApi.exportUrl(pid, f.id, 'png', 600)} download={`${f.name}-600dpi.png`} title={tr('下载 600 DPI 印刷超清 PNG', 'Download 600 DPI PNG')} data-testid="figure-export-600" className="paper-figures-export-chip font-mono">600dpi</a>
                        <a href={figuresApi.exportUrl(pid, f.id, 'pdf', 300)} download={`${f.name}.pdf`} title={tr('下载矢量 PDF', 'Download Vector PDF')} data-testid="figure-export-pdf" className="paper-figures-export-chip font-mono">PDF</a>
                        <a href={figuresApi.exportUrl(pid, f.id, 'svg', 300)} download={`${f.name}.svg`} title={tr('下载矢量 SVG', 'Download Vector SVG')} data-testid="figure-export-svg" className="paper-figures-export-chip font-mono">SVG</a>
                      </>
                    )}
                    <button type="button" title={tr('复制 LaTeX 引用', 'Copy LaTeX Snippet')} aria-label={tr(`复制 ${f.name} 的 LaTeX 引用`, `Copy LaTeX snippet for ${f.name}`)} onClick={() => void copyLatex(f.id)}><Copy aria-hidden /></button>
                    {canEdit && project?.source_format === 'latex' && (
                      <button type="button" title={tr('发布到 LaTeX', 'Publish to LaTeX')} aria-label={tr(`发布 ${f.name} 到 LaTeX`, `Publish ${f.name} to LaTeX`)} onClick={() => setPublishFig(f)}><SendToBack aria-hidden /></button>
                    )}
                    {canEdit && (
                      <button type="button" title={tr('删除', 'Delete')} aria-label={tr(`删除 ${f.name}`, `Delete ${f.name}`)} disabled={busy || visionBusy} onClick={() => void remove(f.id)}><Trash2 aria-hidden /></button>
                    )}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </>
      )}
      {editorFig !== undefined && (
        <Suspense fallback={<p role="status"><Loader2 className="paper-figures-loading" aria-hidden />{tr('正在加载编辑器…', 'Loading editor…')}</p>}>
          <DiagramEditor pid={pid} figure={editorFig} onClose={() => setEditorFig(undefined)}
            onSaved={(fig) => {
              setFigures((list) => list.some((x) => x.id === fig.id) ? list.map((x) => x.id === fig.id ? fig : x) : [...list, fig])
              setEditorFig(undefined)
              setNotice(tr('方法图已保存', 'Diagram saved'))
            }} />
        </Suspense>
      )}
      {publishFig && (
        <PublishLatexDialog pid={pid} figure={publishFig} onClose={() => setPublishFig(null)}
          onPublished={(path, snippet) => {
            const stem = path.replace(/^figures\//, '').replace(/\.[^.]+$/, '')
            if (snippet) {
              setPublishedMap((m) => ({ ...m, [publishFig.id]: { path, stem, snippet } }))
            }
            setNotice(tr('已发布到 LaTeX 工程 figures/ 目录', 'Published to LaTeX project figures/ directory'))
            onPublishedLatex?.(path, snippet)
          }} />
      )}
    </div>
  )
}
