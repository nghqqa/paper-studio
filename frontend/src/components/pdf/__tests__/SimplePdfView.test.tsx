// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const docEvents: string[] = []
let lastDocProps: {
  file: unknown
  onLoadSuccess?: (doc: unknown) => void
  onLoadError?: () => void
} | null = null

vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({
    file,
    children,
    onLoadSuccess,
    onLoadError,
  }: {
    file: unknown
    children?: ReactNode
    onLoadSuccess?: (doc: unknown) => void
    onLoadError?: () => void
  }) => {
    lastDocProps = { file, onLoadSuccess, onLoadError }
    return <div data-testid="mock-simple-doc" data-has-file={file ? '1' : '0'}>{children}</div>
  },
  Page: ({ pageNumber }: { pageNumber: number }) => (
    <div data-testid={`simple-page-${pageNumber}`}>p{pageNumber}</div>
  ),
}))

vi.mock('react-pdf/dist/Page/TextLayer.css', () => ({}))
vi.mock('react-pdf/dist/Page/AnnotationLayer.css', () => ({}))

import SimplePdfView from '../SimplePdfView'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root | null = null
let host: HTMLElement | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  docEvents.length = 0
  lastDocProps = null
  vi.restoreAllMocks()
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = null
  host?.remove()
  host = null
})

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('SimplePdfView', () => {
  it('switches URL safely without destroying the active doc before unmount', async () => {
    let resolveSecond!: (r: Response) => void
    const fetchMock = vi.fn((u: string) => {
      if (u === '/pdf/a.pdf') return Promise.resolve(new Response(new Uint8Array([1, 2]), { status: 200 }))
      return new Promise<Response>((res) => { resolveSecond = res })
    })
    vi.stubGlobal('fetch', fetchMock)

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<SimplePdfView url="/pdf/a.pdf" width={400} />)
    })
    await flush()

    const docA = {
      numPages: 2,
      destroy: vi.fn(async () => {
        docEvents.push('destroy-A')
      }),
    }
    await act(async () => {
      lastDocProps?.onLoadSuccess?.(docA)
    })
    expect(docA.destroy).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="simple-page-1"]')).not.toBeNull()

    // 切换 URL 到 b.pdf：keyed <Document> 卸载后仅销毁 docA 一次，且页面集重置
    await act(async () => {
      root!.render(<SimplePdfView url="/pdf/b.pdf" width={400} />)
    })
    await flush()
    expect(docA.destroy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="simple-page-1"]')).toBeNull()

    // b.pdf 加载完成后正常挂载
    await act(async () => {
      resolveSecond(new Response(new Uint8Array([3, 4]), { status: 200 }))
    })
    await flush()

    const docB = {
      numPages: 1,
      destroy: vi.fn(async () => {
        docEvents.push('destroy-B')
      }),
    }
    await act(async () => {
      lastDocProps?.onLoadSuccess?.(docB)
    })
    expect(docB.destroy).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="simple-page-1"]')).not.toBeNull()

    await act(async () => {
      root!.unmount()
      root = null
    })
    expect(docB.destroy).toHaveBeenCalledTimes(1)
    expect(docEvents).toEqual(['destroy-A', 'destroy-B'])
  })
})
