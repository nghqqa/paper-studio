// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DeadlineCalendar } from '@/components/dashboard/DeadlineCalendar'
import { SharedAssetsView } from '@/components/dashboard/SharedAssetsView'
import { PublishLatexDialog } from '@/components/figures/PublishLatexDialog'
import { computeWholeDocBreakdown } from '@/components/latex/editorEnhancements'
import { ProjectContentIndex, replaceMatchesInText } from '@/components/latex/editorSearch'
import { resolveLatexDefinitionAtPos } from '@/components/latex/latexHoverAndDiagnostics'
import { LatexHistory } from '@/components/latex/LatexHistory'
import { LatexStatusBar } from '@/components/latex/parts/LatexStatusBar'
import { RebuttalPanel } from '@/components/rebuttal/RebuttalPanel'
import { latexApi } from '@/lib/api/latex'
import { figuresApi, type ProjectFigure } from '@/lib/api/projectFigures'
import { rebuttalApi } from '@/lib/api/rebuttal'
import { sharedAssetsApi } from '@/lib/api/sharedAssets'
import type { ProjectSummary } from '@/lib/types'

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

function render(el: ReactElement) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(el))
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount())
    root = null
  }
  host?.remove()
  host = null
  vi.restoreAllMocks()
})

describe('Phase 4B researcher workflow features', () => {
  it('computes net word count breakdown and renders status bar popover', async () => {
    const mainTex = [
      '\\documentclass{article}',
      '\\usepackage{amsmath}',
      '\\begin{document}',
      '\\begin{abstract}',
      'This abstract summarizes our method.',
      '\\end{abstract}',
      '\\section{Introduction}',
      'We propose a fast algorithm \\cite{foo2024}.',
      '\\begin{equation} E = mc^2 \\end{equation}',
      '\\begin{figure}\\caption{Overview}\\end{figure}',
      '\\input{sections/exp}',
      '\\end{document}',
    ].join('\n')
    const expTex = [
      '\\section{Experiments}',
      '\\begin{table}\\caption{Results}\\end{table}',
      'Experimental evaluation shows strong gains.',
    ].join('\n')
    const idx = new ProjectContentIndex({
      list: async () => ({
        files: [
          { path: 'main.tex', size: mainTex.length, editable: true },
          { path: 'sections/exp.tex', size: expTex.length, editable: true },
        ],
      }),
      read: async (p) => ({ path: p, content: p === 'main.tex' ? mainTex : expTex }),
    })
    await idx.ensure()
    const breakdown = computeWholeDocBreakdown('main.tex', idx, 'main.tex', mainTex)
    expect(breakdown).not.toBeNull()
    expect(breakdown!.hasAbstract).toBe(true)
    expect(breakdown!.abstractWords).toBe(5)
    expect(breakdown!.counts).toEqual({ equations: 1, figures: 1, tables: 1 })
    expect(breakdown!.sections.map((s) => s.title)).toEqual(['Introduction', 'Experiments'])

    const onJumpSection = vi.fn()
    render(
      <LatexStatusBar
        active="main.tex"
        dirty={false}
        building={false}
        latest={undefined}
        staleNow={false}
        wordBreakdown={breakdown}
        onJumpToLine={() => {}}
        onJumpSection={onJumpSection}
      />,
    )
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="latex-wordcount-trigger"]')!
    expect(trigger).not.toBeNull()
    act(() => trigger.click())
    expect(document.querySelector('[data-testid="latex-wordcount-popover"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="latex-wc-sections"]')?.textContent).toContain('Experiments')
  })

  it('supports multi-hit, case/whole-word/ignore-comment search, liveOverrides, replace, and go-to-definition', async () => {
    const idx = new ProjectContentIndex({
      list: async () => ({
        files: [
          { path: 'main.tex', size: 100, editable: true },
          { path: 'sec.tex', size: 100, editable: true },
          { path: 'refs.bib', size: 100, editable: true },
        ],
      }),
      read: async (p) => ({
        path: p,
        content:
          p === 'main.tex'
            ? 'foo Foo foobar % foo\n\\input{sec}\n\\ref{fig:arch} \\cite{smith2024}'
            : p === 'sec.tex'
              ? '\\section{Method}\n\\label{fig:arch}\n'
              : '@article{smith2024,\n  title={Paper}\n}\n',
      }),
    })
    await idx.ensure()

    // 单行多命中 + 忽略注释 + 全词 + 大小写
    const hits = idx.searchAll('foo', { caseSensitive: true, wholeWord: true, ignoreComments: true })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ path: 'main.tex', line: 1, col: 1 })

    // 合并未保存 liveOverrides
    const liveHits = idx.searchAll('liveNeedle', { liveOverrides: { 'main.tex': 'hello liveNeedle liveNeedle' } })
    expect(liveHits).toHaveLength(2)

    // 精准替换（忽略注释）
    const rep = replaceMatchesInText('foo and foo % foo', 'foo', 'bar', { ignoreComments: true })
    expect(rep).toEqual({ next: 'bar and bar % foo', count: 2 })

    // Ctrl+Click 定义跳转解析
    const files = [
      { path: 'main.tex', size: 100, editable: true },
      { path: 'sec.tex', size: 100, editable: true },
      { path: 'refs.bib', size: 100, editable: true },
    ]
    const refTarget = resolveLatexDefinitionAtPos('See \\ref{fig:arch}.', 12, {
      activePath: 'main.tex',
      contentIndex: idx,
      files,
    })
    expect(refTarget).toEqual({ kind: 'label', file: 'sec.tex', line: 2, key: 'fig:arch' })

    const incTarget = resolveLatexDefinitionAtPos('\\input{sec}', 9, {
      activePath: 'main.tex',
      contentIndex: idx,
      files,
    })
    expect(incTarget).toEqual({ kind: 'include', file: 'sec.tex', line: 1, key: 'sec' })

    const citeTarget = resolveLatexDefinitionAtPos('As in \\cite{smith2024}.', 15, {
      activePath: 'main.tex',
      contentIndex: idx,
      files,
    })
    expect(citeTarget).toEqual({ kind: 'cite', file: 'refs.bib', line: 1, key: 'smith2024' })
  })

  it('PublishLatexDialog offers vector SVG option for diagrams with has_svg', async () => {
    const pubSpy = vi.spyOn(figuresApi, 'publishLatex').mockResolvedValue({
      ok: true,
      path: 'figures/arch.svg',
      stem: 'arch',
      format: 'svg',
      snippet: '\\includesvg{figures/arch}',
    })
    const fig: ProjectFigure = {
      id: 'fig-1-abcdef',
      name: 'arch',
      kind: 'diagram',
      has_svg: true,
      version: 1,
      created_at: 1,
      bytes: 100,
    }
    render(<PublishLatexDialog pid="p1" figure={fig} onClose={() => {}} onPublished={() => {}} />)
    const sel = document.querySelector<HTMLSelectElement>('[data-testid="publish-latex-format"]')!
    expect(sel).not.toBeNull()
    expect(sel.value).toBe('svg')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="publish-latex-confirm"]')!.click()
    })
    expect(pubSpy).toHaveBeenCalledWith('p1', 'fig-1-abcdef', { stem: 'arch', overwrite: false, format: 'svg' })
  })

  it('RebuttalPanel tracks character budget and flags over-budget replies', async () => {
    vi.spyOn(rebuttalApi, 'load').mockResolvedValue({
      updated_at: null,
      round: 1,
      warnings: [],
      items: [
        {
          id: 'rb-1',
          reviewer: 'Reviewer 1',
          category: 'major',
          text: 'Need more ablations.',
          status: 'drafted',
          location: null,
          response: 'A'.repeat(4600),
          edits_summary: '',
          ai_draft: null,
          updated_at: null,
          round: 1,
        },
      ],
    })
    vi.spyOn(rebuttalApi, 'rounds').mockResolvedValue({ rounds: [] })

    render(<RebuttalPanel pid="p1" canEdit activeFile="main.tex" cursorLine={1} onJump={() => {}} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const preset = document.querySelector<HTMLSelectElement>('[data-testid="rebuttal-budget-preset"]')!
    expect(preset).not.toBeNull()
    await act(async () => {
      preset.value = 'cvpr'
      preset.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(document.querySelector('[data-testid="rebuttal-budget-over"]')).not.toBeNull()
  })

  it('LatexHistory supports comparing two arbitrary milestones/versions', async () => {
    vi.spyOn(latexApi, 'history').mockResolvedValue([
      { sha: 'bbb2222222', at: 200, author: 'a', message: 'R1', files: 1, added: 5, deleted: 1, milestones: ['R1'] },
      { sha: 'aaa1111111', at: 100, author: 'a', message: 'Init', files: 1, added: 10, deleted: 0, milestones: ['Init'] },
    ])
    vi.spyOn(latexApi, 'listDiffs').mockResolvedValue({ available: true, items: [] })
    const diffSpy = vi.spyOn(latexApi, 'historyDiff').mockResolvedValue({ a: 'aaa1111111', b: 'bbb2222222', diff: '+new line' })
    const genSpy = vi.spyOn(latexApi, 'generateDiffPdf').mockResolvedValue({
      diff_id: 'd1',
      pid: 'p1',
      status: 'ok',
      engine: 'xelatex',
      base_sha: 'aaa1111111',
      target_sha: 'bbb2222222',
      base_label: 'Init',
      target_label: 'R1',
      created_at: 300,
      elapsed_ms: 120,
      error: '',
      pdf_url: '/api/projects/p1/latex/diffs/d1/pdf',
    })

    render(<LatexHistory pid="p1" canEdit onRestore={async () => null} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const opts = document.querySelectorAll<HTMLButtonElement>('[role="option"]')
    await act(async () => {
      opts[1].click()
    })
    const targetSelect = document.querySelector<HTMLSelectElement>('[data-testid="latex-history-target-select"]')!
    expect(targetSelect).not.toBeNull()
    await act(async () => {
      targetSelect.value = 'bbb2222222'
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(diffSpy).toHaveBeenCalledWith('p1', 'aaa1111111', 'bbb2222222')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="latex-diff-pdf-btn"]')!.click()
    })
    expect(genSpy).toHaveBeenCalledWith('p1', 'aaa1111111', 'bbb2222222')
  })

  it('DeadlineCalendar renders sub-milestones and AoE tag; SharedAssetsView supports search and select-all', async () => {
    const now = new Date()
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const projects: ProjectSummary[] = [
      {
        id: 'p-multi',
        title: 'Multi Milestone Paper',
        mtime: 1,
        submission: {
          venue: 'ICLR',
          deadline: `${ym}-15`,
          abstract_deadline: `${ym}-10`,
          rebuttal_deadline: `${ym}-20`,
          aoe: true,
        },
      },
    ]
    render(<DeadlineCalendar projects={projects} />)
    expect(document.querySelector('[data-testid="deadline-pill-p-multi"]')?.textContent).toContain('(AoE)')
    expect(document.querySelector('[data-testid="deadline-pill-p-multi-abstract"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="deadline-pill-p-multi-rebuttal"]')).not.toBeNull()

    act(() => root!.unmount())
    host?.remove()

    vi.spyOn(sharedAssetsApi, 'listLibrary').mockResolvedValue({
      items: [
        {
          id: 's1',
          citation_key: 'vaswani2017',
          entry_type: 'inproceedings',
          title: 'Attention Is All You Need',
          authors: ['Vaswani'],
          year: '2017',
          venue: 'NeurIPS',
          doi: null,
          arxiv_id: null,
          url: null,
          abstract: null,
          raw_bibtex: '',
          tags: [],
          source_project: '',
          updated_at: 1,
        },
        {
          id: 's2',
          citation_key: 'he2016',
          entry_type: 'inproceedings',
          title: 'Deep Residual Learning',
          authors: ['He'],
          year: '2016',
          venue: 'CVPR',
          doi: null,
          arxiv_id: null,
          url: null,
          abstract: null,
          raw_bibtex: '',
          tags: [],
          source_project: '',
          updated_at: 2,
        },
      ],
    })
    vi.spyOn(sharedAssetsApi, 'listSnippets').mockResolvedValue({ items: [] })
    render(<SharedAssetsView />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const search = document.querySelector<HTMLInputElement>('[data-testid="shared-library-search"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(search, 'Attention')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('vaswani2017')
    expect(document.body.textContent).not.toContain('he2016')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-select-all-btn"]')!.click()
    })
    expect(document.body.textContent).toContain('已选 1 条')
  })
})
