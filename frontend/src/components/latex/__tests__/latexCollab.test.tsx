// @vitest-environment jsdom
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as awarenessProtocol from 'y-protocols/awareness'
import { yCollab } from 'y-codemirror.next'
import * as Y from 'yjs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyToView } from '@/components/paper/proposalApply'
import { ProposalCard } from '@/components/paper/proposal/ProposalCard'
import { paperProposalApi, type PaperProposal } from '@/lib/api/paperProposals'
import { mountCollabAligned } from '../hooks/useLatexEditorState'
import {
  buildCollabWsUrl,
  LatexCollabSession,
  type WebSocketLike,
} from '../latexCollabClient'
import { createInlineDiffExtension, setInlineDiffEffect } from '../latexInlineDiff'
import { buildHumanSuggestionPayload, createTrackChangesExtension } from '../latexTrackChanges'
import { LatexTopBar } from '../parts/LatexTopBar'
import { TrackChangesDraftBar } from '../parts/TrackChangesDraftBar'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let container: HTMLDivElement | null = null
let activeView: EditorView | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView ??= () => {}
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects ??= () =>
      ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} } as unknown as DOMRectList)
    Range.prototype.getBoundingClientRect ??= () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} } as DOMRect)
  }
})

afterEach(() => {
  activeView?.destroy()
  activeView = null
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  container?.remove()
  container = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

class FakeWebSocket implements WebSocketLike {
  binaryType: BinaryType = 'arraybuffer'
  readyState = 0
  onopen: ((ev: Event) => unknown) | null = null
  onmessage: ((ev: MessageEvent) => unknown) | null = null
  onclose: ((ev: CloseEvent) => unknown) | null = null
  onerror: ((ev: Event) => unknown) | null = null
  sent: Uint8Array[] = []
  closed = false

  send(data: string | Blob | BufferSource): void {
    if (data instanceof ArrayBuffer) {
      this.sent.push(new Uint8Array(data))
    } else if (ArrayBuffer.isView(data)) {
      this.sent.push(new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)))
    }
  }

  close(code?: number, reason?: string): void {
    this.closed = true
    this.readyState = 3
    this.onclose?.({ code: code ?? 1000, reason: reason ?? '' } as CloseEvent)
  }

  triggerOpen(): void {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }

  triggerClose(code: number): void {
    this.readyState = 3
    this.onclose?.({ code, reason: '' } as CloseEvent)
  }
}

describe('Phase 2D: Yjs WebSocket 协同与优雅降级', () => {
  it('buildCollabWsUrl 根据协议生成 ws/wss 地址并编码路径', () => {
    expect(buildCollabWsUrl('proj-1', 'sections/intro.tex', { protocol: 'http:', host: 'localhost:8000' })).toBe(
      'ws://localhost:8000/api/projects/proj-1/latex/collab?path=sections%2Fintro.tex',
    )
    expect(buildCollabWsUrl('proj-1', 'main.tex', { protocol: 'https:', host: 'paper.example.com' })).toBe(
      'wss://paper.example.com/api/projects/proj-1/latex/collab?path=main.tex',
    )
  })

  it('服务端关闭协同（4453）或断连超限后自动降级回 HTTP 乐观锁模式', () => {
    vi.useFakeTimers()
    const sockets: FakeWebSocket[] = []
    const statuses: string[] = []
    const fallbacks: string[] = []

    const sessionDisabled = new LatexCollabSession({
      url: 'ws://localhost:8000/api/projects/p1/latex/collab?path=main.tex',
      user: { name: '张三', color: '#2563eb' },
      canWrite: true,
      wsFactory: () => {
        const ws = new FakeWebSocket()
        sockets.push(ws)
        return ws
      },
      onState: (s) => statuses.push(s.status),
      onFallback: (r) => fallbacks.push(r),
    })

    sessionDisabled.connect()
    sockets[0].triggerClose(4453)
    expect(sessionDisabled.getStatus()).toBe('fallback')
    expect(fallbacks).toEqual(['disabled'])
    sessionDisabled.destroy()

    // 断连重试超限 → reconnecting → fallback
    const retrySockets: FakeWebSocket[] = []
    const retryFallbacks: string[] = []
    const sessionRetry = new LatexCollabSession({
      url: 'ws://localhost:8000/api/projects/p1/latex/collab?path=main.tex',
      user: { name: '李四', color: '#059669' },
      canWrite: true,
      maxReconnectAttempts: 1,
      wsFactory: () => {
        const ws = new FakeWebSocket()
        retrySockets.push(ws)
        return ws
      },
      onFallback: (r) => retryFallbacks.push(r),
    })
    sessionRetry.connect()
    retrySockets[0].triggerOpen()
    expect(sessionRetry.getStatus()).toBe('connected')

    retrySockets[0].triggerClose(1006)
    expect(sessionRetry.getStatus()).toBe('reconnecting')

    vi.advanceTimersByTime(1000)
    expect(retrySockets.length).toBe(2)
    retrySockets[1].triggerClose(1006)
    expect(sessionRetry.getStatus()).toBe('fallback')
    expect(retryFallbacks).toEqual(['disconnected'])
    sessionRetry.destroy()
  })

  it('yCollab 渲染远端协作者 Awareness 光标与姓名气泡', () => {
    const docLocal = new Y.Doc()
    const docRemote = new Y.Doc()
    const ytextLocal = docLocal.getText('content')
    docLocal.transact(() => ytextLocal.insert(0, 'Hello collaborative LaTeX world'))
    Y.applyUpdate(docRemote, Y.encodeStateAsUpdate(docLocal))

    const awLocal = new awarenessProtocol.Awareness(docLocal)
    awLocal.setLocalStateField('user', { name: '王同学', color: '#2563eb', colorLight: '#2563eb33' })

    const awRemote = new awarenessProtocol.Awareness(docRemote)
    awRemote.setLocalStateField('user', { name: '张导师', color: '#059669', colorLight: '#05966933' })
    const remoteText = docRemote.getText('content')
    awRemote.setLocalStateField('cursor', {
      anchor: Y.createRelativePositionFromTypeIndex(remoteText, 6),
      head: Y.createRelativePositionFromTypeIndex(remoteText, 19),
    })

    // 将远端 awareness 状态同步到本地
    const encoded = awarenessProtocol.encodeAwarenessUpdate(awRemote, [docRemote.clientID])
    awarenessProtocol.applyAwarenessUpdate(awLocal, encoded, 'remote')

    container = document.body.appendChild(document.createElement('div'))
    const state = EditorState.create({
      doc: ytextLocal.toString(),
      extensions: [yCollab(ytextLocal, awLocal, { undoManager: new Y.UndoManager(ytextLocal) })],
    })
    activeView = new EditorView({ state, parent: container })
    // 触发一次视图更新使 yRemoteSelections 计算初始远端选区装饰（真实运行中由 awareness change 事件触发）
    activeView.dispatch({})

    const caret = container.querySelector('.cm-ySelectionCaret')
    const info = container.querySelector('.cm-ySelectionInfo')
    expect(caret).not.toBeNull()
    expect(info?.textContent).toContain('张导师')

    awRemote.destroy()
    awLocal.destroy()
    docRemote.destroy()
    docLocal.destroy()
  })
})

describe('Phase 2D: 建议模式（Track Changes）与人工提案标识', () => {
  it('buildHumanSuggestionPayload 构造完整上下文与插入标记', () => {
    const payload = buildHumanSuggestionPayload({
      docText: 'We present a simple method for alignment.',
      from: 13,
      to: 19,
      insertedText: 'principled',
      file: 'main.tex',
      baseSha: 'abc123',
    })
    expect(payload).toEqual({
      mode: 'latex',
      file: 'main.tex',
      base_sha: 'abc123',
      original_text: 'simple',
      suggested_text: 'principled',
      offset: 13,
      context_before: 'We present a ',
      context_after: ' method for alignment.',
      insert: false,
    })
  })

  it('建议模式下用户输入被拦截（正式正文不变）并触发结构化人工建议回调', () => {
    const onSuggest = vi.fn()
    const ext = createTrackChangesExtension({
      isActive: () => true,
      getFile: () => 'main.tex',
      onSuggest,
    })

    container = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({
      state: EditorState.create({ doc: 'Original draft text.', extensions: [ext] }),
      parent: container,
    })
    activeView = view

    view.dispatch({
      changes: { from: 0, to: 8, insert: 'Revised' },
      userEvent: 'input.type',
    })

    // 正式正文保持不变
    expect(view.state.doc.toString()).toBe('Original draft text.')
    // 产出结构化建议负载
    expect(onSuggest).toHaveBeenCalledTimes(1)
    expect(onSuggest).toHaveBeenCalledWith(
      expect.objectContaining({
        file: 'main.tex',
        original_text: 'Original',
        suggested_text: 'Revised',
        offset: 0,
      }),
    )
  })

  it('LatexTopBar 呈现实时协同状态与 reviewer 锁定的建议模式开关', () => {
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => {
      root!.render(
        <LatexTopBar
          title="Demo Paper"
          engine="pdflatex"
          main="main.tex"
          canEdit={false}
          dirty={false}
          saving={false}
          building={false}
          permLost={false}
          autoBuild={false}
          sideTab={null}
          settingsOpen={false}
          files={[]}
          onShare={() => {}}
          onToggleSideTab={() => {}}
          onToggleAutoBuild={() => {}}
          onSaveNow={() => {}}
          onBuildNow={() => {}}
          onCancelBuild={() => {}}
          onToggleSettings={() => {}}
          onApplySettings={async () => {}}
          collabStatus="connected"
          collabPeerCount={3}
          trackChanges
          trackChangesLocked
          onToggleTrackChanges={() => {}}
        />,
      )
    })

    const status = container.querySelector('[data-testid="latex-collab-status"]')
    expect(status?.textContent).toContain('实时协同中 · 3 人')

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="latex-track-changes-toggle"]')
    expect(toggle?.disabled).toBe(true)
    expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    expect(toggle?.textContent).toContain('建议模式')
  })

  it('ProposalCard 对 origin=human 提案渲染「人工建议」标签与作者姓名', () => {
    const humanProp: PaperProposal = {
      proposal_id: 'pp_human_001',
      project_id: 'p1',
      mode: 'latex',
      origin: 'human',
      action: 'custom',
      instruction: '人工建议修订',
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'old wording',
      },
      suggested_text: 'new wording',
      rationale: '张导师的修订建议',
      model: 'human',
      created_by: '张导师',
      created_at: 1760000000,
      updated_at: 1760000000,
      status: 'pending',
      protection_flags: [],
      error: null,
      applied_at: null,
      applied_text: null,
      applied_by: null,
    }

    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => {
      root!.render(
        <ul>
          <ProposalCard
            p={humanProp}
            expanded={false}
            onToggle={() => {}}
            canEdit
            onToggleAck={() => {}}
            batchChecked={false}
            onBatchCheck={() => {}}
            showBatch={false}
            onLocate={() => {}}
            onApply={() => {}}
            onReject={() => {}}
            editing={false}
            onStartEdit={() => {}}
            editedText=""
            onEditedText={() => {}}
            onCancelEdit={() => {}}
            onApplyEdited={() => {}}
          />
        </ul>,
      )
    })

    expect(container.querySelector('[data-testid="proposal-origin-human-pp_human_001"]')?.textContent).toContain('人工建议')
    expect(container.textContent).toContain('张导师')
  })
})

describe('Phase 2D 修复回归：对齐挂载、纯删除 Inline Diff、reviewer 权限与 IME 草稿条', () => {
  it('mountCollabAligned 在挂载 yCollab 前严格对齐旧 EditorView 与房间最新 ytext（无重复或失步）', () => {
    const doc = new Y.Doc()
    const ytext = doc.getText('content')
    doc.transact(() => ytext.insert(0, 'Newer CRDT 协同文本'))
    const aw = new awarenessProtocol.Awareness(doc)
    const um = new Y.UndoManager(ytext)
    const collabComp = new Compartment()
    const historyComp = new Compartment()

    container = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Stale HTTP text',
        extensions: [collabComp.of([]), historyComp.of([])],
      }),
      parent: container,
    })
    activeView = view

    const aligned = mountCollabAligned(
      view,
      ytext,
      collabComp,
      historyComp,
      yCollab(ytext, aw, { undoManager: um }),
    )
    expect(aligned).toBe('Newer CRDT 协同文本')
    expect(view.state.doc.toString()).toBe('Newer CRDT 协同文本')
    expect(ytext.toString()).toBe('Newer CRDT 协同文本')

    um.destroy()
    aw.destroy()
    doc.destroy()
  })

  it('纯删除人工提案在行内 Inline Diff 渲染「建议删除」，采纳后正确删除原文并记账', async () => {
    const delProp: PaperProposal = {
      proposal_id: 'pp_del_001',
      project_id: 'proj_1',
      mode: 'latex',
      origin: 'human',
      action: 'custom',
      instruction: '人工建议修订',
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 6,
        context_before: 'Keep ',
        context_after: ' end.',
        original_text: 'obsolete clause ',
      },
      suggested_text: '',
      rationale: '导师建议删除冗余语句',
      model: 'human',
      created_by: '张导师',
      created_at: 1760000000,
      updated_at: 1760000000,
      status: 'pending',
      protection_flags: [],
      error: null,
      applied_at: null,
      applied_text: null,
      applied_by: null,
    }
    const setStatusSpy = vi.spyOn(paperProposalApi, 'setStatus').mockResolvedValue({
      proposal: { ...delProp, status: 'applied', applied_text: '' },
    })

    let viewRef: EditorView | null = null
    const ext = createInlineDiffExtension({
      onAccept: (p) => {
        const res = applyToView(viewRef, p.anchor, p.suggested_text, 'main.tex', 'main.tex', { currentPid: 'proj_1' })
        expect(res.ok).toBe(true)
        void paperProposalApi.setStatus('proj_1', p.proposal_id, 'applied', '')
      },
      onReject: vi.fn(),
      onRefine: vi.fn(),
    })

    container = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({
      state: EditorState.create({ doc: 'Keep obsolete clause end.', extensions: [ext.extension] }),
      parent: container,
    })
    activeView = view
    viewRef = view
    view.dispatch({
      effects: setInlineDiffEffect.of({
        proposals: [delProp],
        activePath: 'main.tex',
        canEdit: true,
      }),
    })

    expect(container.querySelector('[data-testid="inline-diff-del-hint-pp_del_001"]')?.textContent).toContain('建议删除')
    container.querySelector<HTMLButtonElement>('[data-testid="inline-diff-accept-pp_del_001"]')!.click()
    await Promise.resolve()

    expect(view.state.doc.toString()).toBe('Keep end.')
    expect(setStatusSpy).toHaveBeenCalledWith('proj_1', 'pp_del_001', 'applied', '')
  })

  it('reviewer 角色下行内 Inline Diff 不渲染采纳/拒绝/微调写按钮', () => {
    const prop: PaperProposal = {
      proposal_id: 'pp_ro_001',
      project_id: 'proj_1',
      mode: 'latex',
      origin: 'human',
      action: 'custom',
      instruction: null,
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'Draft sentence.',
      },
      suggested_text: 'Better sentence.',
      rationale: '理由说明',
      model: 'human',
      created_by: '审阅者',
      created_at: 1760000000,
      updated_at: 1760000000,
      status: 'pending',
      protection_flags: [],
      error: null,
      applied_at: null,
      applied_text: null,
      applied_by: null,
    }
    const ext = createInlineDiffExtension({
      onAccept: vi.fn(),
      onReject: vi.fn(),
      onRefine: vi.fn(),
    })
    container = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({
      state: EditorState.create({ doc: 'Draft sentence.', extensions: [ext.extension] }),
      parent: container,
    })
    activeView = view
    view.dispatch({
      effects: setInlineDiffEffect.of({
        proposals: [prop],
        activePath: 'main.tex',
        canEdit: false,
      }),
    })
    expect(container.querySelector('[data-testid="inline-diff-accept-pp_ro_001"]')).toBeNull()
    expect(container.querySelector('[data-testid="inline-diff-reject-pp_ro_001"]')).toBeNull()
    expect(container.querySelector('[data-testid="inline-diff-refine-pp_ro_001"]')).toBeNull()
    expect(container.querySelector('[data-testid="inline-diff-rationale-btn-pp_ro_001"]')).not.toBeNull()
  })

  it('建议模式区分粘贴/选区删除直出提案与 IME/键盘键入草稿框', () => {
    const onSuggest = vi.fn()
    const onOpenDraft = vi.fn()
    const ext = createTrackChangesExtension({
      isActive: () => true,
      getFile: () => 'main.tex',
      onSuggest,
      onOpenDraft,
    })
    container = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({
      state: EditorState.create({ doc: 'Hello world.', extensions: [ext] }),
      parent: container,
    })
    activeView = view

    // 1. IME 组合中间态：直接拦截，不发请求也不弹窗
    view.dispatch({
      changes: { from: 0, to: 0, insert: 'ni' },
      userEvent: 'input.type.compose',
    })
    expect(onSuggest).not.toHaveBeenCalled()
    expect(onOpenDraft).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe('Hello world.')

    // 2. 粘贴：一步直出 1 条提案
    view.dispatch({
      changes: { from: 6, to: 11, insert: 'LaTeX' },
      userEvent: 'input.paste',
    })
    expect(onSuggest).toHaveBeenCalledTimes(1)
    expect(onSuggest).toHaveBeenLastCalledWith(
      expect.objectContaining({ original_text: 'world', suggested_text: 'LaTeX' }),
    )

    // 3. 选中非空内容按删除：一步直出 1 条纯删除提案
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    view.dispatch({
      changes: { from: 0, to: 5, insert: '' },
      userEvent: 'delete.backward',
    })
    expect(onSuggest).toHaveBeenCalledTimes(2)
    expect(onSuggest).toHaveBeenLastCalledWith(
      expect.objectContaining({ original_text: 'Hello', suggested_text: '' }),
    )

    // 4. 键盘单字符键入：拦截并唤起整句草稿框，不直接发请求
    view.dispatch({
      changes: { from: 0, to: 0, insert: 'A' },
      userEvent: 'input.type',
    })
    expect(onSuggest).toHaveBeenCalledTimes(2)
    expect(onOpenDraft).toHaveBeenCalledTimes(1)
    expect(onOpenDraft).toHaveBeenCalledWith(
      expect.objectContaining({ file: 'main.tex', initialText: 'A', from: 0, to: 0 }),
    )
    expect(view.state.doc.toString()).toBe('Hello world.')
  })

  it('TrackChangesDraftBar 支持中文 IME 组合输入、回车提交与 Esc 取消', () => {
    const onSubmit = vi.fn()
    const onCancel = vi.fn()
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => {
      root!.render(
        <TrackChangesDraftBar
          draft={{
            file: 'main.tex',
            from: 0,
            to: 4,
            originalText: '旧句子',
            initialText: '旧句子',
            contextBefore: '',
            contextAfter: '',
            insert: false,
          }}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />,
      )
    })

    const input = container.querySelector<HTMLInputElement>('[data-testid="track-changes-draft-input"]')!
    const rationale = container.querySelector<HTMLInputElement>('[data-testid="track-changes-draft-rationale"]')!
    const form = container.querySelector<HTMLFormElement>('[data-testid="track-changes-draft-bar"]')!

    // 模拟 IME 组合期间提交：不得误发送
    act(() => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onSubmit).not.toHaveBeenCalled()

    // 组合结束并填写整句建议后提交
    act(() => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '更严谨的学术表述')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(rationale, '导师建议')
      rationale.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('更严谨的学术表述', '导师建议')

    // Esc 取消
    act(() => {
      form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
