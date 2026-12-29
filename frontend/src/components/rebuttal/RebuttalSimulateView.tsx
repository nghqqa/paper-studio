import { useMemo, useState } from 'react'
import { AlertTriangle, CheckSquare, Loader2, Sparkles, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { latexApi } from '@/lib/api/latex'
import { rebuttalApi, type SimulatedReviewResult } from '@/lib/api/rebuttal'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStudio } from '@/store'
import { FIELD_CLS, msgOf } from './rebuttalHelpers'

const FOCUS_OPTIONS: ReadonlyArray<{ id: string; zh: string; en: string }> = [
  { id: '创新性与贡献', zh: '创新性', en: 'Novelty' },
  { id: '方法严谨性', zh: '方法严谨性', en: 'Methodology' },
  { id: '实验与对比评估', zh: '实验评估', en: 'Experiments' },
  { id: '写作规范与清晰度', zh: '写作与规范', en: 'Writing' },
  { id: '可复现性与伦理合规', zh: '可复现/合规', en: 'Reproducibility' },
]

function readinessBadge(readiness: SimulatedReviewResult['overall_readiness'], tr: (zh: string, en: string) => string) {
  if (readiness === 'ready') {
    return <span className="rounded bg-ok/10 px-1.5 py-0.5 text-2xs text-ok">{tr('基本可投', 'Ready')}</span>
  }
  if (readiness === 'major_revision') {
    return <span className="rounded bg-danger/10 px-1.5 py-0.5 text-2xs text-danger">{tr('建议大修', 'Major Revision')}</span>
  }
  return <span className="rounded bg-warning/10 px-1.5 py-0.5 text-2xs text-warning">{tr('建议小修', 'Minor Revision')}</span>
}

export function RebuttalSimulateView({
  pid,
  canEdit,
  mode,
  activeFile,
  onImportedToRebuttal,
}: {
  pid: string
  canEdit: boolean
  mode: 'latex' | 'word'
  activeFile: string | null
  onImportedToRebuttal: () => Promise<void> | void
}) {
  const { tr } = useI18n()
  const aiDisabledByOrg = useStudio((s) => s.aiDisabledByOrg)
  const defaultVenue = useStudio((s) => s.project?.settings?.submission?.venue ?? '')
  const [venue, setVenue] = useState(defaultVenue)
  const [focus, setFocus] = useState<string[]>(['创新性与贡献', '方法严谨性', '实验与对比评估'])
  const [running, setRunning] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState<SimulatedReviewResult | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())

  const selectableItems = useMemo(() => {
    if (!result) return []
    const out: Array<{ key: string; severity: 'major' | 'minor' | 'question'; section: string; text: string; fix: string }> = []
    result.weaknesses.forEach((w, idx) => {
      out.push({ key: `w-${idx}`, severity: w.severity, section: w.section, text: w.comment, fix: w.actionable_fix })
    })
    result.questions.forEach((q, idx) => {
      out.push({ key: `q-${idx}`, severity: 'question', section: 'Questions', text: q, fix: '' })
    })
    return out
  }, [result])

  const toggleFocus = (id: string) => {
    setFocus((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const runSimulation = async () => {
    if (!canEdit || aiDisabledByOrg || running) return
    setRunning(true)
    setError('')
    setNotice('')
    try {
      const r = await rebuttalApi.simulateReview(pid, {
        venue: venue.trim(),
        focus,
        max_chars: 16000,
      })
      setResult(r)
      setSelectedKeys(new Set(r.weaknesses.map((_, i) => `w-${i}`)))
    } catch (e) {
      setError(msgOf(e))
    } finally {
      setRunning(false)
    }
  }

  const picked = selectableItems.filter((it) => selectedKeys.has(it.key))

  const importToRebuttal = async () => {
    if (!canEdit || !picked.length || importing) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      const lines = ['Simulated Reviewer']
      picked.forEach((it, idx) => {
        const tag = it.severity === 'major' ? 'Major' : 'Minor'
        const fixLine = it.fix ? `\n建议修改方向：${it.fix}` : ''
        lines.push(`${tag} Comment ${idx + 1}: [模拟预演][${it.section}] ${it.text}${fixLine}`)
      })
      await rebuttalApi.parse(pid, lines.join('\n\n'), 'append')
      setNotice(tr(`已将 ${picked.length} 条模拟意见导入回复信列表（带 [模拟预演] 标签）。`, `Imported ${picked.length} simulated comments into Rebuttal.`))
      await onImportedToRebuttal()
    } catch (e) {
      setError(msgOf(e))
    } finally {
      setImporting(false)
    }
  }

  const importToIssues = async () => {
    if (!canEdit || mode !== 'latex' || !picked.length || importing) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      for (const it of picked) {
        const msg = `[模拟预演][${it.severity === 'major' ? 'Major' : it.severity === 'minor' ? 'Minor' : 'Question'}][${it.section}] ${it.text}${it.fix ? ` · 建议：${it.fix}` : ''}`
        await latexApi.addIssue(pid, { message: msg, file: activeFile })
      }
      setNotice(tr(`已将 ${picked.length} 条模拟意见导入 LaTeX 待办 Issues。`, `Imported ${picked.length} simulated items into LaTeX Issues.`))
    } catch (e) {
      setError(msgOf(e))
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="space-y-2" data-testid="rebuttal-simulate-view">
      <div className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-2xs text-warning">
        <span className="inline-flex items-center gap-1 font-medium">
          <AlertTriangle aria-hidden className="size-3" />
          {tr('投稿前模拟审稿（预演）', 'Pre-submission Simulated Peer Review')}
        </span>
        <p className="mt-0.5 text-fg-muted">
          {tr('由 AI 按审稿视角生成的预演意见（simulated: true），绝不等同于真实同行评审；导入后会显式打标 [模拟预演]。', 'AI-generated dry-run feedback (simulated: true), never real peer review. Imported items are explicitly tagged [模拟预演].')}
        </p>
      </div>

      <div className="space-y-1.5 rounded-md border border-line p-2">
        <label className="block text-2xs text-fg-muted" htmlFor="sim-venue-input">
          {tr('目标期刊 / 会议', 'Target Venue')}
        </label>
        <input
          id="sim-venue-input"
          className={FIELD_CLS}
          value={venue}
          onChange={(e) => setVenue(e.target.value)}
          placeholder={tr('如 NeurIPS 2026 / IEEE TPAMI / 中文信息学报', 'e.g. NeurIPS 2026 / IEEE TPAMI')}
          disabled={!canEdit || running}
          data-testid="sim-venue-input"
        />
        <div className="flex flex-wrap gap-1 pt-0.5">
          {FOCUS_OPTIONS.map((opt) => {
            const active = focus.includes(opt.id)
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => toggleFocus(opt.id)}
                disabled={!canEdit || running}
                className={cn(
                  'rounded border px-1.5 py-0.5 text-2xs transition-colors',
                  active ? 'border-primary bg-primary-soft text-primary' : 'border-line bg-panel text-fg-muted hover:text-fg',
                )}
              >
                {tr(opt.zh, opt.en)}
              </button>
            )
          })}
        </div>
        <Button
          size="xs"
          variant="primary"
          disabled={!canEdit || aiDisabledByOrg || running}
          onClick={() => void runSimulation()}
          data-testid="sim-run-btn"
          title={aiDisabledByOrg ? tr('团队已禁用 AI 功能', 'AI disabled by org') : undefined}
        >
          {running ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <Sparkles aria-hidden className="size-3" />}
          {running ? tr('模拟审稿中…', 'Simulating review…') : tr('开始模拟审稿', 'Run Simulated Review')}
        </Button>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-danger/10 px-2 py-1.5 text-2xs text-danger" data-testid="sim-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-md bg-info-bg px-2 py-1.5 text-2xs text-info-fg" data-testid="sim-notice">
          {notice}
        </p>
      )}

      {result && (
        <div className="space-y-2 rounded-md border border-line bg-panel p-2" data-testid="sim-result">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
              {tr('[模拟预演]', '[Simulated]')}
            </span>
            {readinessBadge(result.overall_readiness, tr)}
            <span className="ml-auto text-2xs text-fg-muted">
              {tr(
                `节选 ${result.meta.excerpt_chars}/${result.meta.source_chars} 字${result.meta.preflight_included ? ' · 已含体检摘要' : ''}`,
                `${result.meta.excerpt_chars}/${result.meta.source_chars} chars${result.meta.preflight_included ? ' · incl. preflight' : ''}`,
              )}
            </span>
          </div>
          {result.summary && <p className="text-fg">{result.summary}</p>}
          {result.strengths.length > 0 && (
            <div>
              <p className="font-medium text-fg-muted">{tr('优点（Strengths）', 'Strengths')}</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-fg-muted">
                {result.strengths.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
          {selectableItems.length > 0 && (
            <div className="space-y-1">
              <p className="font-medium text-fg-muted">{tr('勾选需导入的意见与问题', 'Select items to import')}</p>
              {selectableItems.map((it) => {
                const checked = selectedKeys.has(it.key)
                return (
                  <button
                    key={it.key}
                    type="button"
                    onClick={() => toggleSelect(it.key)}
                    className="flex w-full items-start gap-1.5 rounded border border-line p-1.5 text-left hover:border-border-strong"
                    data-testid={`sim-item-${it.key}`}
                  >
                    {checked ? (
                      <CheckSquare aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    ) : (
                      <Square aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />
                    )}
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1">
                        <span
                          className={cn(
                            'rounded px-1 py-0.5 text-2xs',
                            it.severity === 'major'
                              ? 'bg-danger/10 text-danger'
                              : it.severity === 'minor'
                                ? 'bg-warning/10 text-warning'
                                : 'bg-sunken text-fg-muted',
                          )}
                        >
                          {it.severity === 'major' ? 'Major' : it.severity === 'minor' ? 'Minor' : 'Question'}
                        </span>
                        <span className="text-2xs text-fg-muted">{it.section}</span>
                      </span>
                      <span className="block text-fg">{it.text}</span>
                      {it.fix && <span className="block text-2xs text-fg-muted">{tr('建议：', 'Fix: ')}{it.fix}</span>}
                    </span>
                  </button>
                )
              })}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  size="xs"
                  variant="primary"
                  disabled={!canEdit || picked.length === 0 || importing}
                  onClick={() => void importToRebuttal()}
                  data-testid="sim-import-rebuttal"
                >
                  {tr(`导入为 Rebuttal 条目（${picked.length}）`, `Import to Rebuttal (${picked.length})`)}
                </Button>
                {mode === 'latex' && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canEdit || picked.length === 0 || importing}
                    onClick={() => void importToIssues()}
                    data-testid="sim-import-issues"
                  >
                    {tr(`导入为 LaTeX Issues（${picked.length}）`, `Import to LaTeX Issues (${picked.length})`)}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
