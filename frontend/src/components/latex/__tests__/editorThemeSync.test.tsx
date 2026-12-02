// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { createRef, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStudio } from '@/store'
import { LatexEditorPane } from '../parts/LatexEditorPane'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const initial = useStudio.getInitialState()
let host: HTMLDivElement | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }))
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('dark')
  useStudio.setState(initial, true)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  host = null
  localStorage.clear()
  document.documentElement.classList.remove('dark')
  vi.restoreAllMocks()
})

async function mountPane() {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const st = EditorState.create({ doc: '\\section{Intro}' })
  await act(async () =>
    root!.render(
      <LatexEditorPane
        pid="p1"
        active="main.tex"
        openTabs={['main.tex']}
        files={[{ path: 'main.tex', size: 14, editable: true }]}
        docStats={{ cjk: 0, words: 1, lines: 1 }}
        canEdit
        saving={false}
        dirty={false}
        draftRestored={false}
        permLost={false}
        autoBuild
        building={false}
        storageOk
        symbolsOpen={false}
        hasPreviewBuild={false}
        st={st}
        viewRef={createRef()}
        mathPreview={null}
        onOpenCrossFileSearch={() => {}}
        onToggleSymbols={() => {}}
        onInsertSymbol={() => {}}
        onUploadedFile={() => {}}
        onLocateInPdf={() => {}}
      />,
    ),
  )
  return host
}

describe('LaTeX 源码编辑器全局主题实时联动', () => {
  it('浅色模式下即使存在遗留 localStorage 深色记录，也严格显示纸白主题', async () => {
    localStorage.setItem('paper-latex-editor-dark', '1')
    useStudio.setState({ theme: 'light' })
    const el = await mountPane()
    const cmHost = el.querySelector('[data-testid="latex-cm-host"]')!
    expect(cmHost.className).toContain('latex-editor-light')
    expect(cmHost.className).not.toContain('latex-editor-dark')
    expect(el.querySelector('.cm-content')?.getAttribute('aria-label')).toBe('LaTeX 源码编辑器：main.tex')
  })

  it('全局 theme 在 light / dark 之间切换时源码画布实时跟随', async () => {
    useStudio.setState({ theme: 'light' })
    const el = await mountPane()
    const cmHost = el.querySelector('[data-testid="latex-cm-host"]')!
    expect(cmHost.className).toContain('latex-editor-light')

    await act(async () => useStudio.getState().setTheme('dark'))
    expect(cmHost.className).toContain('latex-editor-dark')
    expect(cmHost.className).not.toContain('latex-editor-light')

    await act(async () => useStudio.getState().setTheme('light'))
    expect(cmHost.className).toContain('latex-editor-light')
    expect(cmHost.className).not.toContain('latex-editor-dark')
  })

  it('支持临时手动切换主题，且随后全局主题再次切换时自动恢复联动', async () => {
    useStudio.setState({ theme: 'light' })
    const el = await mountPane()
    const cmHost = el.querySelector('[data-testid="latex-cm-host"]')!
    const toggle = el.querySelector<HTMLButtonElement>('[data-testid="latex-editor-theme-toggle"]')!

    await act(async () => toggle.click())
    expect(cmHost.className).toContain('latex-editor-dark')

    await act(async () => useStudio.getState().setTheme('dark'))
    expect(cmHost.className).toContain('latex-editor-dark')

    await act(async () => useStudio.getState().setTheme('light'))
    expect(cmHost.className).toContain('latex-editor-light')
  })
})
