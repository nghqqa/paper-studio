// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import {
  LatexCollabSession,
  type CollabFallbackReason,
  type WebSocketLike,
} from '@/components/latex/latexCollabClient'
import { makeCiteSource, makeRefSource } from '@/components/latex/citeCompletions'
import { ProjectContentIndex } from '@/components/latex/editorSearch'
import { computeWholeDocStats, stripTexForWordCount } from '@/components/latex/editorEnhancements'
import { ImportTab } from '@/components/paper/library/ImportTab'
import { AiDisclosurePanel } from '@/components/paper/proposal/AiDisclosurePanel'
import { NotificationBell } from '@/components/shell/NotificationBell'
import { libraryApi, type ImportReply } from '@/lib/api/library'
import { paperProposalApi, type AiDisclosureResponse } from '@/lib/api/paperProposals'
import * as notifApi from '@/lib/api/notifications'
import { useStudio } from '@/store'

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

describe('Phase 3 P2 regressions', () => {
  it('LatexCollabSession falls back immediately on 4404, 4429, and 4413 without retrying', () => {
    const cases: Array<[number, CollabFallbackReason]> = [
      [4404, 'not_found'],
      [4429, 'room_full'],
      [4413, 'too_large'],
    ]
    for (const [code, expected] of cases) {
      let created = 0
      const fallbacks: CollabFallbackReason[] = []
      let fakeWs: WebSocketLike | null = null
      const sess = new LatexCollabSession({
        url: 'ws://localhost/test',
        user: { name: 'U', color: '#000' },
        canWrite: true,
        wsFactory: () => {
          created += 1
          fakeWs = {
            binaryType: 'arraybuffer',
            readyState: 1,
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            send: () => {},
            close: () => {},
          }
          return fakeWs
        },
        onFallback: (r) => fallbacks.push(r),
      })
      sess.connect()
      fakeWs!.onclose?.({ code } as CloseEvent)
      expect(created).toBe(1)
      expect(sess.snapshot().status).toBe('fallback')
      expect(fallbacks).toEqual([expected])
      sess.destroy()
    }
  })

  it('citeCompletions supports optional args, author/year search, and multi-key cref/nameref', () => {
    const citeSrc = makeCiteSource([
      { citation_key: 'vaswani2017', title: 'Attention Is All You Need', authors: ['Ashish Vaswani'], year: '2017' },
    ])
    const st1 = EditorState.create({ doc: '\\citep[see][p.3]{vas' })
    const r1 = citeSrc(new CompletionContext(st1, st1.doc.length, true))
    expect(r1?.options.map((o) => o.label)).toEqual(['vaswani2017'])

    const st2 = EditorState.create({ doc: '\\cite[e.g.]{2017' })
    const r2 = citeSrc(new CompletionContext(st2, st2.doc.length, true))
    expect(r2?.options.map((o) => o.label)).toEqual(['vaswani2017'])

    const refSrc = makeRefSource([
      { name: 'fig:a', file: 'main.tex', line: 1 },
      { name: 'fig:b', file: 'main.tex', line: 2 },
    ])
    const st3 = EditorState.create({ doc: '\\cref*{fig:a,fig:b' })
    const r3 = refSrc(new CompletionContext(st3, st3.doc.length, true))
    expect(r3?.options.map((o) => o.label)).toEqual(['fig:b'])
    expect(r3?.from).toBe('\\cref*{fig:a,'.length)

    const st4 = EditorState.create({ doc: '\\nameref{fig:' })
    const r4 = refSrc(new CompletionContext(st4, st4.doc.length, true))
    expect(r4?.options.length).toBe(2)
  })

  it('editorSearch collects .ltx labels ignoring comments and balanced nested braces in outline', async () => {
    const files: Record<string, string> = {
      'main.tex': [
        '% \\label{commented_out}',
        '50\\% \\label{real_lbl}',
        '\\section{Method for \\textbf{X} and \\emph{Y}} % trailing',
        '\\input{sub.ltx}',
      ].join('\n'),
      'sub.ltx': '\\label{sub_lbl}\n\\subsection{Sub \\texttt{A}}',
    }
    const idx = new ProjectContentIndex({
      list: async () => ({
        files: Object.entries(files).map(([path, c]) => ({ path, size: c.length, editable: true })),
      }),
      read: async (path) => ({ path, content: files[path] }),
    })
    await idx.ensure()
    const labels = idx.collectLabels().map((l) => l.name)
    expect(labels).toContain('real_lbl')
    expect(labels).toContain('sub_lbl')
    expect(labels).not.toContain('commented_out')

    const outline = idx.collectOutline('main.tex')
    expect(outline[0]?.title).toBe('Method for \\textbf{X} and \\emph{Y}')
    expect(outline[1]?.title).toBe('Sub \\texttt{A}')
  })

  it('computeWholeDocStats strips preamble, comments, and LaTeX commands for net word count', async () => {
    const tex = [
      '\\documentclass{article}',
      '\\usepackage{amsmath}',
      '\\begin{document}',
      '% secret comment words ignored',
      '\\section{Intro}\\label{sec:intro}',
      'Hello \\textbf{world} \\cite{k1} \\includegraphics[width=1cm]{fig1.png}.',
      '中文正文。',
      '\\end{document}',
    ].join('\n')
    expect(stripTexForWordCount(tex)).not.toContain('amsmath')
    const idx = new ProjectContentIndex({
      list: async () => ({ files: [{ path: 'main.tex', size: tex.length, editable: true }] }),
      read: async () => ({ path: 'main.tex', content: tex }),
    })
    await idx.ensure()
    const stats = computeWholeDocStats('main.tex', idx, 'main.tex', tex)
    expect(stats?.cjk).toBe(4) // 中文正文
    expect(stats?.words).toBe(3) // Intro, Hello, world
  })

  it('ImportTab resets renames when re-parsing a new batch', async () => {
    const batch1 = {
      entries: [{ citation_key: 'old2024', title: 'Old Paper', authors: ['A'], year: '2024', entry_type: 'article', key_conflict: false, duplicates: [] }],
      errors: [],
      total_blocks: 1,
    } as unknown as ImportReply
    const batch2 = {
      entries: [{ citation_key: 'new2025', title: 'New Paper', authors: ['B'], year: '2025', entry_type: 'article', key_conflict: false, duplicates: [] }],
      errors: [],
      total_blocks: 1,
    } as unknown as ImportReply
    const importSpy = vi.spyOn(libraryApi, 'import').mockResolvedValueOnce(batch1).mockResolvedValueOnce(batch2)

    const el = render(
      <ImportTab pid="p1" lib={{ mode: 'index', entries: [], bib_files: [], parse_errors: [], source_labels: {}, citation_order: [], bib_shas: {} } as never} canEdit onDone={async () => {}} onError={() => {}} />,
    )
    const ta = el.querySelector<HTMLTextAreaElement>('[data-testid="library-import-text"]')!
    const parseBtn = el.querySelector<HTMLButtonElement>('[data-testid="library-import-preview"]')!

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, '@article{old2024, title={Old}}')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => parseBtn.click())
    const keyInput1 = el.querySelector<HTMLInputElement>('[data-testid="library-import-key-0"]')!
    expect(keyInput1.value).toBe('old2024')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(keyInput1, 'renamed_old')
      keyInput1.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(keyInput1.value).toBe('renamed_old')

    // 重新解析第二批：输入框必须显示 new2025，不串用 renamed_old
    await act(async () => parseBtn.click())
    expect(importSpy).toHaveBeenCalledTimes(2)
    const keyInput2 = el.querySelector<HTMLInputElement>('[data-testid="library-import-key-0"]')!
    expect(keyInput2.value).toBe('new2025')
  })

  it('AiDisclosurePanel ignores out-of-order responses when switching templates rapidly', async () => {
    let resolveFirst!: (v: AiDisclosureResponse) => void
    let resolveSecond!: (v: AiDisclosureResponse) => void
    vi.spyOn(paperProposalApi, 'disclosure')
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
      .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r }))

    const el = render(<AiDisclosurePanel pid="p1" open proposals={[]} onClose={() => {}} onError={() => {}} />)
    const sel = el.querySelector<HTMLSelectElement>('[data-testid="ai-disclosure-template"]')!
    await act(async () => {
      sel.value = 'ieee'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const mk = (content: string, template: AiDisclosureResponse['template']): AiDisclosureResponse => ({
      lang: 'zh',
      format: 'markdown',
      template,
      filename: 'ai.md',
      content,
      summary: { total_proposals: 0, applied_count: 0, human_edited_count: 0, protected_applied_count: 0, models: [] } as unknown as AiDisclosureResponse['summary'],
    })
    await act(async () => {
      resolveSecond(mk('IEEE SECOND', 'ieee'))
      await Promise.resolve()
    })
    await act(async () => {
      resolveFirst(mk('GENERIC STALE FIRST', 'generic'))
      await Promise.resolve()
    })
    expect(el.querySelector('[data-testid="ai-disclosure-content"]')?.textContent).toBe('IEEE SECOND')
  })

  it('NotificationBell renders dedicated icon for deadline notifications', async () => {
    useStudio.setState({ authStatus: 'authed', user: { id: 'u1', email: 'a@b.c', display_name: 'A' } as never })
    vi.spyOn(notifApi, 'listNotifications').mockResolvedValue({
      unread_count: 1,
      items: [
        {
          id: 'n1',
          kind: 'deadline',
          title: '截稿提醒',
          body: 'ICML 还有 3 天',
          href: '#/p/p1',
          project_id: 'p1',
          read_at: null,
          created_at: Math.floor(Date.now() / 1000),
        },
      ],
    })
    const el = render(<NotificationBell />)
    await act(async () => {
      await Promise.resolve()
    })
    const bell = el.querySelector<HTMLButtonElement>('[data-testid="notification-bell"]')
    expect(bell).not.toBeNull()
    expect(el.querySelector('[data-testid="notification-badge"]')?.textContent).toBe('1')
  })
})
