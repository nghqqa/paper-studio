import { useRef, useState } from 'react'
import { ArrowUpCircle, CheckCircle2, FileText, FileUp, KeyRound, Loader2, Search, Sparkles, Tag, Trash2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { latexApi } from '@/lib/api/latex'
import {
  type CitationVerifyItem,
  libraryApi,
  type LibraryEntry,
  type SourceCandidate,
} from '@/lib/api/library'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { LibraryPdfDialog } from './LibraryPdfDialog'
import { SOURCE_LABEL_FALLBACK, SOURCE_LABEL_FALLBACK_EN, errText } from './types'

export function EntryDetail({
  pid,
  entry,
  mode = 'index',
  canEdit,
  sourceLabels,
  onChanged,
  onNotice,
  onError,
  entries,
  verifyItem,
}: {
  pid: string
  entry: LibraryEntry
  mode?: 'bib' | 'index'
  canEdit: boolean
  sourceLabels: Record<string, string>
  onChanged: () => Promise<void> | void
  onNotice: (s: string) => void
  onError: (s: string) => void
  entries: LibraryEntry[]
  verifyItem?: CitationVerifyItem
}) {
  const { tr, locale } = useI18n()
  const [busy, setBusy] = useState(false)
  const [lookupResult, setLookupResult] = useState<{ candidates: SourceCandidate[]; upgradeMode?: boolean } | null>(null)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [lookupErr, setLookupErr] = useState('')
  const [mergeWith, setMergeWith] = useState('')
  const [fieldPicks, setFieldPicks] = useState<Record<string, 'survivor' | 'loser'>>({})
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  const [renamingKey, setRenamingKey] = useState(false)
  const [nextKey, setNextKey] = useState(entry.citation_key)
  const [tagDraft, setTagDraft] = useState('')
  const [notesDraft, setNotesDraft] = useState(entry.notes ?? '')
  const [metaDirty, setMetaDirty] = useState(false)
  const [applyingVerify, setApplyingVerify] = useState(false)
  const [pdfOpen, setPdfOpen] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const pdfInputRef = useRef<HTMLInputElement>(null)

  const readBibBaseSha = async (): Promise<string | null> => {
    const bibFile = mode === 'bib' ? entry.bib_files?.[0] : undefined
    if (!bibFile) return null
    try {
      const f = await latexApi.read(pid, bibFile)
      return f.sha
    } catch {
      return null
    }
  }

  async function applyAuthoritativeVerify() {
    if (!verifyItem?.remote_fields || applyingVerify) return
    const rf = verifyItem.remote_fields
    const patch: Record<string, string> = {}
    if (rf.title) patch.title = rf.title
    if (rf.authors && rf.authors.length > 0) patch.author = rf.authors.join(' and ')
    if (rf.year) patch.year = rf.year
    if (rf.venue) patch.venue = rf.venue
    if (rf.doi) patch.doi = rf.doi
    if (rf.url) patch.url = rf.url
    if (Object.keys(patch).length === 0) return
    setApplyingVerify(true)
    try {
      const baseSha = await readBibBaseSha()
      if (baseSha) await libraryApi.editEntry(pid, entry.reference_id, patch, baseSha)
      else await libraryApi.editEntry(pid, entry.reference_id, patch)
      onNotice(tr('已根据权威核验结果更新文献元数据', 'Updated metadata from authoritative verification'))
      await onChanged()
    } catch (e) {
      onError(errText(e))
    } finally {
      setApplyingVerify(false)
    }
  }

  async function applyPublishedUpgrade() {
    const upg = verifyItem?.published_upgrade
    if (!upg || busy) return
    const patch: Record<string, string> = {}
    for (const k of ['entry_type', 'venue', 'year', 'doi', 'volume', 'number', 'pages', 'publisher', 'url'] as const) {
      if (upg[k]) patch[k] = upg[k]
    }
    if (!Object.keys(patch).length) return
    await run(async () => {
      const baseSha = await readBibBaseSha()
      if (baseSha) await libraryApi.editEntry(pid, entry.reference_id, patch, baseSha)
      else await libraryApi.editEntry(pid, entry.reference_id, patch)
      onNotice(tr('已将 arXiv 预印本一键升级为正式发表版本', 'Upgraded arXiv preprint to formal published version'))
      await onChanged()
    })
  }

  async function submitRenameKey() {
    const trimmed = nextKey.trim()
    if (!trimmed || trimmed === entry.citation_key) {
      setRenamingKey(false)
      return
    }
    await run(async () => {
      const oldKey = entry.citation_key
      const baseSha = await readBibBaseSha()
      if (baseSha) await libraryApi.editEntry(pid, entry.reference_id, { citation_key: trimmed }, baseSha)
      else await libraryApi.editEntry(pid, entry.reference_id, { citation_key: trimmed })
      let replacedTotal = 0
      if (mode === 'bib') {
        try {
          const cit = await libraryApi.citations(pid)
          const usageFiles = (cit.usage?.[oldKey] ?? []).map((u) => u.file)
          if (usageFiles.length > 0) {
            const updates = await Promise.all(
              usageFiles.map(async (path) => {
                const fileData = await latexApi.read(pid, path)
                return { path, base: fileData.sha, renames: { [oldKey]: trimmed } }
              }),
            )
            const res = await libraryApi.applyRenames(pid, updates)
            replacedTotal = res.results.reduce((acc, r) => acc + (r.replaced || 0), 0)
          }
        } catch (err) {
          onError(errText(err))
        }
      }
      onNotice(
        replacedTotal > 0
          ? tr(`已将 Citation Key 修改为 ${trimmed}，并同步更新正文 ${replacedTotal} 处 \\cite`, `Renamed key to ${trimmed} and updated ${replacedTotal} \\cite occurrence(s)`)
          : tr(`已将 Citation Key 修改为 ${trimmed}`, `Renamed Citation Key to ${trimmed}`),
      )
      setRenamingKey(false)
      await onChanged()
    })
  }

  const saveTags = async (nextTags: string[]) => {
    await run(async () => {
      await libraryApi.updateEntryMeta(pid, entry.reference_id, { tags: nextTags })
      await onChanged()
    })
  }

  const saveNotes = async () => {
    await run(async () => {
      await libraryApi.updateEntryMeta(pid, entry.reference_id, { notes: notesDraft })
      setMetaDirty(false)
      onNotice(tr('阅读笔记已保存（不污染 .bib）', 'Reading notes saved (does not modify .bib)'))
      await onChanged()
    })
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const doLookup = (kind: 'doi' | 'arxiv' | 'query') =>
    run(async () => {
      setLookupBusy(true)
      setLookupErr('')
      try {
        const body =
          kind === 'doi'
            ? { doi: entry.doi ?? '', reference_id: entry.reference_id }
            : kind === 'arxiv'
              ? { arxiv: entry.arxiv_id ?? '', reference_id: entry.reference_id }
              : { query: entry.title, reference_id: entry.reference_id }
        if ((kind === 'doi' && !entry.doi) || (kind === 'arxiv' && !entry.arxiv_id)) {
          setLookupErr(kind === 'doi' ? tr('该条目没有 DOI 字段', 'This entry has no DOI field') : tr('该条目没有 arXiv 标识', 'This entry has no arXiv ID'))
          return
        }
        const r = await libraryApi.lookup(pid, body)
        setLookupResult(r)
      } catch (e) {
        setLookupErr(errText(e))
      } finally {
        setLookupBusy(false)
      }
    })

  const isFormalCandidate = (c: SourceCandidate) => {
    const src = String(c.candidate.source || '').toLowerCase()
    const doi = String(c.candidate.fields.doi || '').trim()
    const venue = String(c.candidate.fields.venue || '').trim()
    const isArxivDoi = /^10\.48550\/arxiv\./i.test(doi)
    const isArxivVenue = /^arxiv\b/i.test(venue)
    return (src === 'crossref' || src === 'openalex') && Boolean(venue) && !isArxivVenue && !isArxivDoi
  }

  const doUpgradePreprint = () =>
    run(async () => {
      setLookupBusy(true)
      setLookupErr('')
      try {
        const r = await libraryApi.lookup(pid, { query: entry.title, reference_id: entry.reference_id })
        const sorted = [...r.candidates].sort((a, b) => Number(isFormalCandidate(b)) - Number(isFormalCandidate(a)))
        setLookupResult({ candidates: sorted, upgradeMode: true })
      } catch (e) {
        setLookupErr(errText(e))
      } finally {
        setLookupBusy(false)
      }
    })

  const hasFormalDoi = Boolean(entry.doi && !/^10\.48550\/arxiv\./i.test(entry.doi.trim()))
  const isPreprint =
    !hasFormalDoi &&
    (Boolean(entry.arxiv_id) ||
      /\barxiv\b|\bcorr\b/i.test(entry.venue ?? '') ||
      /^10\.48550\/arxiv\./i.test(entry.doi ?? ''))

  const diffSameCount = (c: SourceCandidate) => (c.diff ?? []).filter((d) => !d.same).length

  return (
    <div className="border-t border-line px-2 py-1.5 text-xs" data-testid={`library-detail-${entry.citation_key}`}>
      <table className="w-full">
        <tbody>
          {(
            [
              ['citation_key', 'Key'],
              ['title', tr('标题', 'Title')],
              ['author', tr('作者', 'Authors')],
              ['year', tr('年份', 'Year')],
              ['venue', tr('期刊/会议', 'Venue')],
              ['volume', tr('卷', 'Vol.')],
              ['number', tr('期', 'No.')],
              ['pages', tr('页码', 'Pages')],
              ['publisher', tr('出版社', 'Publisher')],
              ['doi', 'DOI'],
              ['eprint', 'arXiv'],
              ['url', 'URL'],
            ] as const
          ).map(([f, label]) => {
            const value =
              f === 'author'
                ? entry.authors.join(' and ')
                : f === 'venue'
                  ? (entry.venue ?? '')
                  : f === 'eprint'
                    ? (entry.arxiv_id ?? '')
                    : ((entry as unknown as Record<string, string | null>)[f] ?? entry.fields[f] ?? '')
            const pv = entry.field_provenance[f]
            const suggested = entry.suggested?.[f]
            if (!value && !suggested) return null
            return (
              <tr key={f} className="align-top">
                <td className="w-16 shrink-0 py-0.5 text-fg-muted">{label}</td>
                <td className="py-0.5">
                  {value ? (
                    <span className="break-all">{String(value)}</span>
                  ) : (
                    <span className="text-fg-muted">{tr('（空）', '(empty)')}</span>
                  )}
                  {pv && (
                    <span
                      className={cn(
                        'ml-1 rounded px-1 text-2xs',
                        pv.confirmed ? 'bg-ok/10 text-ok' : 'bg-sunken text-fg-muted',
                      )}
                      title={pv.confirmed ? tr('已人工确认', 'Manually confirmed') : tr('来源字段（未逐项确认）', 'Source field (not individually confirmed)')}
                    >
                      {locale === 'en'
                        ? (SOURCE_LABEL_FALLBACK_EN[pv.source] ?? sourceLabels[pv.source] ?? pv.source)
                        : (sourceLabels[pv.source] ?? SOURCE_LABEL_FALLBACK[pv.source] ?? pv.source)}
                      {pv.confirmed ? tr('·已确认', ' · Confirmed') : ''}
                    </span>
                  )}
                  {suggested && (
                    <span className="ml-1 text-warning" title={tr(`AI 建议（${entry.suggested_model ?? ''}）：${suggested}`, `AI suggestion (${entry.suggested_model ?? ''}): ${suggested}`)}>
                      <Sparkles aria-hidden className="mr-0.5 inline size-3" />
                      {tr('AI建议：', 'AI suggestion: ')}{suggested}
                    </span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {entry.retraction && (
        <div
          className={cn(
            'mt-1 rounded px-1.5 py-1',
            entry.retraction.status === 'retracted' ? 'bg-danger/10 text-danger' : 'bg-sunken text-fg-muted',
          )}
          data-testid={`library-retraction-${entry.citation_key}`}
        >
          {entry.retraction.status === 'retracted' && tr('⚠ 来源记录显示该文献已撤稿', '⚠ Source records show this paper has been retracted')}
          {entry.retraction.status === 'corrected' && tr('来源记录显示有更正版本', 'Source records show a correction/erratum')}
          {entry.retraction.status === 'unknown' && tr('撤稿状态：未知（未查询到撤稿记录 ≠ 已证明未撤稿）', 'Retraction status: unknown (no retraction record ≠ proven non-retracted)')}
          {entry.retraction.source && <span className="ml-1">{tr(`（来源：${entry.retraction.source}）`, ` (Source: ${entry.retraction.source})`)}</span>}
        </div>
      )}
      {verifyItem?.status === 'mismatch' && (
        <div
          className="mt-1 rounded border border-warning/40 bg-warning/10 p-1.5 text-xs"
          data-testid={`library-verify-mismatch-${entry.citation_key}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-warning">
              {tr(`权威核验发现字段差异（来源：${verifyItem.source ?? '未知'}）`, `Verification found field mismatches (Source: ${verifyItem.source ?? 'unknown'})`)}
            </span>
            {canEdit && verifyItem.remote_fields && Object.keys(verifyItem.remote_fields).length > 0 && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={applyingVerify || busy}
                onClick={() => void applyAuthoritativeVerify()}
                data-testid={`library-apply-verify-${entry.citation_key}`}
              >
                {applyingVerify ? tr('正在应用…', 'Applying…') : tr('一键应用权威元数据', 'Apply Verified Metadata')}
              </Button>
            )}
          </div>
          {verifyItem.diffs.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-fg-muted">
              {verifyItem.diffs.map((d) => (
                <li key={d.field}>
                  <span className="font-medium">{d.field}</span>{tr(`：本地「${d.local}」→ 权威「${d.remote}」`, `: Local "${d.local}" → Remote "${d.remote}"`)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {verifyItem?.published_upgrade && (
        <div
          className="mt-1 rounded border border-info-dot/40 bg-info-bg p-1.5 text-xs text-info-fg"
          data-testid={`library-verify-upgrade-${entry.citation_key}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {tr(
                `检测到正式发表版本：${verifyItem.published_upgrade.venue || verifyItem.published_upgrade.doi || ''}`,
                `Published version available: ${verifyItem.published_upgrade.venue || verifyItem.published_upgrade.doi || ''}`,
              )}
            </span>
            {canEdit && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void applyPublishedUpgrade()}
                data-testid={`library-verify-upgrade-btn-${entry.citation_key}`}
              >
                <ArrowUpCircle aria-hidden className="size-3" /> {tr('一键升级正式版', 'Upgrade Now')}
              </Button>
            )}
          </div>
        </div>
      )}
      {entry.raw_bibtex && (
        <details className="mt-1">
          <summary className="cursor-pointer text-fg-muted">{tr('原始 BibTeX', 'Raw BibTeX')}</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded bg-app p-1.5 text-2xs leading-4">{entry.raw_bibtex}</pre>
        </details>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <Button
          variant="outline"
          size="xs"
          disabled={lookupBusy}
          onClick={() => void doLookup('doi')}
          data-testid={`library-lookup-doi-${entry.citation_key}`}
        >
          {lookupBusy ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <Search aria-hidden className="size-3" />} {tr('DOI 核对', 'Check DOI')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={lookupBusy || !entry.arxiv_id}
          onClick={() => void doLookup('arxiv')}
          title={entry.arxiv_id ? '' : tr('该条目无 arXiv 标识', 'No arXiv ID on this entry')}
        >
          {tr('arXiv 核对', 'Check arXiv')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={lookupBusy || !entry.title}
          onClick={() => void doLookup('query')}
          title={tr('按标题搜索候选（不自动落盘）', 'Search candidates by title (read-only)')}
        >
          {tr('搜索比对', 'Search Match')}
        </Button>
        {isPreprint && canEdit && (
          <Button
            variant="outline"
            size="xs"
            disabled={lookupBusy || !entry.title}
            onClick={() => void doUpgradePreprint()}
            title={tr('检索该预印本是否已在期刊/会议正式发表', 'Check if this preprint has a published journal/conference version')}
            data-testid={`library-upgrade-preprint-${entry.citation_key}`}
          >
            <ArrowUpCircle aria-hidden className="size-3" /> {tr('升级正式版', 'Upgrade to Published')}
          </Button>
        )}
        {canEdit && entry.verified !== 'verified' && (
          <Button
            size="xs"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await libraryApi.confirm(pid, entry.reference_id, [])
                onNotice(tr('已确认整条（对匹配结果负责）', 'Confirmed full entry'))
                await onChanged()
              })
            }
            data-testid={`library-confirm-${entry.citation_key}`}
          >
            <CheckCircle2 aria-hidden className="size-3" /> {tr('确认整条', 'Confirm All')}
          </Button>
        )}
        {canEdit && Object.keys(entry.suggested ?? {}).length > 0 && (
          <Button
            size="xs"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await libraryApi.confirm(pid, entry.reference_id, Object.keys(entry.suggested ?? {}))
                onNotice(tr('AI 建议字段已标记确认', 'Confirmed AI-suggested fields'))
                await onChanged()
              })
            }
          >
            {tr('确认 AI 建议', 'Confirm AI Suggestions')}
          </Button>
        )}
        {canEdit && (
          <>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await libraryApi.aiSuggest(pid, entry.reference_id)
                  onNotice(r.note ?? '')
                  await onChanged()
                })
              }
              title={tr('AI 补全缺失字段（仅建议层，需确认）', 'AI complete missing fields (suggestions only; confirmation required)')}
            >
              <Sparkles aria-hidden className="size-3" /> {tr('AI 补全', 'AI Complete')}
            </Button>
            <Button variant="ghost" size="xs" disabled={busy} onClick={() => setEditing((v) => !v)} data-testid={`library-edit-toggle-${entry.citation_key}`}>
              {tr('编辑', 'Edit')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => {
                setNextKey(entry.citation_key)
                setRenamingKey((v) => !v)
              }}
              data-testid={`library-rename-key-toggle-${entry.citation_key}`}
              title={tr('修改 Citation Key 并同步更新 .tex 中的 \\cite 引用', 'Rename Citation Key and sync \\cite commands in .tex')}
            >
              <KeyRound aria-hidden className="size-3" /> {tr('修改 Key', 'Rename Key')}
            </Button>
          </>
        )}
        {entry.pdf?.has_pdf && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => setPdfOpen(true)}
            data-testid={`library-read-pdf-${entry.citation_key}`}
          >
            <FileText aria-hidden className="size-3" /> {tr(`阅读 PDF (${entry.pdf.pages}p)`, `Read PDF (${entry.pdf.pages}p)`)}
          </Button>
        )}
        {canEdit && (
          <>
            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(ev) => {
                const picked = ev.target.files?.[0]
                ev.target.value = ''
                if (!picked) return
                setPdfBusy(true)
                void libraryApi
                  .uploadEntryPdf(pid, entry.reference_id, picked)
                  .then(() => {
                    onNotice(tr('已归档文献 PDF 原文', 'Archived reference PDF'))
                    return onChanged()
                  })
                  .catch((err) => onError(errText(err)))
                  .finally(() => setPdfBusy(false))
              }}
            />
            <Button
              variant="ghost"
              size="xs"
              disabled={busy || pdfBusy}
              onClick={() => pdfInputRef.current?.click()}
              data-testid={`library-attach-pdf-${entry.citation_key}`}
            >
              <FileUp aria-hidden className="size-3" /> {pdfBusy ? tr('上传中…', 'Uploading…') : entry.pdf?.has_pdf ? tr('替换 PDF', 'Replace PDF') : tr('附加 PDF', 'Attach PDF')}
            </Button>
            {entry.pdf?.has_pdf && (
              <Button
                variant="ghost"
                size="xs"
                className="text-danger"
                disabled={busy || pdfBusy}
                onClick={() =>
                  void (async () => {
                    setPdfBusy(true)
                    try {
                      await libraryApi.deleteEntryPdf(pid, entry.reference_id)
                      onNotice(tr('已移除归档 PDF', 'Removed archived PDF'))
                      await onChanged()
                    } catch (err) {
                      onError(errText(err))
                    } finally {
                      setPdfBusy(false)
                    }
                  })()
                }
              >
                {tr('移除 PDF', 'Remove PDF')}
              </Button>
            )}
          </>
        )}
      </div>
      {lookupErr && (
        <div role="alert" className="mt-1 text-danger">
          {lookupErr}
        </div>
      )}
      {lookupResult && (
        <div className="mt-1 rounded border border-line bg-app p-1.5" data-testid={`library-lookup-result-${entry.citation_key}`}>
          {lookupResult.upgradeMode && (
            <div className="mb-1 rounded bg-primary-soft px-1.5 py-1 text-2xs text-link" data-testid={`library-upgrade-banner-${entry.citation_key}`}>
              {lookupResult.candidates.some(isFormalCandidate)
                ? tr('检测到正式发表版本候选，核对差异后点击合并即可替换为期刊/会议正式引文。', 'Published venue candidate found; review diffs and apply to replace the preprint citation.')
                : tr('暂未检索到非预印本的正式发表记录（可能仍处于预印本阶段）。', 'No published non-preprint record found yet (may still be a preprint).')}
            </div>
          )}
          <div className="mb-1 text-fg-muted">{tr(`候选（${lookupResult.candidates.length}）——仅展示，确认后才落盘：`, `Candidates (${lookupResult.candidates.length}) — preview only until confirmed:`)}</div>
          {lookupResult.candidates.length === 0 && <div className="text-fg-muted">{tr('无候选。', 'No candidates.')}</div>}
          {lookupResult.candidates.map((c, i) => (
            <div key={i} className="mb-1 border-b border-line pb-1 last:border-0">
              <div className="flex flex-wrap items-center gap-1 font-medium">
                <span>{String(c.candidate.fields.title ?? tr('（无标题）', '(Untitled)'))}</span>
                {isFormalCandidate(c) && <Badge tone="ok">{tr('正式出版', 'Published')}</Badge>}
              </div>
              <div className="text-fg-muted">
                {String(c.candidate.fields.authors ?? '')} · {String(c.candidate.fields.year ?? '')} ·{' '}
                {String(c.candidate.fields.venue ?? '')} · {tr(`来源 ${c.candidate.source}`, `Source ${c.candidate.source}`)}
              </div>
              {(c.diff ?? []).some((d) => !d.same) && (
                <ul className="mt-0.5 space-y-0.5">
                  {(c.diff ?? [])
                    .filter((d) => !d.same)
                    .map((d) => (
                      <li key={d.field} className="text-warning">
                        {tr(`字段 ${d.field} 不一致：当前「${d.current}」 ↔ 来源「${d.source}」`, `Mismatch on ${d.field}: current "${d.current}" ↔ source "${d.source}"`)}
                      </li>
                    ))}
                </ul>
              )}
              {(c.diff ?? []).length > 0 && diffSameCount(c) === 0 && (
                <div className="mt-0.5 text-ok">{tr('已有字段与来源一致。', 'Existing fields match source.')}</div>
              )}
              {canEdit && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {lookupResult.upgradeMode && (
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={busy}
                      data-testid={`library-upgrade-apply-${entry.citation_key}-${i}`}
                      onClick={() =>
                        void run(async () => {
                          const f = c.candidate.fields
                          const patch: Record<string, string> = {}
                          if (f.entry_type) patch.entry_type = String(f.entry_type)
                          if (f.venue) patch.venue = String(f.venue)
                          if (f.year) patch.year = String(f.year)
                          if (f.doi) patch.doi = String(f.doi)
                          if (f.volume) patch.volume = String(f.volume)
                          if (f.number) patch.number = String(f.number)
                          if (f.pages) patch.pages = String(f.pages)
                          if (f.publisher) patch.publisher = String(f.publisher)
                          if (!Object.keys(patch).length) {
                            onNotice(tr('该候选不包含可替换的正式出版字段', 'No published metadata fields in this candidate'))
                            return
                          }
                          await libraryApi.editEntry(pid, entry.reference_id, patch)
                          onNotice(tr('已替换为正式出版版本字段', 'Replaced with published version fields'))
                          setLookupResult(null)
                          await onChanged()
                        })
                      }
                    >
                      {tr('替换为正式出版版本', 'Replace with Published Version')}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const f = c.candidate.fields
                        const patch: Record<string, string> = {}
                        if (f.pages) patch.pages = String(f.pages)
                        if (f.volume) patch.volume = String(f.volume)
                        if (f.venue && !entry.venue) patch.venue = String(f.venue)
                        if (f.abstract && !entry.abstract) patch.abstract = String(f.abstract)
                        if (!Object.keys(patch).length) {
                          onNotice(tr('来源没有可补充的字段', 'No additional fields available from source'))
                          return
                        }
                        await libraryApi.editEntry(pid, entry.reference_id, patch)
                        onNotice(tr('已按来源补充缺失字段', 'Filled missing fields from source'))
                        await onChanged()
                      })
                    }
                  >
                    {tr('按来源补全缺失字段', 'Fill Missing Fields from Source')}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {renamingKey && canEdit && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded border border-line bg-app p-1.5" data-testid={`library-rename-key-box-${entry.citation_key}`}>
          <span className="text-fg-muted">{tr('新 Citation Key：', 'New Citation Key: ')}</span>
          <input
            className="min-w-0 flex-1 rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-xs"
            value={nextKey}
            onChange={(e) => setNextKey(e.target.value)}
            data-testid={`library-rename-key-input-${entry.citation_key}`}
          />
          <Button size="xs" disabled={busy || !nextKey.trim() || nextKey.trim() === entry.citation_key} onClick={() => void submitRenameKey()} data-testid={`library-rename-key-submit-${entry.citation_key}`}>
            {mode === 'bib' ? tr('修改并同步 \\cite', 'Rename & Sync \\cite') : tr('确认修改', 'Rename')}
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setRenamingKey(false)}>
            {tr('取消', 'Cancel')}
          </Button>
        </div>
      )}

      {editing && canEdit && (
        <div className="mt-1.5 rounded border border-line bg-app p-1.5">
          <label className="mb-1 flex items-center gap-1.5">
            <span className="w-16 shrink-0 text-fg-muted">{tr('条目类型', 'Type')}</span>
            <select
              className="min-w-0 flex-1 rounded border border-line bg-panel px-1 py-0.5 text-xs"
              defaultValue={entry.entry_type || 'article'}
              onChange={(ev) => setEdits((prev) => ({ ...prev, entry_type: ev.target.value }))}
              data-testid="library-edit-entry_type"
            >
              {(['article', 'inproceedings', 'book', 'incollection', 'phdthesis', 'mastersthesis', 'techreport', 'misc'] as const).map((et) => (
                <option key={et} value={et}>
                  {et}
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ['title', tr('标题', 'Title'), entry.title ?? ''],
              ['author', tr('作者', 'Authors'), entry.authors.join(' and ')],
              ['year', tr('年份', 'Year'), entry.year ?? ''],
              ['venue', tr('期刊/会议', 'Venue'), entry.venue ?? ''],
              ['pages', tr('页码', 'Pages'), entry.pages ?? ''],
              ['volume', tr('卷', 'Vol.'), entry.volume ?? ''],
              ['number', tr('期', 'No.'), entry.number ?? ''],
              ['doi', 'DOI', entry.doi ?? ''],
              ['arxiv_id', 'arXiv', entry.arxiv_id ?? ''],
              ['url', 'URL', entry.url ?? ''],
              ['publisher', tr('出版社', 'Publisher'), entry.publisher ?? ''],
            ] as const
          ).map(([f, label, defVal]) => (
            <label key={f} className="mb-1 flex items-center gap-1.5">
              <span className="w-16 shrink-0 text-fg-muted">{label}</span>
              <input
                className="min-w-0 flex-1 rounded border border-line bg-panel px-1 py-0.5"
                defaultValue={defVal}
                onChange={(ev) => setEdits((prev) => ({ ...prev, [f]: ev.target.value }))}
                data-testid={`library-edit-${f}`}
              />
            </label>
          ))}
          <div className="flex gap-1">
            <Button
              size="xs"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (!Object.keys(edits).length) {
                    setEditing(false)
                    return
                  }
                  const baseSha = await readBibBaseSha()
                  if (baseSha) await libraryApi.editEntry(pid, entry.reference_id, edits, baseSha)
                  else await libraryApi.editEntry(pid, entry.reference_id, edits)
                  onNotice(tr('字段已写回 .bib', 'Fields saved to .bib'))
                  setEditing(false)
                  setEdits({})
                  await onChanged()
                })
              }
              data-testid="library-edit-save"
            >
              {tr('保存修改', 'Save Changes')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setEditing(false)
                setEdits({})
              }}
            >
              {tr('取消', 'Cancel')}
            </Button>
          </div>
        </div>
      )}

      <div className="mt-1.5 rounded border border-line bg-app p-1.5" data-testid={`library-meta-${entry.citation_key}`}>
        <div className="mb-1 flex flex-wrap items-center gap-1">
          <Tag aria-hidden className="size-3 text-fg-muted" />
          <span className="text-2xs font-medium text-fg-muted">{tr('标签', 'Tags')}</span>
          {(entry.tags ?? []).map((t) => (
            <span key={t} className="inline-flex items-center gap-0.5 rounded bg-primary-soft px-1.5 py-px text-2xs text-primary">
              #{t}
              {canEdit && (
                <button
                  type="button"
                  aria-label={tr(`移除标签 ${t}`, `Remove tag ${t}`)}
                  onClick={() => void saveTags((entry.tags ?? []).filter((x) => x !== t))}
                  className="hover:text-danger"
                >
                  <X aria-hidden className="size-2.5" />
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <form
              className="inline-flex items-center gap-1"
              onSubmit={(ev) => {
                ev.preventDefault()
                const t = tagDraft.trim()
                if (!t) return
                setTagDraft('')
                void saveTags([...(entry.tags ?? []), t])
              }}
            >
              <input
                value={tagDraft}
                onChange={(ev) => setTagDraft(ev.target.value)}
                placeholder={tr('+ 添加标签', '+ Add tag')}
                className="h-5 w-24 rounded border border-line bg-panel px-1 text-2xs"
                data-testid={`library-tag-input-${entry.citation_key}`}
              />
            </form>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <textarea
            rows={2}
            disabled={!canEdit}
            value={notesDraft}
            onChange={(ev) => {
              setNotesDraft(ev.target.value)
              setMetaDirty(true)
            }}
            placeholder={tr('轻量阅读笔记（仅保存在项目元数据，不写入 .bib）…', 'Reading notes (stored in project metadata only, not in .bib)…')}
            className="w-full resize-y rounded border border-line bg-panel p-1 text-2xs"
            data-testid={`library-notes-input-${entry.citation_key}`}
          />
          {canEdit && metaDirty && (
            <div className="flex justify-end">
              <Button size="xs" disabled={busy} onClick={() => void saveNotes()} data-testid={`library-notes-save-${entry.citation_key}`}>
                {tr('保存笔记', 'Save Notes')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {canEdit && entries.length > 1 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1 rounded bg-sunken px-1.5 py-1">
          <span className="text-fg-muted">{tr('合并（本条为主）：', 'Merge (keep this): ')}</span>
          <select
            className="rounded border border-line bg-app px-1 py-0.5"
            value={mergeWith}
            onChange={(e) => setMergeWith(e.target.value)}
            data-testid={`library-merge-select-${entry.citation_key}`}
          >
            <option value="">{tr('选择重复条目…', 'Select duplicate entry…')}</option>
            {entries
              .filter((o) => o.reference_id !== entry.reference_id)
              .map((o) => (
                <option key={o.reference_id} value={o.reference_id}>
                  {o.citation_key} — {(o.title ?? '').slice(0, 30)}
                </option>
              ))}
          </select>
          {mergeWith &&
            (() => {
              const other = entries.find((o) => o.reference_id === mergeWith)
              const fields = ['title', 'author', 'year', 'venue', 'pages', 'volume', 'doi', 'publisher']
              return (
                <span className="flex flex-wrap items-center gap-1">
                  {fields.map((f) => {
                    const a =
                      f === 'author'
                        ? entry.authors.join(' and ')
                        : f === 'venue'
                          ? (entry.venue ?? '')
                          : ((entry as unknown as Record<string, string | null>)[f] ?? '')
                    const b = other
                      ? f === 'author'
                        ? other.authors.join(' and ')
                        : f === 'venue'
                          ? (other.venue ?? '')
                          : ((other as unknown as Record<string, string | null>)[f] ?? '')
                      : ''
                    if (!a || !b || a === b) return null
                    return (
                      <label key={f} className="flex items-center gap-0.5 text-2xs" title={tr(`主：${a} / 副：${b}`, `Primary: ${a} / Other: ${b}`)}>
                        {f}
                        <select
                          className="rounded border border-line bg-app"
                          value={fieldPicks[f] ?? 'survivor'}
                          onChange={(e) => setFieldPicks((p) => ({ ...p, [f]: e.target.value as 'survivor' | 'loser' }))}
                        >
                          <option value="survivor">{tr('本条', 'Current')}</option>
                          <option value="loser">{tr('对方', 'Other')}</option>
                        </select>
                      </label>
                    )
                  })}
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const loser = entries.find((o) => o.reference_id === mergeWith)
                        if (!loser) return
                        await libraryApi.merge(pid, {
                          survivor_rid: entry.reference_id,
                          loser_rid: loser.reference_id,
                          field_choices: fieldPicks,
                          tex_updates: [],
                        })
                        onNotice(tr('已合并（重复条目移除；如需改正文引用键请用「改名」）', 'Merged (duplicate removed; use Rename to update citation keys in text)'))
                        setMergeWith('')
                        setFieldPicks({})
                        await onChanged()
                      })
                    }
                    data-testid={`library-merge-do-${entry.citation_key}`}
                  >
                    {tr('执行合并', 'Merge')}
                  </Button>
                </span>
              )
            })()}
        </div>
      )}

      {canEdit && (
        <Button
          variant="ghost"
          size="xs"
          className="mt-1 text-danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!window.confirm(tr(`从文献库删除 ${entry.citation_key}？（会从 .bib 移除该条目）`, `Delete ${entry.citation_key} from library? (This removes it from .bib)`))) return
              const baseSha = await readBibBaseSha()
              if (baseSha) await libraryApi.deleteEntry(pid, entry.reference_id, baseSha)
              else await libraryApi.deleteEntry(pid, entry.reference_id)
              onNotice(tr('条目已删除', 'Entry deleted'))
              await onChanged()
            })
          }
          data-testid={`library-delete-${entry.citation_key}`}
        >
          <Trash2 aria-hidden className="size-3" /> {tr('删除条目', 'Delete Entry')}
        </Button>
      )}
      {entry.pdf?.has_pdf && (
        <LibraryPdfDialog open={pdfOpen} onOpenChange={setPdfOpen} pid={pid} entry={entry} />
      )}
    </div>
  )
}
