// @vitest-environment jsdom
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { StoreBootstrap } from '@/components/shell/StoreBootstrap'
import { LatexWorkbench } from '@/components/latex/LatexWorkbench'
import { useWordRefsBridge } from '@/components/word/useWordRefsBridge'
import { commentsApi } from '@/lib/api/comments'
import { latexApi } from '@/lib/api/latex'
import { readHashProjectQuery } from '@/lib/hash'
import { useStudio } from '@/store'

vi.mock('@/lib/api/latex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/latex')>()
  return {
    ...actual,
    latexApi: {
      ...actual.latexApi,
      files: vi.fn(),
      read: vi.fn(),
      builds: vi.fn(),
      docxExports: vi.fn(),
    },
  }
})

vi.mock('@/lib/api/comments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/comments')>()
  return {
    ...actual,
    commentsApi: {
      ...actual.commentsApi,
      comments: vi.fn(),
    },
  }
})

vi.mock('@/lib/api/refsPlugin', () => ({
  bridgeAlive: vi.fn().mockResolvedValue(false),
  refreshDocKey: vi.fn().mockResolvedValue(null),
  runRefsTaskAuto: vi.fn(),
}))

const initial = useStudio.getInitialState()
let root: Root | null = null
let host: HTMLDivElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (q) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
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
  useStudio.setState(initial, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  root = null
  window.location.hash = '#/'
})

async function flush(n = 5) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('P0-F2 / P0-F3 / P0-F6 回归测试', () => {
  it('StoreBootstrap：从 #/c/tok 跳回 #/ 时补执行 loadMe 并摆脱 unknown', async () => {
    window.location.hash = '#/c/public-token-1'
    useStudio.setState({ authStatus: 'unknown', user: null })
    const loadMeSpy = vi.spyOn(useStudio.getState(), 'loadMe').mockImplementation(async () => {
      useStudio.setState({ authStatus: 'anon', user: null })
    })
    const loadBootSpy = vi.spyOn(useStudio.getState(), 'loadBootstrap').mockResolvedValue(undefined)

    await act(async () => root!.render(<StoreBootstrap />))
    await flush()
    expect(loadMeSpy).not.toHaveBeenCalled()
    expect(useStudio.getState().authStatus).toBe('unknown')

    await act(async () => {
      window.location.hash = '#/'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await flush()

    expect(loadMeSpy).toHaveBeenCalledTimes(1)
    expect(loadBootSpy).toHaveBeenCalledTimes(1)
    expect(useStudio.getState().authStatus).toBe('anon')
  })

  it('useWordRefsBridge：拒绝非白名单 event.origin 的伪造 selection 消息，接受白名单 origin', async () => {
    let bridgeRef: ReturnType<typeof useWordRefsBridge> | null = null
    function Harness() {
      const br = useWordRefsBridge({
        pid: 'wp1',
        docKeyProp: 'dk-1',
        allowedOrigin: 'https://docs.example.com',
      })
      useEffect(() => {
        bridgeRef = br
      })
      return null
    }

    await act(async () => root!.render(<Harness />))
    await flush()

    // 伪造来源应被拒绝
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.attacker.test',
          data: { source: 'paper-studio-assistant', type: 'selection', text: 'EVIL_TEXT' },
        }),
      )
    })
    expect(bridgeRef!.selection).toBe('')

    // 白名单 ONLYOFFICE 来源应被接受
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://docs.example.com',
          data: { source: 'paper-studio-assistant', type: 'selection', text: 'LEGIT_SELECTION' },
        }),
      )
    })
    expect(bridgeRef!.selection).toBe('LEGIT_SELECTION')
  })

  it('通知深链 ?c=<cid> 打开 LaTeX 工作台自动切到批注栏并消费 query', async () => {
    window.location.hash = '#/p/p-deep?c=c-target-1'
    vi.mocked(latexApi.files).mockResolvedValue({
      files: [{ path: 'main.tex', size: 12, editable: true }],
    })
    vi.mocked(latexApi.read).mockResolvedValue({ path: 'main.tex', content: 'line1\nline2', sha: 'sha1' })
    vi.mocked(latexApi.builds).mockResolvedValue({ builds: [], latest_ok_build_id: null })
    vi.mocked(latexApi.docxExports).mockResolvedValue({ exports: [] })
    vi.mocked(commentsApi.comments).mockResolvedValue([
      {
        id: 'c-target-1',
        body: '请核对这一行',
        resolved: false,
        anchor: { file: 'main.tex', line: 2, line_start: 2, quote: 'line2' },
        author: { id: 'u2', name: '导师' },
        created_at: 1700000000,
        updated_at: 1700000000,
        replies: [],
      } as never,
    ])
    useStudio.setState({
      authStatus: 'off',
      project: {
        id: 'p-deep',
        title: '深链测试论文',
        mtime: 1,
        role: 'owner',
        settings: { source_format: 'latex', latex: { main: 'main.tex', engine: 'xelatex' } },
      } as never,
    })

    await act(async () => root!.render(<LatexWorkbench pid="p-deep" />))
    await flush(8)

    expect(host.querySelector('[data-testid="latex-comments"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="latex-comment-c-target-1"]')).not.toBeNull()
    expect(readHashProjectQuery()).toEqual({})
  })
})
