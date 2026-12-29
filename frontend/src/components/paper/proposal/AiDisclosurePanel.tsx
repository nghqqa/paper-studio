import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Download, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  type AiDisclosureResponse,
  type DisclosureFormat,
  type DisclosureTemplate,
  type PaperProposal,
  paperProposalApi,
} from '@/lib/api/paperProposals'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { errText } from './anchorUtils'

const DISCLOSURE_TEMPLATE_OPTIONS: ReadonlyArray<{ id: DisclosureTemplate; zh: string; en: string }> = [
  { id: 'generic', zh: '通用中英双语（默认）', en: 'Generic (Default)' },
  { id: 'ieee', zh: 'IEEE（Acknowledgments / Methodology）', en: 'IEEE Policy' },
  { id: 'acm', zh: 'ACM（Policy on Authorship）', en: 'ACM Policy on Authorship' },
  { id: 'elsevier', zh: 'Elsevier（Declaration of Generative AI）', en: 'Elsevier Declaration' },
  { id: 'springer', zh: 'Springer Nature（AI Policy）', en: 'Springer Nature Policy' },
  { id: 'neurips', zh: 'NeurIPS（Checklist LLM Q&A）', en: 'NeurIPS Checklist' },
  { id: 'cn_thesis', zh: '中文学位论文《人工智能辅助说明》', en: 'Chinese Thesis Statement' },
]

export function AiDisclosurePanel({
  pid,
  open,
  proposals,
  onClose,
  onError,
}: {
  pid: string
  open: boolean
  proposals: PaperProposal[] | null
  onClose: () => void
  onError: (msg: string) => void
}) {
  const { tr, locale } = useI18n()
  const [disclosureLang, setDisclosureLang] = useState<'zh' | 'en'>(() => (locale === 'en' ? 'en' : 'zh'))
  const [disclosureFmt, setDisclosureFmt] = useState<DisclosureFormat>('markdown')
  const [disclosureTemplate, setDisclosureTemplate] = useState<DisclosureTemplate>('generic')
  const [disclosure, setDisclosure] = useState<AiDisclosureResponse | null>(null)
  const [disclosureBusy, setDisclosureBusy] = useState(false)
  const [disclosureCopied, setDisclosureCopied] = useState(false)
  const reqSeqRef = useRef(0)

  const loadDisclosure = useCallback(
    async (lang: 'zh' | 'en', fmt: DisclosureFormat, template: DisclosureTemplate) => {
      const seq = ++reqSeqRef.current
      setDisclosureBusy(true)
      try {
        const r = await paperProposalApi.disclosure(pid, { lang, format: fmt, template })
        if (reqSeqRef.current !== seq) return
        setDisclosure(r)
      } catch (e) {
        if (reqSeqRef.current !== seq) return
        onError(errText(e))
      } finally {
        if (reqSeqRef.current === seq) setDisclosureBusy(false)
      }
    },
    [pid, onError],
  )

  useEffect(() => {
    if (open) {
      void loadDisclosure(disclosureLang, disclosureFmt, disclosureTemplate)
    }
  }, [open, disclosureLang, disclosureFmt, disclosureTemplate, loadDisclosure, proposals])

  const triggerDownload = (content: string, filename: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  const downloadAiCardJson = useCallback(async () => {
    try {
      const r =
        disclosure?.format === 'ai_card_json' && disclosure.template === disclosureTemplate
          ? disclosure
          : await paperProposalApi.disclosure(pid, {
              lang: disclosureLang,
              format: 'ai_card_json',
              template: disclosureTemplate,
            })
      triggerDownload(r.content, r.filename, 'application/json;charset=utf-8')
    } catch (e) {
      onError(errText(e))
    }
  }, [disclosure, disclosureLang, disclosureTemplate, onError, pid])

  if (!open) return null

  return (
    <div className="shrink-0 border-b border-line bg-sunken/40 p-2.5 text-xs" data-testid="ai-disclosure-panel">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-fg-strong">{tr('AI 使用披露声明', 'AI Usage Disclosure')}</span>
        <div className="inline-flex rounded border border-line bg-panel p-0.5">
          {(['zh', 'en'] as const).map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setDisclosureLang(l)}
              className={cn('rounded px-1.5 py-0.5 text-2xs', disclosureLang === l ? 'bg-primary text-primary-fg' : 'text-fg-muted hover:text-fg')}
              data-testid={`ai-disclosure-lang-${l}`}
            >
              {l === 'zh' ? '中文' : 'English'}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded border border-line bg-panel p-0.5">
          {(['markdown', 'latex', 'ai_card_json'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setDisclosureFmt(f)}
              className={cn('rounded px-1.5 py-0.5 text-2xs', disclosureFmt === f ? 'bg-primary text-primary-fg' : 'text-fg-muted hover:text-fg')}
              data-testid={`ai-disclosure-fmt-${f}`}
            >
              {f === 'markdown' ? 'Markdown' : f === 'latex' ? 'LaTeX' : 'AI Card'}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ml-auto rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"
          onClick={onClose}
          aria-label={tr('关闭 AI 披露声明', 'Close AI disclosure')}
        >
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <label htmlFor="ai-disclosure-template-select" className="shrink-0 text-2xs text-fg-muted">
          {tr('出版商模板', 'Template')}
        </label>
        <select
          id="ai-disclosure-template-select"
          value={disclosureTemplate}
          onChange={(e) => setDisclosureTemplate(e.target.value as DisclosureTemplate)}
          className="min-w-0 flex-1 rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-fg"
          data-testid="ai-disclosure-template"
        >
          {DISCLOSURE_TEMPLATE_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {tr(opt.zh, opt.en)}
            </option>
          ))}
        </select>
      </div>
      {disclosureBusy && !disclosure && <div className="mt-2 text-2xs text-fg-muted">{tr('汇总提案台账中…', 'Summarizing proposal log…')}</div>}
      {disclosure && (
        <>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-2xs text-fg-muted">
            <span className="rounded border border-line bg-panel px-1.5 py-0.5">
              {tr(`已采纳 ${disclosure.summary.applied_count}/${disclosure.summary.total_proposals}`, `Applied ${disclosure.summary.applied_count}/${disclosure.summary.total_proposals}`)}
            </span>
            <span className="rounded border border-line bg-panel px-1.5 py-0.5">
              {tr(`人工改写 ${disclosure.summary.human_edited_count}`, `Human edited ${disclosure.summary.human_edited_count}`)}
            </span>
            <span className="rounded border border-line bg-panel px-1.5 py-0.5">
              {tr(`保护项复核 ${disclosure.summary.protected_applied_count}`, `Protected reviewed ${disclosure.summary.protected_applied_count}`)}
            </span>
          </div>
          <pre
            className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded border border-line bg-panel p-2 font-mono text-2xs leading-4 text-fg"
            data-testid="ai-disclosure-content"
          >
            {disclosure.content}
          </pre>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(disclosure.content)
                setDisclosureCopied(true)
                setTimeout(() => setDisclosureCopied(false), 1800)
              }}
              data-testid="ai-disclosure-copy"
            >
              <Copy aria-hidden className="size-3" /> {disclosureCopied ? tr('已复制', 'Copied') : tr('复制声明', 'Copy Statement')}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                triggerDownload(
                  disclosure.content,
                  disclosure.filename,
                  disclosure.format === 'ai_card_json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8',
                )
              }
              data-testid="ai-disclosure-download"
            >
              <Download aria-hidden className="size-3" /> {tr(`下载 ${disclosure.filename}`, `Download ${disclosure.filename}`)}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void downloadAiCardJson()}
              data-testid="ai-disclosure-download-json"
            >
              <Download aria-hidden className="size-3" /> {tr('导出 AI Card (.json)', 'Export AI Card (.json)')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
