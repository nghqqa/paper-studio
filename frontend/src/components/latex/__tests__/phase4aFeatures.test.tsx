// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { diagnosticsField, setDiagnosticsEffect } from '../latexHoverAndDiagnostics'
import { LatexPreviewPane } from '../parts/LatexPreviewPane'
import { LatexPreflight } from '../LatexPreflight'
import { ProposalCard } from '../../paper/proposal/ProposalCard'
import { matchRelevantEntries, ProposalPanel } from '../../paper/ProposalPanel'
import { LibraryPanel } from '../../paper/LibraryPanel'
import { latexApi } from '@/lib/api/latex'
import { libraryApi, type LibraryEntry } from '@/lib/api/library'
import { paperProposalApi, type PaperProposal } from '@/lib/api/paperProposals'
import { setLocale } from '@/lib/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeEntry(i: number, overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    reference_id: `ref_${String(i).padStart(12, '0')}`,
    citation_key: `key${i}`,
    entry_type: 'article',
    title: `Paper Title ${i}`,
    authors: [`Author ${i}`],
    year: String(2020 + (i % 5)),
    venue: 'ICLR',
    volume: null,
    number: null,
    pages: null,
    publisher: null,
    doi: null,
    arxiv_id: null,
    url: null,
    abstract: null,
    keywords: null,
    fields: {},
    raw_bibtex: '',
    field_provenance: {},
    queries: [],
    retraction: null,
    verified: 'unverified',
    bib_files: ['refs.bib'],
    created_at: 1,
    updated_at: 1,
    ...overrides,
  }
}

describe('Phase 4A frontend regressions', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    setLocale('zh-CN')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('builds 3-level severity diagnostic decorations (error > warning > badbox)', () => {
    let state = EditorState.create({
      doc: 'line1\nline2\nline3\n',
      extensions: [diagnosticsField],
    })
    state = state.update({
      effects: setDiagnosticsEffect.of([
        { file: 'main.tex', line: 1, message: 'Overfull hbox', severity: 'badbox' },
        { file: 'main.tex', line: 1, message: 'Undefined control', severity: 'error' },
        { file: 'main.tex', line: 2, message: 'Citation undefined', severity: 'warning' },
        { file: 'main.tex', line: 3, message: 'Overfull hbox 12pt', severity: 'badbox' },
      ]),
    }).state

    const classes: string[] = []
    const iter = state.field(diagnosticsField).decos.iter()
    while (iter.value) {
      classes.push(String((iter.value.spec as { class?: string }).class ?? ''))
      iter.next()
    }
    expect(classes).toEqual([
      'cm-latex-diag-line cm-latex-diag-line-error',
      'cm-latex-diag-line cm-latex-diag-line-warning',
      'cm-latex-diag-line cm-latex-diag-line-badbox',
    ])
  })

  it('shows lightweight severity badges in LatexPreviewPane and toggles diagnostics without red failure wall', () => {
    const onJumpDiag = vi.fn()
    act(() => {
      root.render(
        <LatexPreviewPane
          pid="p1"
          title="Demo"
          engine="xelatex"
          building={false}
          dirty={false}
          outcome={{
            build_id: 'b123456',
            pid: 'p1',
            engine: 'xelatex',
            main: 'main.tex',
            status: 'ok',
            error: null,
            started_at: '2026-01-01T00:00:00Z',
            duration_ms: 80,
            digest: {},
            pdf_url: null,
            log_url: '/log',
          }}
          latest={undefined}
          builds={[]}
          previewState="ok"
          pdfUrl={null}
          pdfDownloadUrl={null}
          previewScroll={null}
          diagList={[
            { file: 'main.tex', line: 5, message: 'Citation undefined', severity: 'warning' },
            { file: 'main.tex', line: 12, message: 'Overfull \\hbox (14pt)', severity: 'badbox' },
          ]}
          active="main.tex"
          wordProfile="academic"
          wordExporting={false}
          wordResult={null}
          wordExportErr=""
          wordHistory={[]}
          onSelectWordProfile={vi.fn()}
          onRunWordExport={vi.fn()}
          onCloseWordResult={vi.fn()}
          onJumpDiag={onJumpDiag}
          onInverseSync={vi.fn()}
        />,
      )
    })

    // 0 错误时不默认铺开诊断面板，但顶部展示 0 错误 · 1 警告 与 1 溢出 徽标
    expect(container.querySelector('[data-testid="latex-diagnostics"]')).toBeNull()
    const summaryBtn = container.querySelector('[data-testid="latex-diag-badge-summary"]') as HTMLButtonElement
    const badboxBtn = container.querySelector('[data-testid="latex-diag-badge-badbox"]') as HTMLButtonElement
    expect(summaryBtn.textContent).toContain('0 错误 · 1 警告')
    expect(badboxBtn.textContent).toContain('1 溢出')

    act(() => {
      badboxBtn.click()
    })
    const diagBox = container.querySelector('[data-testid="latex-diagnostics"]')
    expect(diagBox).not.toBeNull()
    const jumpBtn = diagBox!.querySelector('li button') as HTMLButtonElement
    act(() => {
      jumpBtn.click()
    })
    expect(onJumpDiag).toHaveBeenCalledWith('main.tex', 12)
  })

  it('passes selected venue_preset in LatexPreflight submission-readiness mode', async () => {
    vi.spyOn(latexApi, 'getPreflight').mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
    const runSpy = vi.spyOn(latexApi, 'runPreflight').mockResolvedValue({
      report: {
        schema: 'paper-studio/latex-preflight@1',
        project_id: 'p1',
        ruleset_id: 'submission-readiness',
        ruleset_version: '1',
        generated_at: '2026-01-01T00:00:00Z',
        digest: { 'main.tex': 'abc' },
        digest_sha: 'abcdef123456',
        items: [],
        venue_preset: 'neurips',
        venue_preset_label: 'NeurIPS（9 页正文）',
      },
      expired: false,
      superseded: false,
      current: { digest_sha: 'abcdef123456' },
    })

    await act(async () => {
      root.render(<LatexPreflight pid="p1" canEdit />)
    })

    const rulesetSel = container.querySelector('[data-testid="latex-preflight-ruleset"]') as HTMLSelectElement
    await act(async () => {
      rulesetSel.value = 'submission-readiness'
      rulesetSel.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const presetSel = container.querySelector('[data-testid="latex-preflight-venue-preset"]') as HTMLSelectElement
    expect(presetSel).not.toBeNull()
    await act(async () => {
      presetSel.value = 'neurips'
      presetSel.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const runBtn = container.querySelector('[data-testid="latex-preflight-run"]') as HTMLButtonElement
    await act(async () => {
      runBtn.click()
    })

    expect(runSpy).toHaveBeenCalledWith('p1', { ruleset: 'submission-readiness', venue_preset: 'neurips' })
  })

  it('highlights unknown_citations in ProposalCard and requires ack before apply', () => {
    const proposal: PaperProposal = {
      proposal_id: 'pp_1',
      mode: 'latex',
      action: 'writing',
      instruction: 'draft',
      anchor: {
        file: 'main.tex',
        base_sha: '12345678',
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: '',
        insert: true,
      },
      suggested_text: 'Prior work \\cite{hallucinated2029} shows gains.',
      rationale: 'Added reference',
      model: 'gpt-test',
      created_by: 'u',
      created_at: 1,
      updated_at: 1,
      status: 'pending',
      protection_flags: ['citations', 'unknown_citations'],
      unknown_citations: ['hallucinated2029'],
      error: null,
      applied_at: null,
      applied_text: null,
      applied_by: null,
    }

    act(() => {
      root.render(
        <ul>
          <ProposalCard
            p={proposal}
            activePath="main.tex"
            expanded
            onToggle={vi.fn()}
            canEdit
            onToggleAck={vi.fn()}
            batchChecked={false}
            onBatchCheck={vi.fn()}
            showBatch={false}
            onLocate={vi.fn()}
            onApply={vi.fn()}
            onReject={vi.fn()}
            editing={false}
            onStartEdit={vi.fn()}
            editedText=""
            onEditedText={vi.fn()}
            onCancelEdit={vi.fn()}
            onApplyEdited={vi.fn()}
          />
        </ul>,
      )
    })

    const warnBox = container.querySelector('[data-testid="proposal-unknown-cites-pp_1"]')
    expect(warnBox).not.toBeNull()
    expect(warnBox!.textContent).toContain('hallucinated2029')
    const applyBtn = container.querySelector('[data-testid="proposal-apply-pp_1"]') as HTMLButtonElement
    expect(applyBtn.disabled).toBe(true)
  })

  it('searches beyond 30 entries and auto-matches relevant references in ProposalPanel', async () => {
    const entries = Array.from({ length: 40 }, (_, idx) =>
      makeEntry(idx + 1, {
        title: idx === 37 ? 'Sparse Attention for Long Context Transformers' : `Generic Study ${idx + 1}`,
      }),
    )
    expect(matchRelevantEntries(entries, 'We evaluate sparse attention on long context transformers', 6)[0]?.citation_key).toBe('key38')

    vi.spyOn(paperProposalApi, 'list').mockResolvedValue({ proposals: [] })
    vi.spyOn(libraryApi, 'get').mockResolvedValue({
      mode: 'bib',
      schema_version: 1,
      entries,
      diagnostics: {
        duplicate_keys: [],
        fuzzy_duplicates: [],
        missing_fields: [],
        undefined_in_tex: [],
        uncited_entries: [],
        parse_errors: [],
      },
      bib_files: ['refs.bib'],
      cite_style: { style: 'plain', command: 'cite', detected_from: 'main.tex' },
      source_labels: {},
    })

    await act(async () => {
      root.render(
        <ProposalPanel
          pid="p1"
          canEdit
          activePath="main.tex"
          dirty={false}
          saving={false}
          getSelection={() => ({
            text: 'Sparse attention transformers',
            doc: 'Sparse attention transformers',
            from: 0,
            to: 29,
          })}
          applyProposal={vi.fn(() => ({ ok: true as const, reason: 'unique' as const }))}
          revertProposal={vi.fn(() => ({ ok: true as const, reason: 'unique' as const }))}
          locateProposal={vi.fn()}
        />,
      )
    })

    const autoBtn = container.querySelector('[data-testid="proposal-cite-automatch"]') as HTMLButtonElement
    await act(async () => {
      autoBtn.click()
    })
    const picker = container.querySelector('[data-testid="proposal-cite-picker"]')
    expect(picker).not.toBeNull()
    expect(picker!.textContent).toContain('key38')
    expect(container.querySelector('[data-testid="proposal-cite-picker-toggle"]')!.textContent).toContain('(1/6)')
  })

  it('supports status filter pills, cite counts, full editing, and tags in LibraryPanel', async () => {
    const e1 = makeEntry(1, {
      citation_key: 'cited2024',
      title: 'Cited PDF Paper',
      tags: ['core'],
      pdf: { has_pdf: true, filename: 'a.pdf', pages: 8, size: 1000, text_chars: 500, uploaded_at: 1 },
    })
    const e2 = makeEntry(2, { citation_key: 'uncited2024', title: 'Uncited Paper' })
    vi.spyOn(libraryApi, 'get').mockResolvedValue({
      mode: 'bib',
      schema_version: 1,
      entries: [e1, e2],
      cite_counts: { cited2024: 3, uncited2024: 0 },
      diagnostics: {
        duplicate_keys: [],
        fuzzy_duplicates: [],
        missing_fields: [],
        undefined_in_tex: [],
        uncited_entries: ['uncited2024'],
        parse_errors: [],
      },
      bib_files: ['refs.bib'],
      cite_style: { style: 'plain', command: 'cite', detected_from: 'main.tex' },
      source_labels: {},
    })
    vi.spyOn(libraryApi, 'getVerify').mockResolvedValue({
      checked_at: null,
      total: 0,
      batch_size: 0,
      truncated: false,
      max_batch: 25,
      counts: { verified: 0, mismatch: 0, retracted: 0, unverified: 0, error: 0 },
      items: [],
    })

    await act(async () => {
      root.render(<LibraryPanel pid="p1" canEdit onInsertCitations={vi.fn()} />)
    })

    expect(container.querySelector('[data-testid="library-cite-count-cited2024"]')!.textContent).toContain('引用 3 次')
    expect(container.querySelector('[data-testid="library-cite-count-uncited2024"]')!.textContent).toContain('未引用')

    const pdfFilter = container.querySelector('[data-testid="library-filter-has_pdf"]') as HTMLButtonElement
    await act(async () => {
      pdfFilter.click()
    })
    expect(container.textContent).toContain('Cited PDF Paper')
    expect(container.textContent).not.toContain('Uncited Paper')
  })
})
