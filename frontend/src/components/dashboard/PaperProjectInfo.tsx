import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type { ProjectSummary } from '@/lib/types'
import { useStudio } from '@/store'
import { PAPER_STAGES, paperStage, stageLabel } from './paperProjects'

export function PaperProjectInfo({ row, onClose }: { row: ProjectSummary; onClose(): void }) {
  const { locale, tr } = useI18n()
  const [title, setTitle] = useState(row.title)
  const [venue, setVenue] = useState(row.submission?.venue ?? '')
  const [deadline, setDeadline] = useState(row.submission?.deadline ?? '')
  const [field, setField] = useState(row.submission?.field ?? '')
  const [rank, setRank] = useState(row.submission?.rank ?? '')
  const [stage, setStage] = useState(paperStage(row))
  const [keywords, setKeywords] = useState(row.submission?.keywords ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useStudio((s) => s.loadDashboard)
  return <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose() }}>
    <DialogContent data-testid="paper-project-info" className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>{tr('项目信息', 'Paper Info')}</DialogTitle><DialogDescription>{tr('记录论文阶段、标签和投稿计划。', 'Track writing stage, tags, and submission details.')}</DialogDescription></DialogHeader>
      <form onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setError('')
        try {
          await api.saveSettings(row.id, { title: title.trim(), submission: { ...row.submission, venue: venue.trim(), field: field.trim(), rank: rank.trim(), deadline, stage: stage === paperStage(row) ? row.submission?.stage ?? '' : stage === 'unset' ? '' : stage, keywords: keywords.trim() } })
          await load(); onClose()
        } catch (e) { setError(e instanceof Error ? e.message : tr('保存失败，请重试', 'Failed to save, please try again')) }
        finally { setBusy(false) }
      }} className="space-y-4">
        <div className="space-y-1"><Label htmlFor="paper-info-title">{tr('项目名称', 'Paper Title')}</Label><Input id="paper-info-title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label htmlFor="paper-info-stage">{tr('写作阶段', 'Stage')}</Label><select id="paper-info-stage" className="h-9 w-full rounded-md border border-border bg-panel px-2 text-sm" value={stage} onChange={(e) => setStage(e.target.value as typeof stage)}>{PAPER_STAGES.map((s) => <option key={s.id} value={s.id}>{stageLabel(s.id, locale)}</option>)}</select></div>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label htmlFor="paper-info-deadline">{tr('投稿截止', 'Deadline')}</Label>
              {deadline && <button type="button" className="text-xs text-fg-muted hover:text-fg" onClick={() => setDeadline('')}>{tr('清除', 'Clear')}</button>}
            </div>
            <Input id="paper-info-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1"><Label htmlFor="paper-info-venue">{tr('投稿目标', 'Venue')}</Label><Input id="paper-info-venue" maxLength={200} placeholder={tr('期刊或会议名称', 'Journal or conference name')} value={venue} onChange={(e) => setVenue(e.target.value)} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label htmlFor="paper-info-field">{tr('学科领域', 'Field')}</Label><Input id="paper-info-field" maxLength={200} value={field} onChange={(e) => setField(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="paper-info-rank">{tr('等级分区', 'Rank')}</Label><Input id="paper-info-rank" maxLength={200} value={rank} onChange={(e) => setRank(e.target.value)} /></div>
        </div>
        <div className="space-y-1"><Label htmlFor="paper-info-tags">{tr('标签', 'Tags')}</Label><Input id="paper-info-tags" maxLength={200} placeholder={tr('如：自然语言处理，毕业论文', 'e.g., NLP, Thesis')} value={keywords} onChange={(e) => setKeywords(e.target.value)} /><p className="text-xs text-fg-muted">{tr('多个标签用逗号分隔。', 'Separate multiple tags with commas.')}</p></div>
        {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button><Button type="submit" disabled={busy || !title.trim()}>{busy ? tr('保存中…', 'Saving…') : tr('保存', 'Save')}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
