// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { MSG_SYNC, type WebSocketLike } from '../latexCollabClient'
import { useLatexCollab, type UseLatexCollabResult } from '../hooks/useLatexCollab'
import { useLatexReviewActions } from '../hooks/useLatexReviewActions'
import { paperProposalApi } from '@/lib/api/paperProposals'
import type { SaveBuildController } from '../saveBuild'

class FakeWS implements WebSocketLike {
  binaryType: BinaryType = 'arraybuffer'
  readyState = 0
  onopen: ((ev: Event) => unknown) | null = null
  onmessage: ((ev: MessageEvent) => unknown) | null = null
  onclose: ((ev: CloseEvent) => unknown) | null = null
  onerror: ((ev: Event) => unknown) | null = null
  sent: Uint8Array[] = []
  send(data: string | Blob | BufferSource): void {
    if (data instanceof Uint8Array) this.sent.push(new Uint8Array(data))
  }
  close(): void {
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }
  serverSync(text: string) {
    const serverDoc = new Y.Doc()
    serverDoc.getText('content').insert(0, text)
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_SYNC)
    syncProtocol.writeSyncStep2(enc, serverDoc)
    const bytes = encoding.toUint8Array(enc)
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    this.onmessage?.({ data: buf } as MessageEvent)
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code } as CloseEvent)
  }
}

describe('Phase 1 P0 frontend regressions', () => {
  it('keeps yCollab mounted across transient reconnecting after initial sync', () => {
    vi.useFakeTimers()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const sockets: FakeWS[] = []
    const origWS = globalThis.WebSocket
    class MockWS extends FakeWS {
      constructor() {
        super()
        sockets.push(this)
      }
    }
    globalThis.WebSocket = MockWS as unknown as typeof WebSocket

    let latest!: UseLatexCollabResult
    function Harness() {
      latest = useLatexCollab({
        pid: 'p1',
        active: 'main.tex',
        enabled: true,
        fileLoading: false,
        canWrite: true,
        userName: 'Alice',
        initialContent: '',
        reloadTick: 0,
      })
      return null
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(<Harness />)
      })
      expect(latest.extension).toBeNull()
      act(() => {
        sockets[0].open()
        sockets[0].serverSync('Hello world')
      })
      const firstExt = latest.extension
      expect(firstExt).not.toBeNull()
      expect(latest.isLive).toBe(true)

      // 断连进入 reconnecting：yCollab 必须保持同一引用不卸载
      act(() => {
        sockets[0].drop(1006)
      })
      expect(latest.status).toBe('reconnecting')
      expect(latest.extension).toBe(firstExt)
      expect(latest.isLive).toBe(true)

      // 推进重连计时器建立新 WS，若服务端拒绝 4403 则降级 fallback 并卸载 yCollab
      act(() => {
        vi.advanceTimersByTime(1500)
      })
      expect(sockets.length).toBeGreaterThanOrEqual(2)
      act(() => {
        sockets[1].drop(4403)
      })
      expect(latest.status).toBe('fallback')
      expect(latest.extension).toBeNull()
      expect(latest.isLive).toBe(false)
    } finally {
      act(() => root.unmount())
      host.remove()
      globalThis.WebSocket = origWS
      vi.useRealTimers()
    }
  })

  it('proposeFixFromDiag forces insert mode for writing action without clobbering preamble and truncates context to 400 chars', async () => {
    const longPara = 'A'.repeat(600)
    const doc = [
      '\\documentclass{article}',
      '\\begin{document}',
      longPara,
      '\\section{Conclusion}',
      'Final sentence.',
      '\\bibliography{refs}',
      '\\end{document}',
    ].join('\n')

    const genSpy = vi.spyOn(paperProposalApi, 'generateStream').mockResolvedValue({} as never)
    const ctrl = {
      getPath: () => 'main.tex',
      getContent: () => 'STALE CONTENT',
      snapshot: () => ({ savedSha: 'a'.repeat(64), dirty: false, saving: false, conflict: false, permLost: false }),
    } as unknown as SaveBuildController

    let actions!: ReturnType<typeof useLatexReviewActions>
    function Harness() {
      actions = useLatexReviewActions({
        pid: 'p1',
        ctrl,
        active: 'main.tex',
        canEdit: true,
        getLiveContent: () => doc,
        openFile: vi.fn().mockResolvedValue(undefined),
        refreshBuilds: vi.fn().mockResolvedValue(null),
        setPreviewBuildId: vi.fn(),
        setPreviewIsOld: vi.fn(),
        setOutcome: vi.fn(),
        setLoadErr: vi.fn(),
        onShowProposals: vi.fn(),
      })
      return null
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(<Harness />)
      })

      await act(async () => {
        await actions.proposeFixFromDiag({
          file: 'main.tex',
          line: null,
          message: '缺少伦理与基金声明',
          action: 'writing',
          instruction: '补写伦理声明段',
        })
      })

      expect(genSpy).toHaveBeenCalledTimes(1)
      const payload = genSpy.mock.calls[0][1]
      expect(payload.action).toBe('writing')
      expect(payload.original_text).toBe('')
      expect(payload.offset).toBe(doc.indexOf('\\bibliography{refs}'))
      expect((payload.context_before ?? '').length).toBeLessThanOrEqual(400)
      expect((payload.context_after ?? '').length).toBeLessThanOrEqual(400)
      expect((payload.context_after ?? '').startsWith('\\bibliography{refs}')).toBe(true)

      genSpy.mockClear()

      await act(async () => {
        await actions.proposeFixFromDiag({
          file: 'main.tex',
          line: 4,
          message: 'fix section title',
        })
      })
      const payload2 = genSpy.mock.calls[0][1]
      expect((payload2.context_before ?? '').length).toBeLessThanOrEqual(400)
      expect((payload2.context_after ?? '').length).toBeLessThanOrEqual(400)
      expect(payload2.original_text).toBe('\\section{Conclusion}')
    } finally {
      act(() => root.unmount())
      host.remove()
      genSpy.mockRestore()
    }
  })

  it('word bibliography number replacement matches both [n] and LNCS n. prefixes', () => {
    const re = /^(\s*)(?:\[\d+\]|\d+[.):])/
    expect('1. Zhang, W.: Paper.'.replace(re, '$1[3]')).toBe('[3] Zhang, W.: Paper.')
    expect('[1] Zhang, W.: Paper.'.replace(re, '$1[3]')).toBe('[3] Zhang, W.: Paper.')
    expect('  2) Adams, B.'.replace(re, '$1[5]')).toBe('  [5] Adams, B.')
  })
})
