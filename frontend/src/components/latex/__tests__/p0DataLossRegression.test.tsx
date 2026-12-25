// @vitest-environment jsdom
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { latexApi } from '@/lib/api/latex'
import { useLatexFileOps } from '../hooks/useLatexFileOps'
import { useLatexSession } from '../hooks/useLatexSession'
import { draftKey } from '../latexDraft'

vi.mock('@/lib/api/latex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/latex')>()
  return {
    ...actual,
    latexApi: {
      ...actual.latexApi,
      files: vi.fn(),
      read: vi.fn(),
      save: vi.fn(),
      builds: vi.fn(),
      build: vi.fn(),
      deleteFile: vi.fn(),
      renameFile: vi.fn(),
    },
  }
})

let root: Root | null = null
let host: HTMLDivElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.mocked(latexApi.builds).mockResolvedValue({ builds: [], latest_ok_build_id: null })
  vi.mocked(latexApi.build).mockResolvedValue({
    build_id: 'b1',
    pid: 'p1',
    engine: 'xelatex',
    main: 'main.tex',
    status: 'ok',
    error: null,
    started_at: '2026-01-01T00:00:00Z',
    duration_ms: 10,
    digest: {},
    diagnostics: [],
    pdf_url: null,
    log_url: '/log',
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  root = null
})

async function flush(n = 5) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('P0-F1: LaTeX 防丢稿与末文件状态清理回归测试', () => {
  it('600ms 防抖窗口内卸载组件，本地草稿仍同步落盘', async () => {
    vi.mocked(latexApi.files).mockResolvedValue({
      files: [{ path: 'main.tex', size: 10, editable: true }],
    })
    vi.mocked(latexApi.read).mockResolvedValue({ path: 'main.tex', content: 'init', sha: 'sha1' })
    vi.mocked(latexApi.save).mockImplementation(() => new Promise(() => {}))

    let apiRef: ReturnType<typeof useLatexSession> | null = null
    function Harness() {
      const s = useLatexSession({ pid: 'p1', main: 'main.tex', engine: 'xelatex', canEdit: true, userScope: 'u:alice' })
      useEffect(() => {
        apiRef = s
      })
      return null
    }

    await act(async () => root!.render(<Harness />))
    await flush()
    expect(apiRef!.active).toBe('main.tex')

    // 立即编辑并在 <600ms 内卸载（不等待定时器触发）
    act(() => {
      apiRef!.ctrl.edit('unsaved-before-unmount')
    })
    expect(window.localStorage.getItem(draftKey('u:alice', 'p1', 'main.tex'))).toBeNull()

    await act(async () => {
      root!.unmount()
    })
    root = null

    const raw = window.localStorage.getItem(draftKey('u:alice', 'p1', 'main.tex'))
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!).content).toBe('unsaved-before-unmount')
  })

  it('切文件先触发保存；保存失败时中止切换并保留原文件', async () => {
    vi.mocked(latexApi.files).mockResolvedValue({
      files: [
        { path: 'main.tex', size: 10, editable: true },
        { path: 'sec1.tex', size: 10, editable: true },
      ],
    })
    vi.mocked(latexApi.read).mockImplementation(async (_pid, rel) => ({
      path: rel,
      content: rel === 'main.tex' ? 'main-init' : 'sec1-init',
      sha: `sha-${rel}`,
    }))
    vi.mocked(latexApi.save).mockRejectedValue(new Error('network failed'))

    let apiRef: ReturnType<typeof useLatexSession> | null = null
    function Harness() {
      const s = useLatexSession({ pid: 'p2', main: 'main.tex', engine: 'xelatex', canEdit: true, userScope: 'u:bob' })
      useEffect(() => {
        apiRef = s
      })
      return null
    }

    await act(async () => root!.render(<Harness />))
    await flush()

    act(() => {
      apiRef!.ctrl.edit('edited-main')
    })

    let switched = true
    await act(async () => {
      switched = await apiRef!.openFile('sec1.tex')
    })
    await flush()

    expect(latexApi.save).toHaveBeenCalledWith('p2', 'main.tex', 'edited-main', 'sha-main.tex')
    expect(switched).toBe(false)
    expect(apiRef!.active).toBe('main.tex')
    expect(apiRef!.ctrl.getPath()).toBe('main.tex')
    expect(apiRef!.ctrl.getContent()).toBe('edited-main')
    expect(apiRef!.ctrl.isDirty()).toBe(true)
  })

  it('删除最后一个可编辑文件时清空 active 并重置控制器路径', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    let deleted = false
    vi.mocked(latexApi.files).mockImplementation(async () => ({
      files: deleted ? [] : [{ path: 'only.tex', size: 5, editable: true }],
    }))
    vi.mocked(latexApi.read).mockResolvedValue({ path: 'only.tex', content: 'solo', sha: 'sha-only' })
    vi.mocked(latexApi.deleteFile).mockImplementation(async () => {
      deleted = true
      return { deleted: 'only.tex', ok: true } as never
    })

    let sessionRef: ReturnType<typeof useLatexSession> | null = null
    let opsRef: ReturnType<typeof useLatexFileOps> | null = null
    function Harness() {
      const s = useLatexSession({ pid: 'p3', main: 'only.tex', engine: 'xelatex', canEdit: true, userScope: 'u:carol' })
      const ops = useLatexFileOps({
        pid: 'p3',
        active: s.active,
        files: s.files,
        ctrl: s.ctrl,
        draftStore: s.draftStore,
        userScope: 'u:carol',
        openFile: s.openFile,
        clearActive: s.clearActive,
        switchFile: s.switchFile,
        reloadFiles: s.reloadFiles,
        refreshIndex: s.refreshIndex,
      })
      useEffect(() => {
        sessionRef = s
        opsRef = ops
      })
      return null
    }

    await act(async () => root!.render(<Harness />))
    await flush()
    expect(sessionRef!.active).toBe('only.tex')
    expect(sessionRef!.ctrl.getPath()).toBe('only.tex')

    await act(async () => {
      await opsRef!.onDeleteFile('only.tex')
    })
    await flush()

    expect(latexApi.deleteFile).toHaveBeenCalledWith('p3', 'only.tex')
    expect(sessionRef!.active).toBeNull()
    expect(sessionRef!.ctrl.getPath()).toBeNull()
    expect(sessionRef!.ctrl.isDirty()).toBe(false)
  })
})
