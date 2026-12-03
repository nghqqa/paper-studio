// @vitest-environment jsdom
/**
 * LaTeX 工作台首屏加载门禁、防迟到响应覆盖与顶栏响应式结构测试。
 */
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStudio } from '@/store'
import { LatexWorkbench } from '../LatexWorkbench'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mockFiles = vi.fn()
const mockRead = vi.fn()
const mockSave = vi.fn()
const mockBuilds = vi.fn()
const mockBuild = vi.fn()
const mockDocxExports = vi.fn()

vi.mock('@/lib/api/latex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/latex')>()
  return {
    ...actual,
    latexApi: {
      ...actual.latexApi,
      files: (...args: unknown[]) => mockFiles(...args),
      read: (...args: unknown[]) => mockRead(...args),
      save: (...args: unknown[]) => mockSave(...args),
      builds: (...args: unknown[]) => mockBuilds(...args),
      build: (...args: unknown[]) => mockBuild(...args),
      docxExports: (...args: unknown[]) => mockDocxExports(...args),
    },
  }
})

let root: Root | null = null
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => false
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0)
})

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  mockBuilds.mockResolvedValue({ builds: [], latest_ok_build_id: null })
  mockBuild.mockResolvedValue({ build_id: 'b-1', status: 'ok', duration_ms: 120, diagnostics: [] })
  mockDocxExports.mockResolvedValue({ exports: [] })
  useStudio.setState((s) => ({
    project: {
      ...(s.project ?? ({} as NonNullable<typeof s.project>)),
      id: 'p-load',
      title: '首屏延迟测试工程',
      role: 'owner',
      settings: { source_format: 'latex', latex: { main: 'main.tex', engine: 'xelatex' } },
    } as typeof s.project,
    authStatus: 'off',
  }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root?.unmount())
  host.remove()
  root = null
})

function render(el: ReactElement) {
  act(() => root!.render(el))
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('LatexWorkbench 首屏加载门禁与顶栏布局', () => {
  it('main.tex 首次响应延迟期间：编辑器不可编辑且显示加载中（非已保存）；加载完成后可编辑保存', async () => {
    const mainRead = deferred<{ path: string; content: string; sha: string }>()
    mockFiles.mockResolvedValue({
      files: [{ path: 'main.tex', size: 64, editable: true, kind: 'tex' }],
    })
    mockRead.mockImplementation((_pid: string, rel: string) => {
      if (rel === 'main.tex') return mainRead.promise
      return Promise.resolve({ path: rel, content: '', sha: 'sha-empty' })
    })
    mockSave.mockResolvedValue({ sha: 'sha-v2' })

    render(<LatexWorkbench pid="p-load" />)
    await flush()

    // 1. 首次响应尚未返回：不得开放编辑，不得误显「已保存」
    const editState = document.querySelector('[data-testid="latex-edit-state"]')
    expect(editState?.textContent).toContain('加载中')
    expect(editState?.textContent).not.toContain('已保存')

    const cmHost = document.querySelector('[data-testid="latex-cm-host"]')
    expect(cmHost?.getAttribute('data-loading')).toBe('true')

    const cmContent = document.querySelector('.cm-content')
    expect(cmContent?.getAttribute('contenteditable')).toBe('false')

    const saveBtn = document.querySelector<HTMLButtonElement>('[data-testid="latex-save"]')
    expect(saveBtn?.disabled).toBe(true)

    // 2. 延迟响应返回：内容渲染完成、恢复可编辑，状态变为「已保存」
    mainRead.resolve({ path: 'main.tex', content: '\\documentclass{article}\nInitial', sha: 'sha-v1' })
    await flush()

    expect(document.querySelector('[data-testid="latex-cm-host"]')?.getAttribute('data-loading')).toBe('false')
    expect(document.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('true')
    expect(document.querySelector('.cm-content')?.textContent).toContain('Initial')
    expect(document.querySelector('[data-testid="latex-edit-state"]')?.textContent).toContain('已保存')
  })

  it('迟到的旧文件响应不得覆盖用户切换后已打开/编辑的文件', async () => {
    const slowMain = deferred<{ path: string; content: string; sha: string }>()
    mockFiles.mockResolvedValue({
      files: [
        { path: 'main.tex', size: 64, editable: true, kind: 'tex' },
        { path: 'sec1.tex', size: 32, editable: true, kind: 'tex' },
      ],
    })
    mockRead.mockImplementation((_pid: string, rel: string) => {
      if (rel === 'main.tex') return slowMain.promise
      return Promise.resolve({ path: 'sec1.tex', content: 'Section One Ready', sha: 'sha-sec1' })
    })

    render(<LatexWorkbench pid="p-load" />)
    await flush()

    // main.tex 仍在飞行中，用户先点击切换到 sec1.tex
    const sec1Item = document.querySelector<HTMLButtonElement>('[data-testid="latex-file-sec1.tex"]')
    expect(sec1Item).not.toBeNull()
    act(() => sec1Item!.click())
    await flush()

    expect(document.querySelector('.cm-content')?.textContent).toContain('Section One Ready')
    expect(document.querySelector('[data-testid="latex-cm-host"]')?.getAttribute('data-loading')).toBe('false')

    // 此时迟到的 main.tex 首次响应返回，不得覆盖当前 sec1.tex 内容
    slowMain.resolve({ path: 'main.tex', content: 'STALE MAIN CONTENT', sha: 'sha-stale' })
    await flush()

    expect(document.querySelector('.cm-content')?.textContent).toContain('Section One Ready')
    expect(document.querySelector('.cm-content')?.textContent).not.toContain('STALE MAIN CONTENT')
  })

  it('顶栏响应式分组结构完整：辅助工具可滚动且主操作（返回/保存/编译）位于独立可换行分组', async () => {
    mockFiles.mockResolvedValue({ files: [] })
    render(<LatexWorkbench pid="p-load" />)
    await flush()

    const topbar = document.querySelector('[data-testid="latex-topbar"]')
    const actions = document.querySelector('[data-testid="latex-topbar-actions"]')
    const secondary = topbar?.querySelector('[role="toolbar"]')
    const primary = document.querySelector('[data-testid="latex-topbar-primary"]')

    expect(topbar?.className).toContain('flex-wrap')
    expect(actions?.className).toContain('w-full')
    expect(actions?.className).toContain('min-w-0')
    expect(secondary?.className).toContain('overflow-x-auto')
    expect(primary?.className).toContain('flex-wrap')
    expect(primary?.querySelector('[data-testid="latex-back"]')).not.toBeNull()
    expect(primary?.querySelector('[data-testid="latex-save"]')).not.toBeNull()
    expect(primary?.querySelector('[data-testid="latex-build"]')).not.toBeNull()
  })
})
