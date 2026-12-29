import { useCallback, useEffect, useMemo, useState } from 'react'
import { BookOpen, ChevronDown, ChevronRight, Download, FileText, Loader2, Quote, RotateCw, Search, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { libraryApi, type LibraryEntry, type LibraryReply } from '@/lib/api/library'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { DiagnosticsTab } from './library/DiagnosticsTab'
import { EntryDetail } from './library/EntryDetail'
import { ImportTab } from './library/ImportTab'
import { FactCheckBadge, VerifiedBadge } from './library/LibraryBadges'
import { CITATION_STYLE_LABELS, type CitationStyle, type LibraryTab, SOURCE_LABEL_FALLBACK, SOURCE_LABEL_FALLBACK_EN, diagCount, errText } from './library/types'
import { useCitationVerify } from './library/useCitationVerify'
import { WordBibToolbar } from './library/WordBibToolbar'

export { CITATION_STYLE_LABELS, type CitationStyle }

interface Props {
  pid: string
  canEdit: boolean
  /** @deprecated LaTeX 面板亦不再读取；保留 prop 兼容既有调用 */
  activePath?: string | null
  onInsertCitations: (entries: LibraryEntry[], command: string) => void
  reloadSignal?: number
  onLibraryChanged?: () => void
  onUpdateBibliography?: () => void
  bibliographyBusy?: boolean
  citationStyle?: CitationStyle
  onCitationStyleChange?: (s: CitationStyle) => void
  onStripBibMarkers?: () => void
  stripBibMarkersBusy?: boolean
  onRenumberCitations?: (style?: CitationStyle, opts?: { pruneUncited?: boolean }) => void | Promise<unknown>
  renumberBusy?: boolean
}

type StatusFilter = 'all' | 'cited' | 'uncited' | 'mismatch' | 'has_pdf'

export function LibraryPanel({
  pid,
  canEdit,
  onInsertCitations,
  reloadSignal = 0,
  onUpdateBibliography,
  bibliographyBusy = false,
  onLibraryChanged,
  citationStyle,
  onCitationStyleChange,
  onStripBibMarkers,
  stripBibMarkersBusy = false,
  onRenumberCitations,
  renumberBusy = false,
}: Props) {
  const { tr, locale } = useI18n()
  const [tab, setTab] = useState<LibraryTab>('list')
  const [lib, setLib] = useState<LibraryReply | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<string | null>(null)
  const [citeCommand, setCiteCommand] = useState('')
  const isWordMode = Boolean(onUpdateBibliography)

  const entries = useMemo(() => lib?.entries ?? [], [lib])
  const { verifyMap, verifyBusy, loadVerifyCache, runFactCheck } = useCitationVerify({
    pid,
    entries,
    selected,
    onNotice: setNotice,
    onError: setError,
  })

  const refresh = useCallback(async () => {
    setBusy(true)
    try {
      const reply = await libraryApi.get(pid)
      setLib(reply)
      setCiteCommand((cur) => cur || reply.cite_style?.command || 'cite')
      setError('')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }, [pid])

  const afterChange = useCallback(async () => {
    await refresh()
    onLibraryChanged?.()
  }, [refresh, onLibraryChanged])

  useEffect(() => {
    void refresh()
    void loadVerifyCache()
  }, [refresh, loadVerifyCache, reloadSignal])

  const citeCountOf = useCallback(
    (e: LibraryEntry): number => {
      const map = lib?.cite_counts
      if (map && typeof map[e.citation_key] === 'number') return map[e.citation_key]
      const uncited = lib?.diagnostics?.uncited_entries
      if (uncited && lib?.mode === 'bib') {
        return uncited.includes(e.citation_key) ? 0 : 1
      }
      return 0
    },
    [lib],
  )

  const hasVerifyIssue = useCallback(
    (e: LibraryEntry): boolean => {
      const st = verifyMap.get(e.reference_id)?.status
      return st === 'mismatch' || st === 'unverified' || st === 'retracted'
    },
    [verifyMap],
  )

  const filterCounts = useMemo(() => {
    let cited = 0
    let uncited = 0
    let mismatch = 0
    let hasPdf = 0
    for (const e of entries) {
      if (citeCountOf(e) > 0) cited += 1
      else uncited += 1
      if (hasVerifyIssue(e)) mismatch += 1
      if (e.pdf?.has_pdf) hasPdf += 1
    }
    return { all: entries.length, cited, uncited, mismatch, has_pdf: hasPdf }
  }, [entries, citeCountOf, hasVerifyIssue])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter((e) => {
      if (statusFilter === 'cited' && citeCountOf(e) <= 0) return false
      if (statusFilter === 'uncited' && citeCountOf(e) > 0) return false
      if (statusFilter === 'mismatch' && !hasVerifyIssue(e)) return false
      if (statusFilter === 'has_pdf' && !e.pdf?.has_pdf) return false
      if (!q) return true
      return (
        e.citation_key.toLowerCase().includes(q) ||
        (e.title ?? '').toLowerCase().includes(q) ||
        e.authors.join(' ').toLowerCase().includes(q) ||
        (e.year ?? '').includes(q) ||
        (e.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (e.notes ?? '').toLowerCase().includes(q)
      )
    })
  }, [entries, query, statusFilter, citeCountOf, hasVerifyIssue])

  const selectedEntries = useMemo(() => entries.filter((e) => selected.has(e.reference_id)), [entries, selected])

  const toggleSel = (rid: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(rid)) next.delete(rid)
      else next.add(rid)
      return next
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="library-panel">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-xs text-fg-muted">
        <BookOpen aria-hidden className="size-3.5" />
        {tr('文献', 'References')}
        <span>{entries.length}</span>
        {lib?.mode === 'bib' && <span className="text-2xs">{tr('来源：', 'Files: ')}{lib.bib_files.join(tr('、', ', ')) || tr('（无 .bib）', '(no .bib)')}</span>}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 gap-1 px-1.5 text-2xs"
          disabled={verifyBusy || entries.length === 0}
          onClick={() => void runFactCheck()}
          data-testid="library-verify-btn"
          title={tr('通过 Crossref / OpenAlex / arXiv 核验参考文献真实性（防 AI 幻觉）', 'Verify citation authenticity via Crossref / OpenAlex / arXiv')}
        >
          {verifyBusy ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <ShieldCheck aria-hidden className="size-3" />}
          {tr('真实性核验', 'Verify Refs')}
        </Button>
        <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => void refresh()} data-testid="library-refresh" title={tr('重新解析 .bib', 'Reload .bib')}>
          {busy ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <RotateCw aria-hidden className="size-3" />}
        </Button>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line px-2 py-1 text-xs">
        <Seg
          options={['list', 'import', 'diagnostics'] as LibraryTab[]}
          value={tab}
          onChange={setTab}
          labels={{
            list: tr('文献列表', 'List'),
            import: tr('导入', 'Import'),
            diagnostics: `${tr('诊断', 'Diagnostics')}${diagCount(lib) ? tr(`（${diagCount(lib)}）`, ` (${diagCount(lib)})`) : ''}`,
          }}
        />
        <a className="ml-auto inline-flex items-center gap-0.5 py-0.5 text-fg-muted hover:text-fg" href={libraryApi.exportUrl(pid, 'bibtex')} data-testid="library-export-bib">
          <Download aria-hidden className="size-3" /> BibTeX
        </a>
        <a className="inline-flex items-center gap-0.5 py-0.5 text-fg-muted hover:text-fg" href={libraryApi.exportUrl(pid, 'csl-json')} data-testid="library-export-csl">
          <Download aria-hidden className="size-3" /> CSL-JSON
        </a>
      </div>

      {onUpdateBibliography && (
        <WordBibToolbar
          canEdit={canEdit}
          onUpdateBibliography={onUpdateBibliography}
          bibliographyBusy={bibliographyBusy}
          citationStyle={citationStyle}
          onCitationStyleChange={onCitationStyleChange}
          onStripBibMarkers={onStripBibMarkers}
          stripBibMarkersBusy={stripBibMarkersBusy}
          onRenumberCitations={onRenumberCitations}
          renumberBusy={renumberBusy}
        />
      )}

      {error && (
        <div role="alert" className="shrink-0 border-b border-line px-2 py-1 text-xs text-danger" data-testid="library-error">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="shrink-0 border-b border-line px-2 py-1 text-xs text-fg-muted" data-testid="library-notice">
          {notice}
        </div>
      )}

      {tab === 'list' && (
        <>
          <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
            <Search aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
            <input
              className="h-8 min-w-0 flex-1 rounded border border-line bg-panel px-2 text-sm"
              placeholder={tr('搜索 标题 / 作者 / key / 年份 / 标签', 'Search title / author / key / year / tag')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="library-search"
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-2 py-1 text-2xs" data-testid="library-filter-pills">
            {(
              [
                ['all', tr('全部', 'All')],
                ['cited', tr('已引用', 'Cited')],
                ['uncited', tr('未引用', 'Uncited')],
                ['mismatch', tr('有偏差', 'Issues')],
                ['has_pdf', tr('已附 PDF', 'Has PDF')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStatusFilter(id)}
                className={cn(
                  'rounded-full px-2 py-0.5 transition-colors',
                  statusFilter === id
                    ? 'bg-primary-soft font-medium text-primary'
                    : 'bg-sunken text-fg-muted hover:text-fg',
                )}
                data-testid={`library-filter-${id}`}
              >
                {label} <span className="tabular opacity-80">{filterCounts[id]}</span>
              </button>
            ))}
          </div>
          {selectedEntries.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-panel px-2 py-1.5 text-xs" data-testid="library-insert-bar">
              <span>{tr(`已选 ${selectedEntries.length} 篇`, `${selectedEntries.length} selected`)}</span>
              {!isWordMode && (
                <select
                  className="rounded border border-line bg-app px-1.5 py-1 text-xs"
                  value={citeCommand}
                  onChange={(e) => setCiteCommand(e.target.value)}
                  data-testid="library-cite-command"
                  title={lib?.cite_style ? tr(`工程检测：${lib.cite_style.style}（来自 ${lib.cite_style.detected_from}）`, `Detected: ${lib.cite_style.style} (from ${lib.cite_style.detected_from})`) : ''}
                >
                  {(lib?.mode === 'bib'
                    ? [
                        { v: 'cite', label: '\\cite' },
                        { v: 'citep', label: tr('\\citep（括号）', '\\citep (parenthetical)') },
                        { v: 'citet', label: tr('\\citet（作者作主语）', '\\citet (textual)') },
                        { v: 'autocite', label: tr('\\autocite（biblatex）', '\\autocite (biblatex)') },
                        { v: 'textcite', label: tr('\\textcite（biblatex）', '\\textcite (biblatex)') },
                      ]
                    : [{ v: 'cite', label: '\\cite' }]
                  ).map((o) => (
                    <option key={o.v} value={o.v}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
              <Button size="sm" className="h-6 px-2" onClick={() => selectedEntries.length && onInsertCitations(selectedEntries, citeCommand || 'cite')} data-testid="library-insert">
                <Quote aria-hidden className="size-3" /> {isWordMode && selectedEntries.length > 1 ? tr('合并插入引用', 'Insert Merged Citation') : tr('在光标处插入引用', 'Insert Citation at Cursor')}
              </Button>
              <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => setSelected(new Set())}>
                {tr('取消', 'Cancel')}
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto p-1.5" data-testid="library-list">
            {filtered.length === 0 && (
              <div className="p-2 text-xs text-fg-muted">
                {entries.length === 0
                  ? lib?.mode === 'bib'
                    ? tr('工程暂无文献条目——切到「导入」粘贴 BibTeX，或用 DOI/arXiv 查询。', 'No references yet — switch to Import to paste BibTeX or lookup via DOI/arXiv.')
                    : tr('项目暂无文献条目——切到「导入」添加。', 'No references yet — switch to Import to add entries.')
                  : tr('无匹配条目。', 'No matching entries.')}
              </div>
            )}
            <ul className="space-y-1">
              {filtered.map((e) => (
                <li key={e.reference_id} className="rounded border border-line bg-panel text-sm">
                  <div className="flex items-start gap-2 p-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                      checked={selected.has(e.reference_id)}
                      onChange={() => toggleSel(e.reference_id)}
                      aria-label={tr(`选择 ${e.citation_key}`, `Select ${e.citation_key}`)}
                      data-testid={`library-select-${e.citation_key}`}
                    />
                    <button className="min-w-0 flex-1 text-left" onClick={() => setExpanded(expanded === e.reference_id ? null : e.reference_id)}>
                      <span className="block truncate font-medium text-fg-strong" title={e.title}>
                        {e.title || tr(`（无标题）${e.citation_key}`, `(Untitled) ${e.citation_key}`)}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-fg-muted">
                        <span className="truncate">{e.citation_key}</span>
                        {e.year && <span>· {e.year}</span>}
                        {e.venue && <span className="truncate">· {e.venue}</span>}
                        {lib?.mode === 'bib' && (
                          <span
                            className={cn(
                              'rounded px-1 text-2xs tabular',
                              citeCountOf(e) > 0 ? 'bg-info-bg text-info-fg' : 'bg-sunken text-fg-muted',
                            )}
                            data-testid={`library-cite-count-${e.citation_key}`}
                          >
                            {citeCountOf(e) > 0
                              ? tr(`引用 ${citeCountOf(e)} 次`, `Cited ${citeCountOf(e)}×`)
                              : tr('未引用', 'Uncited')}
                          </span>
                        )}
                        {e.pdf?.has_pdf && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-ok-bg px-1 text-2xs text-ok-fg">
                            <FileText aria-hidden className="size-2.5" /> PDF
                          </span>
                        )}
                        <VerifiedBadge entry={e} factCheck={verifyMap.get(e.reference_id)} />
                        <FactCheckBadge item={verifyMap.get(e.reference_id)} />
                        {(e.tags ?? []).slice(0, 3).map((tag) => (
                          <span key={tag} className="rounded bg-primary-soft px-1 text-2xs text-primary">
                            #{tag}
                          </span>
                        ))}
                      </span>
                    </button>
                    {canEdit && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 shrink-0 gap-0.5 px-1.5 text-2xs"
                        onClick={() => onInsertCitations([e], citeCommand || 'cite')}
                        title={
                          isWordMode
                            ? tr('在正文光标处直接插入此篇引用 [n]', 'Insert this citation [n] at cursor')
                            : tr(`在光标处插入 \\${citeCommand || 'cite'}{${e.citation_key}}`, `Insert \\${citeCommand || 'cite'}{${e.citation_key}} at cursor`)
                        }
                        data-testid={`library-quick-cite-${e.citation_key}`}
                      >
                        <Quote aria-hidden className="size-2.5" /> {tr('引用', 'Cite')}
                      </Button>
                    )}
                    <button
                      className="shrink-0 p-0.5 text-fg-muted"
                      onClick={() => setExpanded(expanded === e.reference_id ? null : e.reference_id)}
                      aria-label={tr('详情', 'Details')}
                    >
                      {expanded === e.reference_id ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
                    </button>
                  </div>
                  {expanded === e.reference_id && (
                    <EntryDetail
                      pid={pid}
                      entry={e}
                      mode={lib?.mode ?? 'index'}
                      canEdit={canEdit}
                      sourceLabels={lib?.source_labels ?? (locale === 'en' ? SOURCE_LABEL_FALLBACK_EN : SOURCE_LABEL_FALLBACK)}
                      onChanged={() => void afterChange()}
                      onNotice={setNotice}
                      onError={setError}
                      entries={entries}
                      verifyItem={verifyMap.get(e.reference_id)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {tab === 'import' && (
        <ImportTab
          pid={pid}
          lib={lib}
          canEdit={canEdit}
          onDone={async (msg) => {
            setNotice(msg)
            await afterChange()
          }}
          onError={setError}
        />
      )}

      {tab === 'diagnostics' && (
        <DiagnosticsTab
          lib={lib}
          onGoList={(rid) => {
            setExpanded(rid)
            setTab('list')
          }}
        />
      )}
    </div>
  )
}

function Seg<T extends string>({
  options,
  value,
  onChange,
  labels,
}: {
  options: T[]
  value: T
  onChange: (v: T) => void
  labels: Record<T, string>
}) {
  return (
    <div className="flex overflow-hidden rounded border border-line">
      {options.map((o) => (
        <button
          key={o}
          className={cn('px-1.5 py-0.5', value === o ? 'bg-panel text-fg-strong' : 'text-fg-muted hover:bg-panel')}
          onClick={() => onChange(o)}
          data-testid={`library-tab-${o}`}
        >
          {labels[o]}
        </button>
      ))}
    </div>
  )
}
