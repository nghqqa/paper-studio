import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Eye, ImageOff, Loader2, Pencil, Plus, RotateCcw, Search, Trash2, Upload } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { paperTemplatesApi, thumbUrl, type ManagedPaperTemplate, type PaperTemplateInput, type PaperTemplatePatch, type PaperTemplateReplaceMeta } from '@/lib/api/paperTemplates'
import { getLocale, tr as staticTr, useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'
import { cn } from '@/lib/utils'

/** 模板首页缩略图（broken-url 模式：url 变化自动复位；缺失/加载失败回退 dashed 占位，不发无效请求） */
function TemplateThumb({ t, className }: { t: Pick<ManagedPaperTemplate, 'format' | 'id' | 'name' | 'thumb' | 'version' | 'updated_at'>; className?: string }) {
  const { tr } = useI18n()
  const [broken, setBroken] = useState<string | null>(null)
  const url = thumbUrl(t)
  if (!t.thumb || broken === url) {
    return <div className={cn('flex items-center justify-center rounded-xs border border-dashed border-border-strong text-fg-muted', className ?? 'h-12 w-9')} role="img" aria-label={tr(`${t.name} 暂无预览`, `No preview for ${t.name}`)}><ImageOff className="size-4" aria-hidden /></div>
  }
  return <img src={url} alt={tr(`${t.name} 首页预览`, `${t.name} first-page preview`)} loading="lazy" onError={() => setBroken(url)}
    className={cn('rounded-xs border border-border object-cover object-top', className ?? 'h-12 w-9 shrink-0')} />
}

function UploadTemplate({ onClose, onAdded }: { onClose(): void; onAdded(): Promise<void> }) {
  const { tr } = useI18n()
  const [form, setForm] = useState<PaperTemplateInput>({ format: 'docx', name: '', venue: '', desc: '', language: tr('中文', 'English'), kind: tr('期刊', 'Journal'), main: '', engine: 'xelatex' })
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const patch = (values: Partial<PaperTemplateInput>) => setForm((f) => ({ ...f, ...values }))
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      await paperTemplatesApi.upload({ ...form, name: form.name.trim() }, file!)
      await onAdded(); onClose()
    } catch (e) { setError(e instanceof Error ? e.message : tr('上传失败，请重试', 'Upload failed. Please try again.')) }
    finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose() }}>
    <DialogContent className="sm:max-w-xl max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid="paper-template-upload">
      <DialogHeader><DialogTitle>{tr('添加论文模板', 'Add Paper Template')}</DialogTitle><DialogDescription>{tr('保存后，所有成员都能在新建项目时使用。请先确认模板的排版和来源。', 'Once saved, all members can select this template when creating new papers. Verify formatting and licensing first.')}</DialogDescription></DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <Segmented aria-label={tr('模板格式', 'Template format')} value={form.format} options={[{ value: 'docx', label: 'Word' }, { value: 'latex', label: 'LaTeX' }]}
          onValueChange={(value) => { patch({ format: value as 'docx' | 'latex' }); setFile(null) }} />
        <div className="grid gap-1"><Label htmlFor="pt-name">{tr('模板名称', 'Template Name')}</Label><Input id="pt-name" required maxLength={120} value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder={tr('如：中文信息学报投稿模板', 'e.g., IEEE Conference Template')} /></div>
        <div className="grid gap-1"><Label htmlFor="pt-venue">{tr('期刊或会议', 'Journal or Conference')}</Label><Input id="pt-venue" maxLength={200} value={form.venue} onChange={(e) => patch({ venue: e.target.value })} placeholder={tr('可选', 'Optional')} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1"><Label htmlFor="pt-language">{tr('语言', 'Language')}</Label><Input id="pt-language" maxLength={40} value={form.language} onChange={(e) => patch({ language: e.target.value })} /></div>
          <div className="grid gap-1"><Label htmlFor="pt-kind">{tr('文档类型', 'Document Type')}</Label><Input id="pt-kind" maxLength={40} value={form.kind} onChange={(e) => patch({ kind: e.target.value })} placeholder={tr('期刊 / 会议 / 学位论文', 'Journal / Conference / Thesis')} /></div>
        </div>
        <div className="grid gap-1"><Label htmlFor="pt-desc">{tr('说明', 'Description')}</Label><Input id="pt-desc" maxLength={500} value={form.desc} onChange={(e) => patch({ desc: e.target.value })} placeholder={tr('模板版本、投稿要求或适用范围', 'Template version, formatting notes, or scope')} /></div>
        {form.format === 'latex' && <div className="grid gap-3 rounded-md border border-border p-3">
          <div className="grid gap-1"><Label htmlFor="pt-main">{tr('主文件路径（可选）', 'Main .tex File (optional)')}</Label><Input id="pt-main" value={form.main} onChange={(e) => patch({ main: e.target.value })} placeholder={tr('留空 = 自动检测（如 main.tex 或 template/main.tex）', 'Blank = auto-detect (e.g., main.tex)')} /><p className="text-xs text-fg-muted">{tr('留空时平台自动扫描 ZIP 内含 \\documentclass 的 .tex 并优先选择 *-template*；也可手动填写完整相对路径。', 'When blank, the server scans the ZIP for .tex files with \\documentclass (preferring *-template*), or enter an explicit relative path.')}</p></div>
          <div className="grid gap-1"><Label htmlFor="pt-engine">{tr('编译引擎', 'TeX Engine')}</Label><Select value={form.engine} onValueChange={(value) => patch({ engine: value as PaperTemplateInput['engine'] })}><SelectTrigger id="pt-engine"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="xelatex">{tr('XeLaTeX（中文常用）', 'XeLaTeX (CJK / Unicode)')}</SelectItem><SelectItem value="pdflatex">pdfLaTeX</SelectItem></SelectContent></Select></div>
        </div>}
        <div className="grid gap-1"><Label htmlFor="pt-file">{form.format === 'docx' ? tr('Word 模板文件（.docx）', 'Word Template File (.docx)') : tr('LaTeX 工程（.zip）', 'LaTeX Archive (.zip)')}</Label>
          <Input key={form.format} id="pt-file" type="file" required accept={form.format === 'docx' ? '.docx' : '.zip'} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <p className="text-xs text-fg-muted">{form.format === 'docx' ? tr('完整保留原件的公式、页眉和分栏。旧版 .doc 请先另存为 .docx。', 'Preserves original equations, headers, and columns. Convert legacy .doc to .docx first.') : tr('包含主文件、样式、参考文献和图片。上传后平台将自动验证编译并生成预览。', 'Include main .tex, styles, bibliography, and figures. Build verification and preview run after upload.')}</p>
        </div>
        {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button><Button type="submit" disabled={busy || !file || !form.name.trim()}>{busy && <Loader2 className="animate-spin" aria-hidden />}{busy ? tr('保存中…', 'Saving…') : tr('添加模板', 'Add Template')}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

/** 编辑元信息：展示字段 builtin/upload 均可改；main/engine 仅上传的 LaTeX 模板（服务端白名单兜底）。 */
function EditTemplate({ t, onClose, onSaved }: { t: ManagedPaperTemplate; onClose(): void; onSaved(row: ManagedPaperTemplate): void }) {
  const { tr } = useI18n()
  const [form, setForm] = useState({ name: t.name, desc: t.desc ?? '', venue: t.venue ?? '', language: t.language ?? '', kind: t.kind ?? '', year: t.year ?? '', main: t.main ?? '', engine: t.engine ?? 'xelatex' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const patch = (values: Partial<typeof form>) => setForm((f) => ({ ...f, ...values }))
  const structural = t.origin === 'upload' && t.format === 'latex'
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const body: PaperTemplatePatch = { name: form.name.trim(), desc: form.desc, venue: form.venue, language: form.language, kind: form.kind, year: form.year }
      if (structural) { body.main = form.main.trim(); body.engine = form.engine }
      onSaved(await paperTemplatesApi.updateMeta(t, body)); onClose()
    } catch (e) { setError(e instanceof Error ? e.message : tr('保存失败，请重试', 'Save failed. Please try again.')) }
    finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose() }}>
    <DialogContent className="sm:max-w-xl max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid="paper-template-edit">
      <DialogHeader><DialogTitle>{tr(`编辑模板「${t.name}」`, `Edit Template "${t.name}"`)}</DialogTitle>
        <DialogDescription>{structural ? tr('修改后重新验收编译前，模板会显示为「编译待验证」。', 'Changing build settings marks the template unverified until re-compiled.') : tr('内置模板的展示信息可调整；源文件与编译引擎随版本只读。', 'Display metadata can be customized; built-in source files and engine stay read-only.')}</DialogDescription></DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <div className="grid gap-1"><Label htmlFor="pte-name">{tr('模板名称', 'Template Name')}</Label><Input id="pte-name" required maxLength={120} value={form.name} onChange={(e) => patch({ name: e.target.value })} /></div>
        <div className="grid gap-1"><Label htmlFor="pte-venue">{tr('期刊或会议', 'Journal or Conference')}</Label><Input id="pte-venue" maxLength={200} value={form.venue} onChange={(e) => patch({ venue: e.target.value })} placeholder={tr('可选', 'Optional')} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1"><Label htmlFor="pte-language">{tr('语言', 'Language')}</Label><Input id="pte-language" maxLength={40} value={form.language} onChange={(e) => patch({ language: e.target.value })} /></div>
          <div className="grid gap-1"><Label htmlFor="pte-kind">{tr('文档类型', 'Document Type')}</Label><Input id="pte-kind" maxLength={40} value={form.kind} onChange={(e) => patch({ kind: e.target.value })} /></div>
        </div>
        <div className="grid gap-1"><Label htmlFor="pte-desc">{tr('说明', 'Description')}</Label><Input id="pte-desc" maxLength={500} value={form.desc} onChange={(e) => patch({ desc: e.target.value })} /></div>
        <div className="grid gap-1"><Label htmlFor="pte-year">{tr('年份', 'Year')}</Label><Input id="pte-year" maxLength={20} value={form.year} onChange={(e) => patch({ year: e.target.value })} placeholder={tr('可选', 'Optional')} /></div>
        {structural && <div className="grid gap-3 rounded-md border border-border p-3">
          <div className="grid gap-1"><Label htmlFor="pte-main">{tr('主文件路径', 'Main .tex File')}</Label><Input id="pte-main" maxLength={240} value={form.main} onChange={(e) => patch({ main: e.target.value })} placeholder={tr('模板压缩包内的 .tex 相对路径', 'Relative .tex path inside the archive')} /><p className="text-xs text-fg-muted">{tr('修改主文件或编译引擎会重置「已验证编译」状态，需重新验证。', 'Changing main file or engine resets verification status.')}</p></div>
          <div className="grid gap-1"><Label htmlFor="pte-engine">{tr('编译引擎', 'TeX Engine')}</Label><Select value={form.engine} onValueChange={(value) => patch({ engine: value as PaperTemplatePatch['engine'] })}><SelectTrigger id="pte-engine"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="xelatex">{tr('XeLaTeX（中文常用）', 'XeLaTeX (CJK / Unicode)')}</SelectItem><SelectItem value="pdflatex">pdfLaTeX</SelectItem></SelectContent></Select></div>
        </div>}
        {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button><Button type="submit" disabled={busy || !form.name.trim()}>{busy && <Loader2 className="animate-spin" aria-hidden />}{busy ? tr('保存中…', 'Saving…') : tr('保存', 'Save')}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

/** 替换版本（仅 origin=upload）：tid 不变、版本自增、verify 重置；失败完整回滚。 */
function ReplaceTemplate({ t, onClose, onSaved }: { t: ManagedPaperTemplate; onClose(): void; onSaved(row: ManagedPaperTemplate): void }) {
  const { tr } = useI18n()
  const [file, setFile] = useState<File | null>(null)
  const [meta, setMeta] = useState<PaperTemplateReplaceMeta>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latex = t.format === 'latex'
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const row = await paperTemplatesApi.replaceFile(t, file!, latex ? meta : undefined)
      onSaved(row); onClose()
    } catch (e) { setError(e instanceof Error ? e.message : tr('替换失败，请重试', 'Replace failed. Please try again.')) }
    finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose() }}>
    <DialogContent className="sm:max-w-xl" data-testid="paper-template-replace">
      <DialogHeader><DialogTitle>{tr(`替换「${t.name}」为新版本`, `Replace "${t.name}"`)}</DialogTitle>
        <DialogDescription>{tr(`当前第 ${t.version ?? 1} 版。替换后模板 id 不变、版本号 +1，验收状态重置；已创建的项目保留原内容不受影响。`, `Currently v${t.version ?? 1}. Replacing increments the version and resets verification without affecting existing papers.`)}</DialogDescription></DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="grid gap-4">
        <div className="grid gap-1"><Label htmlFor="ptr-file">{latex ? tr('新版本 LaTeX 工程（.zip）', 'New LaTeX Archive (.zip)') : tr('新版本 Word 模板（.docx）', 'New Word Template (.docx)')}</Label>
          <Input id="ptr-file" type="file" required accept={latex ? '.zip' : '.docx'} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <p className="text-xs text-fg-muted">{tr('替换成功后平台会自动重新验收并更新首页预览。', 'After replacement, the server re-verifies the template and updates the cover preview.')}</p></div>
        {latex && <div className="grid gap-3 rounded-md border border-border p-3">
          <div className="grid gap-1"><Label htmlFor="ptr-main">{tr('主文件路径', 'Main .tex File')}</Label><Input id="ptr-main" maxLength={240} value={meta.main ?? ''} onChange={(e) => setMeta((m) => ({ ...m, main: e.target.value }))} placeholder={tr(`留空沿用当前 ${t.main || 'main.tex'}`, `Blank keeps ${t.main || 'main.tex'}`)} /><p className="text-xs text-fg-muted">{tr('留空沿用当前主文件；填写后按新包内容校验。', 'Leave blank to keep current main file; if set, verified against the new archive.')}</p></div>
          <div className="grid gap-1"><Label htmlFor="ptr-engine">{tr('编译引擎', 'TeX Engine')}</Label>
            <Select value={meta.engine ?? ''} onValueChange={(value) => setMeta((m) => ({ ...m, engine: value as PaperTemplateReplaceMeta['engine'] }))}>
              <SelectTrigger id="ptr-engine"><SelectValue placeholder={tr('沿用当前引擎', 'Keep current engine')} /></SelectTrigger>
              <SelectContent><SelectItem value="xelatex">{tr('XeLaTeX（中文常用）', 'XeLaTeX (CJK / Unicode)')}</SelectItem><SelectItem value="pdflatex">pdfLaTeX</SelectItem></SelectContent>
            </Select></div>
        </div>}
        {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button><Button type="submit" disabled={busy || !file}>{busy && <Loader2 className="animate-spin" aria-hidden />}{busy ? tr('替换中…', 'Replacing…') : tr('替换版本', 'Replace Version')}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

/** 详情预览：大图 + 元信息 + 验收失败原因与日志尾部。 */
function DetailDialog({ t, onClose, onPreview }: { t: ManagedPaperTemplate; onClose(): void; onPreview(t: ManagedPaperTemplate): void }) {
  const { tr } = useI18n()
  const [broken, setBroken] = useState<string | null>(null)
  const url = thumbUrl(t)
  return <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
    <DialogContent className="sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid="paper-template-detail">
      <DialogHeader><DialogTitle>{t.name}</DialogTitle><DialogDescription>{[t.origin === 'builtin' ? tr('内置模板', 'Built-in Template') : tr(`管理员上传 · 第 ${t.version ?? 1} 版`, `Uploaded · v${t.version ?? 1}`), t.venue, t.year].filter(Boolean).join(' · ')}</DialogDescription></DialogHeader>
      <div className="grid gap-3">
        {t.thumb && broken !== url
          ? <img src={url} alt={tr(`${t.name} 首页预览`, `${t.name} preview`)} onError={() => setBroken(url)} className="max-h-96 w-full rounded-md border border-border object-contain" />
          : <div className="flex h-48 items-center justify-center rounded-md border border-dashed border-border-strong text-fg-muted" role="img" aria-label={tr('暂无预览图', 'No preview available')}><div className="grid justify-items-center gap-2 text-xs"><ImageOff className="size-6" aria-hidden />{t.format === 'latex' ? tr('通过「验证编译」后自动生成预览', 'Run "Verify Build" to generate preview') : tr('通过「生成预览」后自动生成', 'Run "Generate Preview" to render cover')}</div></div>}
        <dl className="grid gap-1 text-sm">
          {[[tr('格式', 'Format'), t.format === 'docx' ? 'Word' : 'LaTeX'], [tr('语言', 'Language'), t.language], [tr('类型', 'Type'), t.kind], [tr('说明', 'Description'), t.desc],
            [t.format === 'latex' ? tr('主文件', 'Main File') : null, t.format === 'latex' ? `${t.engine} · ${t.main}` : null]].filter((p) => p[0] && p[1]).map(([k, v]) => (
            <div key={k} className="grid grid-cols-[auto_1fr] gap-2"><dt className="text-fg-muted">{k}</dt><dd className="break-all text-fg">{v}</dd></div>
          ))}
        </dl>
        {t.verify_error && <div className="grid gap-1 rounded-md border border-danger-bg bg-danger-bg/40 p-3 text-sm" data-testid={`pt-detail-error-${t.format}-${t.id}`}>
          <p className="font-medium text-danger-fg">{tr('验收未通过：', 'Verification failed: ')}{t.verify_error}</p>
          {t.verify_log_tail && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-sunken p-2 text-2xs text-fg-muted">{t.verify_log_tail}</pre>}
        </div>}
        {!t.thumb && t.enabled && <Button variant="outline" size="sm" onClick={() => onPreview(t)}>
          {t.format === 'latex' ? tr('验证编译并生成预览', 'Verify Build & Generate Preview') : tr('生成预览', 'Generate Preview')}
        </Button>}
      </div>
      <DialogFooter><Button variant="outline" onClick={onClose}>{tr('关闭', 'Close')}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

export function PaperTemplatesPanel({ mobile = false }: { mobile?: boolean }) {
  const { tr } = useI18n()
  const authOff = useStudio((s) => s.authStatus === 'off')
  const [items, setItems] = useState<ManagedPaperTemplate[]>([])
  const [autoAccept, setAutoAccept] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [showRemoved, setShowRemoved] = useState(false)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<ManagedPaperTemplate | null>(null)
  const [editing, setEditing] = useState<ManagedPaperTemplate | null>(null)
  const [replacing, setReplacing] = useState<ManagedPaperTemplate | null>(null)
  // 详情弹窗只存 {format,id} 标识：行内验收/轮询更新 items 后，弹窗按标识实时派生当前行（快照不陈旧）
  const [detail, setDetail] = useState<{ format: ManagedPaperTemplate['format']; id: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState<string | null>(null)
  const mergeRow = useCallback((row: ManagedPaperTemplate) => {
    setItems((list) => list.map((old) => old.id === row.id && old.format === row.format ? row : old))
  }, [])
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { const r = await paperTemplatesApi.list(); setItems(r.items); setAutoAccept(r.auto_accept) }
    catch (e) { setError(e instanceof Error ? e.message : staticTr('模板库加载失败', 'Failed to load templates', getLocale())) }
    finally { setLoading(false) }
  }, [])
  /** 静默刷新（自动验收轮询用，不闪 loading 骨架） */
  const refresh = useCallback(async () => {
    try { const r = await paperTemplatesApi.list(); setItems(r.items); setAutoAccept(r.auto_accept) } catch { /* 轮询失败静默 */ }
  }, [])
  useEffect(() => { if (!authOff) void load() }, [authOff, load])
  // 自动验收进行中（存在未验证模板）每 5s 轮询，状态与缩略图落地即停
  const pendingVerify = autoAccept && items.some((t) => t.enabled && t.verify !== 'verified')
  useEffect(() => {
    if (!pendingVerify) return
    const timer = window.setInterval(() => { void refresh() }, 5000)
    return () => window.clearInterval(timer)
  }, [pendingVerify, refresh])
  useEffect(() => {
    if (!pendingVerify) return
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 进入待验收态立即刷一次
  }, [pendingVerify])
  async function change(t: ManagedPaperTemplate, restore: boolean) {
    setBusy(true); setError('')
    try {
      const row = await (restore ? paperTemplatesApi.restore(t) : paperTemplatesApi.remove(t))
      mergeRow(row); setRemoving(null)
    } catch (e) { setError(e instanceof Error ? e.message : tr('操作失败，请重试', 'Operation failed. Please try again.')) }
    finally { setBusy(false) }
  }
  /** 验证编译：真实跑一遍 latexmk；成功后行内状态、缩略图与新建入口徽章同步。 */
  async function verify(t: ManagedPaperTemplate) {
    const key = `${t.format}-${t.id}`
    setVerifying(key); setError('')
    try {
      const r = await paperTemplatesApi.verify(t)
      mergeRow({ ...t, verify: r.verify, verify_error: r.verify_error, verified_at: r.verified_at, thumb: r.thumb })
    } catch (e) { setError(e instanceof Error ? e.message : tr('验证失败，请重试', 'Verification failed. Please try again.')) }
    finally { setVerifying(null) }
  }
  /** Word 生成预览：ONLYOFFICE 转换验收（失败原因后端已持久化，行内展示）。 */
  async function preview(t: ManagedPaperTemplate) {
    const key = `${t.format}-${t.id}`
    setPreviewing(key); setError('')
    try {
      const r = await paperTemplatesApi.preview(t)
      mergeRow({ ...t, verify: r.verify, verify_error: r.verify_error, verified_at: r.verified_at, thumb: r.thumb })
      if (r.status === 'error') setDetail(r)
    } catch (e) { setError(e instanceof Error ? e.message : tr('生成预览失败，请重试', 'Preview generation failed. Please try again.')) }
    finally { setPreviewing(null) }
  }
  const q = query.trim().toLowerCase()
  const shown = items.filter((t) => (showRemoved || t.enabled) && (!q || [t.name, t.venue, t.desc].some((x) => x?.toLowerCase().includes(q))))
  const detailRow = detail ? items.find((t) => t.format === detail.format && t.id === detail.id) ?? null : null
  if (authOff) return <p role="status" className="rounded-md border border-border p-4 text-sm text-fg-muted" data-testid="paper-template-auth-off">{tr('请先启用账号系统并使用平台管理员登录，再管理论文模板。', 'Enable authentication and sign in as an administrator to manage paper templates.')}</p>
  return <section className="grid gap-4" data-testid="paper-templates-panel" aria-label={tr('论文模板库', 'Paper Template Library')}>
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-44 flex-1"><Search aria-hidden className="absolute left-2.5 top-2 size-4 text-fg-muted" /><Input aria-label={tr('搜索模板', 'Search templates')} className="pl-8" placeholder={tr('搜索名称或投稿目标…', 'Search name or venue…')} value={query} onChange={(e) => setQuery(e.target.value)} /></div>
      <label className="flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />{tr('显示已移除', 'Show removed')}</label>
      <Button onClick={() => setAdding(true)}><Plus aria-hidden />{tr('添加模板', 'Add Template')}</Button>
    </div>
    {error && <div role="alert" className="flex items-center gap-2 text-sm text-danger-fg">{error}<Button variant="outline" size="sm" onClick={() => void load()}>{tr('重试', 'Retry')}</Button></div>}
    {mobile ? (
      <ul className="grid gap-cards-m" data-testid="paper-templates-mobile" data-variant="mobile">
        {shown.map((t) => (
          <li key={`${t.format}-${t.id}`} className="grid gap-group-m rounded-md border border-border bg-panel p-card-m" data-testid={`pt-row-${t.format}-${t.id}`}>
            <div className="flex min-w-0 items-center gap-2">
              <TemplateThumb t={t} className="h-14 w-10" />
              <div className="min-w-0 grid gap-0.5">
                <span className="truncate font-medium text-fg-strong">{t.name}</span>
                <span className="text-xs text-fg-muted">{t.format === 'docx' ? 'Word' : 'LaTeX'} · {t.origin === 'builtin' ? tr('内置', 'Built-in') : tr(`上传 · 第 ${t.version ?? 1} 版`, `Uploaded · v${t.version ?? 1}`)} · {t.enabled ? tr('可使用', 'Available') : tr('已移除', 'Removed')}</span>
              </div>
              <Badge tone={t.verify === 'verified' ? 'ok' : 'warn'} className="ml-auto">{t.format === 'latex'
                ? (t.verify === 'verified' ? tr('已验证编译', 'Verified') : tr('编译待验证', 'Unverified'))
                : (t.verify === 'verified' ? (t.thumb ? tr('已生成预览', 'Preview Ready') : tr('可使用', 'Available')) : tr('未生成预览', 'No Preview'))}</Badge>
            </div>
            <div className="flex flex-wrap gap-2 [&>button]:flex-1">
              {t.enabled && t.format === 'latex' && t.verify !== 'verified' && (
                <Button size="lg" variant="outline" disabled={verifying !== null} onClick={() => void verify(t)}>{verifying === `${t.format}-${t.id}` ? tr('验证中…', 'Verifying…') : tr('验证编译', 'Verify Build')}</Button>
              )}
              {t.enabled && t.format === 'docx' && t.verify !== 'verified' && (
                <Button size="lg" variant="outline" disabled={previewing !== null} onClick={() => void preview(t)}>{previewing === `${t.format}-${t.id}` ? tr('生成中…', 'Rendering…') : tr('生成预览', 'Generate Preview')}</Button>
              )}
              <Button size="lg" variant="outline" onClick={() => setDetail(t)}>{tr('详情', 'Details')}</Button>
              <Button size="lg" variant="outline" onClick={() => setEditing(t)}>{tr('编辑', 'Edit')}</Button>
              {t.enabled && t.origin === 'upload' && <Button size="lg" variant="outline" onClick={() => setReplacing(t)}>{tr('替换', 'Replace')}</Button>}
              {t.enabled ? <Button size="lg" variant="ghost" disabled={busy} onClick={() => setRemoving(t)}><Trash2 aria-hidden />{tr('移除', 'Remove')}</Button> : <Button size="lg" variant="outline" disabled={busy} onClick={() => void change(t, true)}><RotateCcw aria-hidden />{tr('恢复', 'Restore')}</Button>}
            </div>
          </li>
        ))}
      </ul>
    ) : (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-sm" aria-label={tr('论文模板列表', 'Paper templates table')}><thead className="bg-sunken text-xs text-fg-muted"><tr><th className="px-4 py-3 font-medium">{tr('名称', 'Name')}</th><th className="px-4 py-3 font-medium">{tr('格式', 'Format')}</th><th className="px-4 py-3 font-medium">{tr('来源 / 状态', 'Source / Status')}</th><th className="px-4 py-3 text-right font-medium">{tr('操作', 'Actions')}</th></tr></thead>
        <tbody className="divide-y divide-border">{shown.map((t) => <tr key={`${t.format}-${t.id}`} data-testid={`pt-row-${t.format}-${t.id}`}>
          <td className="max-w-md px-4 py-3"><div className="flex items-center gap-2 font-medium text-fg-strong"><TemplateThumb t={t} />{t.name}</div><p className="mt-1 text-xs text-fg-muted">{t.desc || t.venue || '—'}</p>{t.format === 'latex' && <p className="mt-1 break-all text-xs text-fg-muted">{t.engine} · {t.main}</p>}</td>
          <td className="whitespace-nowrap px-4 py-3">{t.format === 'docx' ? 'Word' : 'LaTeX'}</td><td className="whitespace-nowrap px-4 py-3 text-xs text-fg-muted">{t.origin === 'builtin' ? tr('内置', 'Built-in') : tr(`上传 · 第 ${t.version ?? 1} 版`, `Uploaded · v${t.version ?? 1}`)}<br /><span className={t.enabled ? 'text-success-fg' : ''}>{t.enabled ? tr('可使用', 'Available') : tr('已移除', 'Removed')}</span>{t.enabled && t.verify !== 'verified' && <span className="block">{t.format === 'latex' ? tr('编译待验证', 'Unverified') : tr('未生成预览', 'No Preview')}</span>}{t.enabled && t.verify !== 'verified' && t.verify_error && <span className="mt-0.5 block max-w-52 whitespace-normal text-danger-fg" data-testid={`pt-verify-error-${t.format}-${t.id}`}>{t.verify_error}</span>}</td>
          <td className="px-4 py-3 text-right"><div className="flex items-center justify-end gap-1">
            {t.enabled && t.format === 'latex' && t.verify !== 'verified' && (
              <Button size="sm" variant="outline" aria-label={tr(`验证编译 ${t.name}`, `Verify build ${t.name}`)} disabled={verifying !== null} onClick={() => void verify(t)} data-testid={`pt-verify-${t.format}-${t.id}`}>
                {verifying === `${t.format}-${t.id}` ? tr('验证中…', 'Verifying…') : tr('验证编译', 'Verify Build')}
              </Button>
            )}
            {t.enabled && t.format === 'docx' && t.verify !== 'verified' && (
              <Button size="sm" variant="outline" aria-label={tr(`生成预览 ${t.name}`, `Generate preview ${t.name}`)} disabled={previewing !== null} onClick={() => void preview(t)} data-testid={`pt-preview-${t.format}-${t.id}`}>
                {previewing === `${t.format}-${t.id}` ? tr('生成中…', 'Rendering…') : tr('生成预览', 'Generate Preview')}
              </Button>
            )}
            {t.enabled && <Button size="sm" variant="ghost" aria-label={tr(`详情 ${t.name}`, `Details ${t.name}`)} onClick={() => setDetail(t)} data-testid={`pt-detail-${t.format}-${t.id}`}><Eye aria-hidden />{tr('详情', 'Details')}</Button>}
            {t.enabled && <Button size="sm" variant="ghost" aria-label={tr(`编辑 ${t.name}`, `Edit ${t.name}`)} onClick={() => setEditing(t)} data-testid={`pt-edit-${t.format}-${t.id}`}><Pencil aria-hidden />{tr('编辑', 'Edit')}</Button>}
            {t.enabled && t.origin === 'upload' && <Button size="sm" variant="ghost" aria-label={tr(`替换版本 ${t.name}`, `Replace ${t.name}`)} onClick={() => setReplacing(t)} data-testid={`pt-replace-${t.format}-${t.id}`}><Upload aria-hidden />{tr('替换', 'Replace')}</Button>}
            {t.enabled ? <Button size="sm" variant="ghost" aria-label={tr(`移除 ${t.name}`, `Remove ${t.name}`)} disabled={busy} onClick={() => setRemoving(t)}><Trash2 aria-hidden />{tr('移除', 'Remove')}</Button> : <Button size="sm" variant="outline" aria-label={tr(`恢复 ${t.name}`, `Restore ${t.name}`)} disabled={busy} onClick={() => void change(t, true)}><RotateCcw aria-hidden />{tr('恢复', 'Restore')}</Button>}
          </div></td>
        </tr>)}</tbody></table>
      {!shown.length && <p className="p-8 text-center text-sm text-fg-muted" role="status">{loading ? tr('正在加载模板…', 'Loading templates…') : q ? tr('没有符合条件的模板', 'No matching templates') : tr('还没有模板，点击「添加模板」开始。', 'No templates yet. Click "Add Template" to begin.')}</p>}
    </div>
    )}
    <p className="text-xs text-fg-muted">{tr(`${items.filter((t) => t.enabled).length} 个可用模板 · 移除只影响新建入口，已创建的项目保留完整内容。`, `${items.filter((t) => t.enabled).length} active templates · Removing only hides them from creation dialogs; existing papers remain intact.`)}</p>
    {adding && <UploadTemplate onClose={() => setAdding(false)} onAdded={load} />}
    {editing && <EditTemplate t={editing} onClose={() => setEditing(null)} onSaved={mergeRow} />}
    {replacing && <ReplaceTemplate t={replacing} onClose={() => setReplacing(null)} onSaved={mergeRow} />}
    {detailRow && <DetailDialog t={detailRow} onClose={() => setDetail(null)} onPreview={(t) => t.format === 'latex' ? void verify(t) : void preview(t)} />}
    <Dialog open={!!removing} onOpenChange={(v) => { if (!v && !busy) setRemoving(null) }}><DialogContent>
      <DialogHeader><DialogTitle>{tr(`移除模板「${removing?.name}」？`, `Remove Template "${removing?.name}"?`)}</DialogTitle><DialogDescription>{tr('成员将无法再使用此模板新建项目。已有项目不受影响；你可以在“显示已移除”中恢复。', 'Members will no longer see this template when creating new projects. Existing papers are unaffected and you can restore it via "Show removed".')}</DialogDescription></DialogHeader>
      {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setRemoving(null)}>{tr('取消', 'Cancel')}</Button><Button disabled={busy} onClick={() => { if (removing) void change(removing, false) }}>{busy ? tr('移除中…', 'Removing…') : tr('确认移除', 'Confirm Remove')}</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>
}
