// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { analyzeProtectedChanges } from '@/components/paper/proposal/protectionCheck'
import { createTrackChangesExtension, type SuggestionDraft } from '@/components/latex/latexTrackChanges'
import { PasteImageDialog } from '@/components/latex/PasteImageDialog'
import { EntryDetail } from '@/components/paper/library/EntryDetail'
import { PublicLinksSection } from '@/components/collab-center/PublicLinksSection'
import { LatexHistory } from '@/components/latex/LatexHistory'
import { DeadlineCalendar } from '@/components/dashboard/DeadlineCalendar'
import { latexApi } from '@/lib/api/latex'
import { libraryApi, type LibraryEntry } from '@/lib/api/library'
import { useStudio } from '@/store'
import type { ProjectSummary } from '@/lib/types'
import type { PublicShareLink } from '@/types/public-share'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounts: Array<{ root: ReturnType<typeof createRoot>; el: HTMLDivElement }> = []

function render(node: React.ReactNode) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  act(() => {
    root.render(node)
  })
  mounts.push({ root, el })
  return el
}

afterEach(() => {
  while (mounts.length) {
    const m = mounts.pop()!
    act(() => m.root.unmount())
    m.el.remove()
  }
  vi.restoreAllMocks()
})

describe('Phase 2 P1 regressions', () => {
  it('protectionCheck detects equation/align, signed/scientific numbers, and starred multi-key cref/vref', () => {
    const orig = 'Delta is -2.5e-3 in \\begin{align}x = 1\\end{align} and \\cref*{fig:a,fig:b} with \\vref{tab:1}.'
    const same = 'Delta is -2.5e-3 in \\begin{align}x=1\\end{align} and \\cref*{fig:a,fig:b} with \\vref{tab:1}.'
    expect(analyzeProtectedChanges(orig, same)).toEqual([])

    const mutated = 'Delta is +2.5e-3 in \\begin{align}x = 2\\end{align} and \\cref*{fig:a} with \\vref{tab:2}.'
    const flags = analyzeProtectedChanges(orig, mutated)
    expect(flags).toContain('numbers')
    expect(flags).toContain('math')
    expect(flags).toContain('refs')
  })

  it('Track Changes uses empty initialText on delete, insertedText on replace, and opens draft on compositionstart', () => {
    const drafts: SuggestionDraft[] = []
    const ext = createTrackChangesExtension({
      isActive: () => true,
      getFile: () => 'main.tex',
      onSuggest: () => {},
      onOpenDraft: (d) => drafts.push(d),
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: 'hello world', extensions: [ext] }),
    })

    // 单字删除 -> initialText 必须为 ''
    view.dispatch({
      changes: { from: 4, to: 5, insert: '' },
      annotations: EditorState.transactionExtender ? undefined : undefined,
      userEvent: 'delete.backward',
    })
    expect(drafts.at(-1)?.initialText).toBe('')
    expect(drafts.at(-1)?.originalText).toBe('o')

    // 选区替换键入 -> initialText 必须为新键入字符
    view.dispatch({
      changes: { from: 0, to: 5, insert: 'H' },
      userEvent: 'input.type',
    })
    expect(drafts.at(-1)?.initialText).toBe('H')
    expect(drafts.at(-1)?.originalText).toBe('hello')

    // 中文 IME compositionstart 引导至草稿框
    const ev = new Event('compositionstart', { bubbles: true, cancelable: true })
    view.contentDOM.dispatchEvent(ev)
    expect(drafts.at(-1)?.initialText).toBe('')

    view.destroy()
    host.remove()
  })

  it('PasteImageDialog disables submit when target file exists and overwrite is unchecked', () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'diagram.png', { type: 'image/png' })
    render(
      <PasteImageDialog
        open
        onOpenChange={() => {}}
        pid="p1"
        initialFile={file}
        existingPaths={new Set(['figures/diagram.png'])}
        onUploaded={() => {}}
        onInsert={() => {}}
      />,
    )
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="paste-image-confirm"]')
    expect(btn).not.toBeNull()
    expect(btn?.disabled).toBe(true)
  })

  it('EntryDetail shows AI-suggested empty fields and offers Replace with Published Version in upgradeMode', async () => {
    const editSpy = vi.spyOn(libraryApi, 'editEntry').mockResolvedValue({ entry: {} as LibraryEntry, bib_sha: 'sha' })
    vi.spyOn(libraryApi, 'lookup').mockResolvedValue({
      candidates: [
        {
          candidate: {
            source: 'crossref',
            matched: true,
            query: 'Preprint Title',
            retraction: null,
            fields: {
              title: 'Preprint Title',
              entry_type: 'inproceedings',
              venue: 'NeurIPS',
              year: '2025',
              doi: '10.5555/neurips.2025',
              pages: '1-12',
            },
          },
          diff: [],
        },
      ],
      existing_reference_id: 'ref_1',
    })

    const entry: LibraryEntry = {
      reference_id: 'ref_1',
      citation_key: 'smith2024',
      entry_type: 'article',
      title: 'Preprint Title',
      authors: ['Alice Smith'],
      year: '2024',
      venue: 'arXiv preprint',
      volume: null,
      number: null,
      pages: null,
      publisher: null,
      doi: null,
      arxiv_id: '2401.00001',
      url: null,
      abstract: null,
      keywords: null,
      fields: { title: 'Preprint Title', year: '2024' },
      raw_bibtex: '@article{smith2024, title={Preprint Title}}',
      bib_files: ['refs.bib'],
      verified: 'unverified',
      field_provenance: {},
      suggested: { pages: '100-112' },
      suggested_model: 'gpt',
      retraction: null,
      queries: [],
      created_at: 1,
      updated_at: 1,
    }

    const el = render(
      <EntryDetail
        pid="p1"
        entry={entry}
        entries={[entry]}
        canEdit
        sourceLabels={{}}
        onChanged={async () => {}}
        onNotice={() => {}}
        onError={() => {}}
      />,
    )
    // 空字段但存在 AI 建议时仍渲染出来
    expect(el.textContent).toContain('100-112')

    // 点击「升级正式版」-> 出现「替换为正式出版版本」按钮并覆盖 entry_type/venue/doi/year/pages
    const upgradeBtn = el.querySelector<HTMLButtonElement>('[data-testid="library-upgrade-preprint-smith2024"]')
    expect(upgradeBtn).not.toBeNull()
    await act(async () => {
      upgradeBtn?.click()
    })
    const applyBtn = el.querySelector<HTMLButtonElement>('[data-testid="library-upgrade-apply-smith2024-0"]')
    expect(applyBtn).not.toBeNull()
    await act(async () => {
      applyBtn?.click()
    })
    expect(editSpy).toHaveBeenCalledWith(
      'p1',
      'ref_1',
      expect.objectContaining({
        entry_type: 'inproceedings',
        venue: 'NeurIPS',
        year: '2025',
        doi: '10.5555/neurips.2025',
        pages: '1-12',
      }),
    )
  })

  it('PublicLinksSection excludes expired links from active count and hides copy button', () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const links: PublicShareLink[] = [
      {
        token: 'tok-active',
        pid: 'p1',
        scope: 'comment',
        allow_download: false,
        expires_at: nowSec + 86400 * 5,
        revoked: false,
        visits: 2,
        last_visit_at: nowSec - 60,
        created_at: nowSec - 3600,
        created_by: { id: 'u1', display_name: 'Owner' },
      },
      {
        token: 'tok-expired',
        pid: 'p1',
        scope: 'read',
        allow_download: false,
        expires_at: nowSec - 3600,
        revoked: false,
        visits: 1,
        last_visit_at: null,
        created_at: nowSec - 86400,
        created_by: { id: 'u1', display_name: 'Owner' },
      },
    ]
    const el = render(
      <PublicLinksSection
        links={links}
        loading={false}
        unavailable={false}
        canManage
        onCreate={async () => null}
        onRevoke={() => {}}
      />,
    )
    expect(el.querySelector('[data-testid="collab-public-links-summary"]')?.textContent).toContain('1')
    expect(el.querySelector('[data-testid="collab-public-link-copy-tok-active"]')).not.toBeNull()
    expect(el.querySelector('[data-testid="collab-public-link-copy-tok-expired"]')).toBeNull()
  })

  it('LatexHistory disables Diff PDF for read-only users and flags outdated diff PDFs', async () => {
    vi.spyOn(latexApi, 'history').mockResolvedValue([
      { sha: 'sha_new1234', at: 2000, message: 'latest', author: 'A', files: 1, added: 1, deleted: 0, milestones: [] },
      { sha: 'sha_old1234', at: 1000, message: 'initial', author: 'A', files: 1, added: 1, deleted: 0, milestones: [] },
    ])
    vi.spyOn(latexApi, 'listDiffs').mockResolvedValue({
      available: true,
      items: [
        {
          diff_id: 'd1',
          pid: 'p1',
          engine: 'pdflatex',
          base_sha: 'sha_old1234',
          target_sha: 'work',
          base_label: 'sha_old1234',
          target_label: 'work',
          status: 'ok',
          error: null,
          elapsed_ms: 100,
          created_at: 1500,
          pdf_url: '/api/projects/p1/latex/diffs/d1/pdf',
        },
      ],
    })
    vi.spyOn(latexApi, 'historyDiff').mockResolvedValue({ a: 'sha_old1234', b: 'work', diff: '+new line\n' })

    const el = render(<LatexHistory pid="p1" canEdit={false} onRestore={async () => null} />)
    await act(async () => {
      await Promise.resolve()
    })
    const opts = Array.from(el.querySelectorAll<HTMLButtonElement>('button[role="option"]'))
    const row = opts.find((b) => b.textContent?.includes('sha_old')) ?? null
    expect(row).not.toBeNull()
    await act(async () => {
      row?.click()
    })
    const diffBtn = el.querySelector<HTMLButtonElement>('[data-testid="latex-diff-pdf-btn"]')
    expect(diffBtn?.disabled).toBe(true)
    expect(el.querySelector('[data-testid="latex-diff-stale"]')).not.toBeNull()
  })

  it('DeadlineCalendar renders accepted/published past-deadline projects without red overdue highlight', () => {
    const today = new Date()
    const y = today.getFullYear()
    const m = String(today.getMonth() + 1).padStart(2, '0')
    // 取本月 1 号且确保若今天是 1 号仍检查 accepted 不带 danger
    const pastDate = `${y}-${m}-01`
    const projects: ProjectSummary[] = [
      {
        id: 'p_acc',
        title: 'Accepted Paper',
        mtime: 1,
        source_format: 'latex',
        document_type: 'paper',
        submission: { venue: 'ICLR', stage: 'accepted', deadline: pastDate },
      } as unknown as ProjectSummary,
    ]
    const el = render(<DeadlineCalendar projects={projects} />)
    const pill = el.querySelector('[data-testid="deadline-pill-p_acc"]')
    expect(pill).not.toBeNull()
    expect(pill?.className).toContain('text-ok')
    expect(pill?.className).not.toContain('text-danger-fg')
  })

  it('store.openProject clears previous project and settings immediately when switching', async () => {
    useStudio.setState({
      pid: 'old_pid',
      project: { id: 'old_pid', title: 'Old', settings: { source_format: 'latex' } } as never,
      settings: { source_format: 'latex' } as never,
    })
    const p = useStudio.getState().openProject('new_pid')
    expect(useStudio.getState().pid).toBe('new_pid')
    expect(useStudio.getState().project).toBeNull()
    expect(useStudio.getState().settings).toBeNull()
    await p.catch(() => {})
  })
})
