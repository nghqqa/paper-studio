import { useEffect, useRef, useState } from 'react'
import { FileText, FileUp, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Segmented } from '@/components/ui/segmented'
import { latexApi } from '@/lib/api/latex'
import { wordApi } from '@/lib/api/word'
import { paperTemplatesApi, thumbUrl, type PaperTemplatesReply } from '@/lib/api/paperTemplates'
import { ApiError } from '@/lib/api/net'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'
import { cn } from '@/lib/utils'

/** 新建弹窗内的模板缩略图：thumb 布尔先行过滤（不发无效请求），onError 回退到图标布局。 */
function TemplateThumb({ format, id, name, version, updatedAt, thumb, icon, className }: {
  format: 'latex' | 'docx'; id: string; name: string; version?: number; updatedAt?: number | null
  thumb?: boolean; icon?: React.ReactNode; className?: string
}) {
  const { tr } = useI18n()
  const [broken, setBroken] = useState(false)
  if (!thumb || broken) return <>{icon ?? null}</>
  return <img src={thumbUrl({ format, id, version, updated_at: updatedAt })} alt={tr(`${name} 首页预览`, `${name} first-page preview`)} loading="lazy" aria-hidden
    onError={() => setBroken(true)} className={cn('h-12 w-9 shrink-0 rounded-xs border border-border object-cover object-top', className)} />
}

/** Word 原稿与 LaTeX 工程是论文项目新建入口。 */
export function NewPaperProjectDialog({ open, onOpenChange, onZipImport }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  /** 上传压缩包：宿主（Dashboard）打开既有 ImportDialog（两段式 ZIP 导入）；未提供（移动端）时隐藏该按钮 */
  onZipImport?: () => void
}) {
  const { tr } = useI18n()
  const closeDialog = useStudio((s) => s.closeDialog)
  const wordEditorEnabled = useStudio((s) => s.wordEditorEnabled)
  const wordEditorReady = useStudio((s) => s.wordEditorReady)
  const wordEditorHealth = useStudio((s) => s.wordEditorHealth)
  const toast = useStudio((s) => s.toast)
  const userPickedMode = useRef(false)
  const [mode, setMode] = useState<'latex' | 'word'>(() =>
    wordEditorEnabled === false || wordEditorReady === false ? 'latex' : 'word',
  )
  const [wordTemplate, setWordTemplate] = useState('blank')
  const [wordFile, setWordFile] = useState<File | null>(null)
  const [reg, setReg] = useState<PaperTemplatesReply | null>(null)
  const [regErr, setRegErr] = useState('')
  const [templateId, setTemplateId] = useState('blank')
  const [tplQuery, setTplQuery] = useState('')
  const [title, setTitle] = useState('')
  const [venue, setVenue] = useState('')
  const [field, setField] = useState('')
  const [rank, setRank] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    userPickedMode.current = false
    if (wordEditorEnabled === false || wordEditorReady === false) setMode('latex')
    else setMode('word')
    setErr(null)
    setRegErr('')
    setBusy(false)
    const st = useStudio.getState()
    if (st.wordEditorEnabled === null) void st.fetchMeta()
    else void st.fetchMeta({ silent: true })
    let alive = true
    paperTemplatesApi.catalogue()
      .then((r) => {
        if (!alive) return
        setReg(r)
        if (!r.latex.some((t) => t.id === templateId)) setTemplateId(r.latex[0]?.id ?? '')
        setWordTemplate((old) => r.word?.some((t) => t.id === old) ? old : r.word?.[0]?.id ?? '')
      })
      .catch((e) => { if (alive) setRegErr(e instanceof ApiError ? e.message : String(e)) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 未开启与配置不完整需要管理员采取不同的操作；
  // 已配置但暂时离线（超过宽限仍失败）或尚无结论时提示「正在自动重试，可先使用 LaTeX」。
  // 旧版本后端不返回诊断字段（wordEditorHealth 为 null）时无法判定是否配置，一律按暂时离线处理，不猜是配置问题。
  const wordNotice: 'disabled' | 'unconfigured' | 'offline' | 'checking' | null =
    wordEditorEnabled === false
      ? 'disabled'
      : wordEditorEnabled === null
        ? 'checking' // /api/meta 尚未返回
        : wordEditorReady === true
          ? null
          : wordEditorHealth?.status === 'unconfigured'
            ? 'unconfigured'
            : wordEditorHealth?.status === 'checking'
              ? 'checking'
              : 'offline'
  const wordRetrying = wordNotice === 'offline' || wordNotice === 'checking'
  // 明确未配置 / 未开启：改配置并重启才会变化，轮询没有意义
  const wordSettled = wordNotice === 'disabled' || wordNotice === 'unconfigured'

  // 暂时离线 / 检查中：每 3 秒重查一次，恢复后 Word 选项自动重新启用；可用时每 30 秒复核一次，
  // 服务在窗口打开期间掉线也能及时转为「自动重试」，不会停留在过期的「可用」上。
  // 后端对并发探测做了合并与缓存，多个同时打开的窗口不会放大探测次数；明确未配置或窗口关闭后停止。
  useEffect(() => {
    if (!open || wordSettled) return
    const timer = window.setInterval(() => {
      void useStudio.getState().fetchMeta({ silent: true })
    }, wordRetrying ? 3000 : 30_000)
    return () => window.clearInterval(timer)
  }, [open, wordRetrying, wordSettled])

  // 仅当用户尚未主动选择模式时跟随服务状态：恢复后回到 Word；用户已选 LaTeX 则保持不变。
  useEffect(() => {
    if (!open || userPickedMode.current) return
    if (wordEditorEnabled === false || wordEditorReady === false) setMode('latex')
    else if (wordEditorEnabled === true && wordEditorReady === true) setMode('word')
  }, [open, wordEditorEnabled, wordEditorReady])

  const activeMode = mode
  const wordAvailable = wordEditorEnabled === true && wordEditorReady === true
  let wordSetupHint: string | null = null
  if (wordNotice === 'disabled') {
    wordSetupHint = tr(
      'Word 编辑未开启。请管理员在 .env 设置 PAPER_STUDIO_WORD_EDITOR=on（实验室模板用 PATENT_STUDIO_WORD_EDITOR=on），重建应用容器后刷新页面。',
      'Word editing is turned off. Ask an administrator to set PAPER_STUDIO_WORD_EDITOR=on in .env (PATENT_STUDIO_WORD_EDITOR=on in the lab template), recreate the app container, then refresh this page.',
    )
  } else if (wordNotice === 'unconfigured') {
    wordSetupHint = tr(
      'Word 编辑服务尚未配置完整。请管理员核对 ONLYOFFICE_JWT_SECRET、浏览器和应用访问文档服务的地址，以及文档服务回传应用的地址。',
      'Word editing needs configuration. Ask an administrator to check ONLYOFFICE_JWT_SECRET, the document server URLs used by the browser and app, and the callback URL used by the document server.',
    )
  }

  async function create() {
    setBusy(true)
    setErr(null)
    try {
      let pid: string
      if (activeMode === 'latex') {
        const p = await latexApi.createDemo(templateId, title.trim() || undefined)
        toast(tr(`已创建「${p.title || p.id}」`, `Created "${p.title || p.id}"`), 'success')
        pid = p.id
      } else {
        if (!wordAvailable) {
          throw new Error(
            wordSetupHint ?? tr('Word 编辑服务暂时不可用，正在自动重试；可先创建 LaTeX 论文。', 'The Word editor service is temporarily unavailable and retrying automatically; you can create a LaTeX paper now.'),
          )
        }
        const p = wordFile
          ? await wordApi.import(wordFile, title.trim() || undefined)
          : await wordApi.create({ title: title.trim() || tr('未命名论文', 'Untitled Paper'), template: wordTemplate, venue, field, rank })
        toast(tr(`已创建「${p.title || p.id}」`, `Created "${p.title || p.id}"`), 'success')
        pid = p.id
      }
      onOpenChange(false)
      window.location.assign(`#/p/${encodeURIComponent(pid)}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="new-paper-dialog" className="sm:max-w-2xl sm:max-h-[calc(100dvh-2rem)] sm:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tr('新建项目', 'New Paper')}</DialogTitle>
          <DialogDescription>
            {tr('使用 Word 模板直接写作，或选择 LaTeX 工程进行编译预览。', 'Write directly using a Word template, or start a LaTeX project with live PDF preview.')}
          </DialogDescription>
        </DialogHeader>

        <Segmented
          options={[
            {
              value: 'word',
              label:
                wordNotice === 'checking'
                  ? tr('Word 论文（检查中…）', 'Word Paper (Checking…)')
                  : wordNotice === 'offline'
                    ? tr('Word 论文（暂不可用）', 'Word Paper (Temporarily Unavailable)')
                    : wordNotice !== null
                      ? tr('Word 论文（不可用）', 'Word Paper (Unavailable)')
                      : tr('Word 论文', 'Word Paper'),
            },
            { value: 'latex', label: tr('LaTeX 论文', 'LaTeX Paper') },
          ]}
          value={activeMode}
          onValueChange={(v) => {
            userPickedMode.current = true
            setMode(v as 'latex' | 'word')
          }}
          aria-label={tr('写作模式', 'Writing mode')}
          size="md"
          data-testid="np-mode"
        />

        {wordNotice === 'offline' ? (
          // 已配置但暂时离线：不是配置问题，不提示管理员配置 JWT；自动重试直到恢复
          <p className="rounded-md border border-border bg-sunken px-3 py-2 text-xs text-fg-muted" role="status" data-testid="np-word-unavailable" data-state="offline">
            {tr(
              'Word 服务暂时不可用，正在自动重试；可先创建 LaTeX 论文，恢复后 Word 选项会自动重新启用。',
              'The Word service is temporarily unavailable and retrying automatically. You can create a LaTeX paper now; Word will be re-enabled once it recovers.',
            )}
          </p>
        ) : wordSetupHint ? (
          <p className="break-words rounded-md border border-border bg-sunken px-3 py-2 text-xs text-fg-muted" role="status" data-testid="np-word-unavailable" data-state={wordNotice}>
            {wordSetupHint}
          </p>
        ) : wordNotice === 'checking' ? (
          <p className="rounded-md border border-border bg-sunken px-3 py-2 text-xs text-fg-muted" role="status" data-testid="np-word-pending" data-state="checking">
            {tr(
              '正在检查 Word 编辑服务，恢复后会自动启用，无需重新打开此窗口。可以先创建 LaTeX 论文。',
              'Checking the Word editor service; it will be enabled automatically once it is ready. You can create a LaTeX paper in the meantime.',
            )}
          </p>
        ) : null}

        {activeMode === 'latex' ? (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="np-paper-title">{tr('项目名称', 'Paper Title')}</Label>
              <Input id="np-paper-title" value={title} onChange={(e) => setTitle(e.target.value)}
                placeholder={tr('可留空，使用模板默认标题', 'Optional — uses template default title')} data-testid="np-title" />
            </div>
            <div className="space-y-1">
              <Label>{tr('模板库', 'Templates')}</Label>
              {regErr && <p className="text-xs text-danger-fg">{tr(`模板库加载失败：${regErr}`, `Failed to load templates: ${regErr}`)}</p>}
              {!reg && !regErr && <Loader2 className="size-4 animate-spin text-fg-muted" aria-label={tr('加载模板', 'Loading templates')} />}
              <Input value={tplQuery} onChange={(e) => setTplQuery(e.target.value)}
                placeholder={tr('搜索模板（名称 / 出版商 / 关键词）', 'Search templates (name / publisher / keyword)')} data-testid="np-template-search" />
              <div className="max-h-56 space-y-1 overflow-auto" data-testid="np-templates">
                {(reg?.latex ?? [])
                  .filter((t) => {
                    const q = tplQuery.trim().toLowerCase()
                    if (!q) return true
                    return [t.name, t.desc, t.venue, t.kind, t.language].some((x) => (x ?? '').toLowerCase().includes(q))
                  })
                  .map((t) => (
                  <label key={t.id}
                    className="flex cursor-pointer items-start gap-2 rounded-sm border border-border px-2 py-1.5 hover:bg-hover"
                    data-testid={`np-template-${t.id}`}>
                    <input type="radio" name="np-template" className="mt-1" checked={templateId === t.id}
                      onChange={() => setTemplateId(t.id)} />
                    <TemplateThumb format="latex" id={t.id} name={t.name} version={t.version} updatedAt={t.updated_at} thumb={t.thumb} />
                    <span className="min-w-0">
                      <span className="block text-sm text-fg">{t.name}</span>
                      <span className="block text-2xs text-fg-muted">{t.desc}</span>
                      <span className="mt-0.5 flex flex-wrap gap-1">
                        {[t.language, t.kind, t.venue, t.year].filter(Boolean).map((x, xi) => (
                          <span key={`${t.id}-${xi}`} className="rounded-xs bg-hover px-1 text-2xs text-fg-muted">{x}</span>
                        ))}
                        {t.verify === 'verified'
                          ? <Badge tone="ok" className="h-4 px-1.5 text-2xs">{tr('已验证编译', 'Verified')}</Badge>
                          : <Badge tone="warn" className="h-4 px-1.5 text-2xs">{tr('编译待验证', 'Unverified')}</Badge>}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            {onZipImport && (
              <Button type="button" variant="outline" size="sm" className="w-full"
                onClick={() => { onOpenChange(false); onZipImport() }} data-testid="np-zip">
                <FileUp aria-hidden /> {tr('上传压缩包（LaTeX 工程 ZIP）', 'Upload Archive (LaTeX ZIP)')}
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="np-word-title">{tr('项目名称', 'Paper Title')}</Label>
              <Input id="np-word-title" value={title} onChange={(e) => setTitle(e.target.value)}
                placeholder={tr('未命名论文', 'Untitled Paper')} data-testid="np-word-title" />
            </div>
            <div className="space-y-2">
              <Label>{tr('开始写作', 'Start Writing')}</Label>
              {regErr && <p role="alert" className="text-xs text-danger-fg">{tr(`模板库加载失败：${regErr}`, `Failed to load templates: ${regErr}`)}</p>}
              {!reg && !regErr && <p className="text-sm text-fg-muted" role="status">{tr('正在加载模板…', 'Loading templates…')}</p>}
              {reg && !reg.word?.length && <p className="text-sm text-fg-muted" role="status">{tr('暂无 Word 模板，可上传现有文档，或联系管理员添加模板。', 'No Word templates yet. Upload an existing document or ask an admin to add templates.')}</p>}
              <div className="max-h-56 space-y-2 overflow-y-auto">
              {(reg?.word ?? []).map((t) => (
                <label key={t.id} className="flex cursor-pointer items-start gap-2 rounded-sm border border-border px-2 py-2 hover:bg-hover" data-testid={`np-word-template-${t.id}`}>
                  <input type="radio" name="np-word-template" checked={!wordFile && wordTemplate === t.id} onChange={() => { setWordFile(null); setWordTemplate(t.id); if (t.venue && !venue) setVenue(t.venue) }} />
                  <TemplateThumb format="docx" id={t.id} name={t.name} version={t.version} updatedAt={t.updated_at} thumb={t.thumb} icon={<FileText aria-hidden className="mt-0.5 size-4 text-fg-muted" />} />
                  <span><span className="block text-sm">{t.name}</span><span className="block text-xs text-fg-muted">{t.desc}</span></span>
                </label>
              ))}
              </div>
              <Label
                htmlFor="np-word-file"
                className={cn(
                  'relative flex cursor-pointer items-center gap-2 rounded-sm border border-border px-2 py-2 hover:bg-hover focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring',
                  wordFile && 'border-border-strong bg-hover',
                )}
              >
                <input
                  id="np-word-file"
                  type="file"
                  className="sr-only"
                  accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  data-testid="np-word-file"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null
                    setErr(null)
                    if (file && !file.name.toLowerCase().endsWith('.docx')) { setWordFile(null); setErr(tr('请选择 .docx 格式的 Word 文档', 'Please select a .docx Word document')); e.target.value = ''; return }
                    setWordFile(file)
                  }}
                />
                <FileUp aria-hidden className="size-4 shrink-0 text-fg-muted" />
                <span className="truncate">{wordFile ? tr(`重新选择文档（已选：${wordFile.name}）`, `Change document (selected: ${wordFile.name})`) : tr('上传现有 Word 文档', 'Upload Existing Word Document')}</span>
              </Label>
              {wordFile && <p className="text-xs text-fg-muted" data-testid="np-word-selected">{tr(`将上传：${wordFile.name}。现有模板、正文和原生公式随 DOCX 保留。`, `Will upload: ${wordFile.name}. Existing template styling, text, and native equations will be preserved.`)}</p>}
            </div>
            {!wordFile && <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="np-venue">{tr('投稿目标', 'Venue')}</Label>
                <Input id="np-venue" value={venue} onChange={(e) => setVenue(e.target.value)} placeholder={tr('可选', 'Optional')} data-testid="np-venue" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="np-field">{tr('学科领域', 'Field')}</Label>
                <Input id="np-field" value={field} onChange={(e) => setField(e.target.value)} placeholder={tr('可选', 'Optional')} data-testid="np-field" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="np-rank">{tr('等级分区', 'Rank')}</Label>
                <Input id="np-rank" value={rank} onChange={(e) => setRank(e.target.value)} placeholder={tr('可选，如 CCF-A', 'Optional, e.g. CCF-A')} data-testid="np-rank" />
              </div>
            </div>}
          </div>
        )}

        {err && <p className="text-sm text-danger-fg" role="alert">{err}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { onOpenChange(false); closeDialog() }}>{tr('取消', 'Cancel')}</Button>
          <Button onClick={() => void create()} disabled={busy || (activeMode === 'latex' ? !templateId || !reg || !!regErr : !wordAvailable || (!wordFile && (!reg || !!regErr || !wordTemplate)))} data-testid="np-create">
            {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />} {tr('创建', 'Create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
