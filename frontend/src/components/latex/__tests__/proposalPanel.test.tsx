import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ProposalPanel } from '@/components/paper/ProposalPanel'
import type { PaperProposal } from '@/lib/api/paperProposals'
import type { ApplyOutcome, AnchorLike } from '@/components/paper/proposalApply'
import { useStudio } from '@/store'

// @vitest-environment jsdom

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView ??= () => {}
})

function render(el: ReactElement) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root!.render(el))
}

beforeEach(() => {
  useStudio.setState({ toasts: [] })
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  useStudio.setState({ toasts: [] })
  vi.restoreAllMocks()
})

const BASE: PaperProposal = {
  proposal_id: 'pp_aaaaaaaaaaaa',
  mode: 'latex',
  action: 'polish',
  instruction: null,
  anchor: {
    file: 'main.tex',
    base_sha: '0'.repeat(64),
    offset: null,
    context_before: '前文。',
    context_after: '后文。',
    original_text: '这句需要润色。',
  },
  suggested_text: '这句已经润色。',
  rationale: '更流畅',
  model: 'm1',
  created_by: 'a@x',
  created_at: 1760000000,
  updated_at: 1760000000,
  status: 'pending',
  protection_flags: [],
  error: null,
  applied_at: null,
  applied_text: null,
  applied_by: null,
}

function mockListOnce(proposals: PaperProposal[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
    const u = String(url)
    if (u.includes('/paper-proposals') && !u.includes('/status')) {
      return new Response(JSON.stringify({ proposals }), { status: 200 })
    }
    return new Response(JSON.stringify({ proposal: proposals[0] }), { status: 200 })
  }))
}

const OK: ApplyOutcome = { ok: true, reason: 'unique' }

function baseProps(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    pid: 'p1',
    canEdit: true,
    activePath: 'main.tex',
    dirty: false,
    saving: false,
    getSelection: () => null,
    applyProposal: vi.fn((_a: AnchorLike, _s: string) => OK),
    revertProposal: vi.fn(() => OK),
    locateProposal: vi.fn(),
    ...overrides,
  } as unknown as React.ComponentProps<typeof ProposalPanel>
}

describe('ProposalPanel', () => {
  it('空列表：显示引导文案', async () => {
    mockListOnce([])
    render(<ProposalPanel {...baseProps()} />)
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-testid="proposal-list"]')!.textContent).toContain('暂无提案')
  })

  async function expandCard() {
    await act(async () => {
      ;(document.querySelector('button[aria-label="展开差异"]') as HTMLButtonElement).click()
      await Promise.resolve()
    })
  }

  it('待审阅卡：展示 diff、采纳走编辑器事务回调 + 状态上报', async () => {
    mockListOnce([BASE])
    const applyProposal = vi.fn((_a: AnchorLike, _s: string) => OK)
    const fetchMock = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/status')) return new Response(JSON.stringify({ proposal: { ...BASE, status: 'applied' } }), { status: 200 })
      return new Response(JSON.stringify({ proposals: [BASE] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProposalPanel {...baseProps({ applyProposal })} />)
    await act(async () => { await Promise.resolve() })
    const card = document.querySelector('[data-testid="proposal-pp_aaaaaaaaaaaa"]')!
    expect(card.textContent).toContain('这句需要润色。')
    await expandCard()
    const diff = document.querySelector('[data-testid="proposal-diff-pp_aaaaaaaaaaaa"]')!.textContent!
    expect(diff).toContain('这句')
    expect(diff).toContain('已经润色')
    // 采纳
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(applyProposal).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/status'), expect.objectContaining({ method: 'POST' }))
  })

  it('保护标记：未勾选确认时采纳按钮禁用', async () => {
    const flagged = { ...BASE, protection_flags: ['numbers', 'citations'] }
    mockListOnce([flagged])
    render(<ProposalPanel {...baseProps()} />)
    await act(async () => { await Promise.resolve() })
    await expandCard()
    const btn = document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-ack-pp_aaaaaaaaaaaa"]') as HTMLInputElement).click()
      await Promise.resolve()
    })
    expect((document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).disabled).toBe(false)
  })

  it('采纳失败（原文变化）：不上报 applied，提示重定位', async () => {
    mockListOnce([BASE])
    const applyProposal = vi.fn(() => ({ ok: false, reason: 'not_found' as const }))
    const fetchMock = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/status')) return new Response(JSON.stringify({ proposal: BASE }), { status: 200 })
      return new Response(JSON.stringify({ proposals: [BASE] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProposalPanel {...baseProps({ applyProposal })} />)
    await act(async () => { await Promise.resolve() })
    await expandCard()
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(applyProposal).toHaveBeenCalledTimes(1)
    // 上报的是 stale，不是 applied
    const statusCall = fetchMock.mock.calls.find((c: unknown[]) => String(c[0]).includes('/status'))
    expect(String(statusCall?.[0])).toContain('/status')
    expect(JSON.parse((statusCall?.[1] as unknown as RequestInit).body as string).status).toBe('stale')
    expect(document.querySelector('[data-testid="proposal-notice"]')!.textContent).toContain('原文已变化')
  })

  it('只读账号：不渲染采纳/拒绝按钮', async () => {
    mockListOnce([BASE])
    render(<ProposalPanel {...baseProps({ canEdit: false })} />)
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]')).toBeNull()
    expect(document.querySelector('[data-testid="proposal-reject-pp_aaaaaaaaaaaa"]')).toBeNull()
  })

  it('已处理记录里 applied 提案有撤销按钮', async () => {
    mockListOnce([{ ...BASE, status: 'applied', applied_at: 1760000100, applied_text: '这句已经润色。' }])
    render(<ProposalPanel {...baseProps()} />)
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-testid="proposal-undo-pp_aaaaaaaaaaaa"]')).not.toBeNull()
  })

  // ---- 修复验证闭环（v0.5） ----

  const FIX_PROP: PaperProposal = {
    ...BASE,
    action: 'custom',
    original: undefined,
    error_context: { file: 'main.tex', line: 12, message: 'Undefined control sequence' },
    linked_issue_id: 'issue01',
  } as unknown as PaperProposal

  const VER_OK = {
    at: 1760000200, build_id: 'b-ok-123', build_status: 'ok',
    before: [{ file: 'main.tex', line: 12, message: 'Undefined control sequence' }],
    after: [], resolved: true, issue_resolved: true,
  }

  it('修复类提案采纳后自动重编译验证并提示结果', async () => {
    const applied = { ...FIX_PROP, status: 'applied' as const, applied_at: 1760000100, verifications: [VER_OK] }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url)
      if (u.includes('/status')) return new Response(JSON.stringify({ proposal: { ...FIX_PROP, status: 'applied' } }), { status: 200 })
      return new Response(JSON.stringify({ proposals: u.includes('/x') ? [applied] : [FIX_PROP] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const verifyFix = vi.fn(async () => VER_OK)
    render(<ProposalPanel {...baseProps({ verifyFix })} />)
    await act(async () => { await Promise.resolve() })
    await expandCard()
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // 采纳后链式调用了验证
    expect(verifyFix).toHaveBeenCalledTimes(1)
    expect(verifyFix).toHaveBeenCalledWith('pp_aaaaaaaaaaaa')
    expect(document.querySelector('[data-testid="proposal-notice"]')!.textContent).toContain('目标编译错误已消失')
  })

  it('已处理记录：修复验证历史可回看 + 再次验证按钮', async () => {
    const applied = { ...FIX_PROP, status: 'applied' as const, applied_at: 1760000100, verifications: [VER_OK] }
    mockListOnce([applied])
    const verifyFix = vi.fn(async () => ({ ...VER_OK, at: 1760000300 }))
    render(<ProposalPanel {...baseProps({ verifyFix })} />)
    await act(async () => { await Promise.resolve() })
    const verifyBox = document.querySelector('[data-testid="proposal-verify-pp_aaaaaaaaaaaa"]')!
    expect(verifyBox.textContent).toContain('错误已消失')
    expect(verifyBox.textContent).toContain('Issue 已解决')
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-reverify-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(verifyFix).toHaveBeenCalledTimes(1)
  })

  it('非修复类提案采纳不触发自动验证', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url)
      if (u.includes('/status')) return new Response(JSON.stringify({ proposal: { ...BASE, status: 'applied' } }), { status: 200 })
      return new Response(JSON.stringify({ proposals: [BASE] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const verifyFix = vi.fn(async () => VER_OK)
    render(<ProposalPanel {...baseProps({ verifyFix })} />)
    await act(async () => { await Promise.resolve() })
    await expandCard()
    await act(async () => {
      ;(document.querySelector('[data-testid="proposal-apply-pp_aaaaaaaaaaaa"]') as HTMLButtonElement).click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(verifyFix).not.toHaveBeenCalled()
  })

  it('mode 切换后生成提案携带最新 mode（防 useCallback 闭包陈旧）', async () => {
    const sel = { text: '需要润色的句子。', doc: '前文。需要润色的句子。后文。', from: 3, to: 11 }
    const getSelection = () => sel
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ proposal: { ...BASE, mode: 'word' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ proposals: [] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProposalPanel {...baseProps({ mode: 'latex', getSelection })} />)
    await act(async () => { await Promise.resolve() })
    // 同一挂载实例仅切换 mode -> word（pid / activePath / getSelection 引用均不变）
    act(() => root!.render(<ProposalPanel {...baseProps({ mode: 'word', getSelection })} />))
    await act(async () => {
      ;(document.querySelector('[data-testid="assistant-card-polish"]') as HTMLButtonElement).click()
    })
    // sha256Hex 走 WebCrypto 线程池宏任务，高负载 CI 下不能靠数微任务，需按条件等待 POST 发出
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await vi.waitFor(() => {
        expect(fetchMock.mock.calls.some((c: unknown[]) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true)
      })
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
    }
    const genCall = fetchMock.mock.calls.find((c: unknown[]) => (c[1] as RequestInit | undefined)?.method === 'POST')
    expect(genCall).toBeDefined()
    const payload = JSON.parse(String((genCall![1] as RequestInit).body))
    expect(payload.mode).toBe('word')
    // 等待响应与后续 refresh 落定，避免异步请求串味到下一条测试
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  })

  const qs = (sel: string) => document.querySelector(sel)
  const EMPTY: PaperProposal = {
    ...BASE,
    proposal_id: 'pp_bbbbbbbbbbbb',
    action: 'writing',
    anchor: { ...BASE.anchor, original_text: '', context_before: '', context_after: '' },
    suggested_text: '',
    rationale: '请输入更具体的写作要求。',
    status: 'empty',
  }

  it('SSE 返回 kind=empty（模型返回空正文但给出 rationale）：温和提示条 + 刷新列表，empty 记录以中性样式进历史而非红字报错', async () => {
    const sel = { text: '待改写。', doc: '待改写。', from: 0, to: 4 }
    const sseBody =
      'event: error\n' +
      'data: {"message":"未生成提案：请输入更具体的写作要求。","kind":"empty","rationale":"请输入更具体的写作要求。"}\n\n'
    let posted = false
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = true
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseBody))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      // 刷新后的列表带回服务端记下的 empty 记录
      return new Response(JSON.stringify({ proposals: posted ? [EMPTY] : [] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProposalPanel {...baseProps({ getSelection: () => sel })} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => {
      ;(qs('[data-testid="assistant-card-polish"]') as HTMLButtonElement).click()
    })
    // 后续链路跨越多个宏任务（sha256Hex 的 WebCrypto 摘要在线程池完成 → fetch → ReadableStream →
    // refresh()），需要的微任务数不确定，不能数 await Promise.resolve()；而 act 作用域内 React 会把更新
    // 压到作用域结束才渲染，所以必须退出 act 再按条件等待（等待期间关掉 act 环境标记，避免噪声告警）
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await vi.waitFor(() => {
        expect(qs('[data-testid="proposal-notice"]')?.textContent).toContain('请输入更具体的写作要求')
        expect(qs('[data-testid="proposal-status-pp_bbbbbbbbbbbb"]')).not.toBeNull()
      })
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
    }
    expect(qs('[data-testid="proposal-error"]')).toBeNull()
    // 失败后刷新列表：GET /paper-proposals 紧随 POST 之后（与挂载时的列表请求同一个）
    const calls = fetchMock.mock.calls.map((c) => [(c[1] as RequestInit | undefined)?.method ?? 'GET', String(c[0])])
    expect(calls.map(([method]) => method)).toEqual(['GET', 'POST', 'GET'])
    expect(calls[1][1]).toContain('/paper-proposals/generate/stream')
    expect(calls[2][1]).toBe(calls[0][1])
    const chip = qs('[data-testid="proposal-status-pp_bbbbbbbbbbbb"]')!
    expect(chip.textContent).toBe('未生成')
    expect(chip.className).toContain('text-fg-muted')
    expect(chip.className).not.toContain('text-danger')
    expect(qs('[data-testid="proposal-empty-reason-pp_bbbbbbbbbbbb"]')?.textContent).toContain('请输入更具体的写作要求。')
    expect(qs('[data-testid="proposal-processed"]')?.textContent).not.toContain('生成失败')
  })

  it('已处理记录：empty（模型未给正文，只给说明）显示中性「未生成」+ 说明文案；failed 才是红色「生成失败」', async () => {
    const FAILED: PaperProposal = { ...BASE, proposal_id: 'pp_cccccccccccc', suggested_text: '', status: 'failed', error: '上游超时' }
    mockListOnce([EMPTY, FAILED])
    render(<ProposalPanel {...baseProps()} />)
    await act(async () => { await Promise.resolve() })
    const emptyChip = qs('[data-testid="proposal-status-pp_bbbbbbbbbbbb"]')!
    expect(emptyChip.textContent).toBe('未生成')
    expect(emptyChip.className).toContain('text-fg-muted')
    expect(emptyChip.className).not.toContain('text-danger')
    expect(qs('[data-testid="proposal-empty-reason-pp_bbbbbbbbbbbb"]')?.textContent).toContain('请输入更具体的写作要求。')
    const failedChip = qs('[data-testid="proposal-status-pp_cccccccccccc"]')!
    expect(failedChip.textContent).toBe('生成失败')
    expect(failedChip.className).toContain('text-danger')
    expect(qs('[data-testid="proposal-empty-reason-pp_cccccccccccc"]')).toBeNull()
    expect(qs('[data-testid="proposal-list"]')?.textContent).not.toContain('暂无提案') // 历史里已有记录
  })

  it('未选文字时点击能力卡：在卡片下方以 warn 提示条+toast 明确反馈，且换点其他卡片递增 data-nonce', async () => {
    mockListOnce([])
    render(<ProposalPanel {...baseProps({ selectionChars: 0 })} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => {
      ;(qs('[data-testid="assistant-card-polish"]') as HTMLButtonElement).click()
    })
    const notice1 = qs('[data-testid="proposal-notice"]')!
    expect(notice1.getAttribute('data-tone')).toBe('warn')
    expect(notice1.textContent).toContain('请先在编辑器中选中要修改的文字')
    const n1 = Number(notice1.getAttribute('data-nonce'))
    expect(n1).toBeGreaterThanOrEqual(1)
    expect(useStudio.getState().toasts.some((t) => t.kind === 'warning' && t.text.includes('选中'))).toBe(true)

    await act(async () => {
      ;(qs('[data-testid="assistant-card-deai"]') as HTMLButtonElement).click()
    })
    const notice2 = qs('[data-testid="proposal-notice"]')!
    expect(notice2.getAttribute('data-tone')).toBe('warn')
    expect(Number(notice2.getAttribute('data-nonce'))).toBeGreaterThan(n1)
    const fetchCalls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
    expect(fetchCalls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('选区状态徽标：反映未选/已选字数与勾选「作用于当前章节」后的目标提示', async () => {
    mockListOnce([])
    render(<ProposalPanel {...baseProps({ selectionChars: 0 })} />)
    await act(async () => { await Promise.resolve() })
    expect(qs('[data-testid="assistant-selection-badge"]')?.textContent).toContain('未选文字')

    await act(async () => {
      ;(qs('[data-testid="proposal-gen-section"]') as HTMLInputElement).click()
    })
    expect(qs('[data-testid="assistant-selection-badge"]')?.textContent).toContain('将作用于光标所在章节')

    act(() => root!.render(<ProposalPanel {...baseProps({ selectionChars: 42 })} />))
    expect(qs('[data-testid="assistant-selection-badge"]')?.textContent).toContain('已选 42 字')
  })

  it('点击「论文写作」卡片：激活卡片与底部写入模式、聚焦输入框、渲染脉冲环并显示引导提示', async () => {
    mockListOnce([])
    render(<ProposalPanel {...baseProps()} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => {
      ;(qs('[data-testid="assistant-card-writing"]') as HTMLButtonElement).click()
    })
    expect(qs('[data-testid="assistant-card-writing"]')?.getAttribute('data-active')).toBe('true')
    expect(qs('[data-testid="assistant-mode-writing"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(qs('[data-testid="proposal-custom-input"]'))
    expect(qs('[data-testid="assistant-input-pulse"]')).not.toBeNull()
    const notice = qs('[data-testid="proposal-notice"]')
    expect(notice?.getAttribute('data-tone')).toBe('info')
    expect(notice?.textContent).toContain('论文写作')
  })

  it('勾选「作用于当前章节」时无需拖选：光标在章节内可直接整节发起润色，不在章节内则给出 warn 提示', async () => {
    const doc = '\\title{T}\n\\section{引言}\n第一句正文。\n第二句正文。\n\\section{方法}\n方法句。'
    let cursorPos = doc.indexOf('\\title') + 2 // 尚在任何章节之前
    const getSelection = () => ({ text: '', doc, from: cursorPos, to: cursorPos })
    mockListOnce([BASE])
    render(<ProposalPanel {...baseProps({ getSelection })} />)
    await act(async () => { await Promise.resolve() })

    await act(async () => {
      ;(qs('[data-testid="proposal-gen-section"]') as HTMLInputElement).click()
    })

    // 1. 光标不在章节内 → warn 提示且不发 POST
    await act(async () => {
      ;(qs('[data-testid="assistant-card-polish"]') as HTMLButtonElement).click()
    })
    const warnNotice = qs('[data-testid="proposal-notice"]')
    expect(warnNotice?.getAttribute('data-tone')).toBe('warn')
    expect(warnNotice?.textContent).toContain('不在任何章节内')
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false)

    // 2. 光标移入 \section{引言} → 免拖选直接 POST 整节内容
    cursorPos = doc.indexOf('第一句正文') + 1
    await act(async () => {
      ;(qs('[data-testid="assistant-card-polish"]') as HTMLButtonElement).click()
    })
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await vi.waitFor(() => {
        const post = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
          (c) => (c[1] as RequestInit | undefined)?.method === 'POST',
        )
        expect(post).toBeDefined()
      })
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
    }
    const post = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => (c[1] as RequestInit | undefined)?.method === 'POST',
    )!
    const payload = JSON.parse(String((post[1] as RequestInit).body))
    expect(payload.original_text).toContain('\\section{引言}')
    expect(payload.original_text).toContain('第二句正文。')
    expect(payload.original_text).not.toContain('方法句。')
  })

  it('论文精读：流式尚未产生正文即失败时清除「流式生成中」占位状态并展示错误提示', async () => {
    const sel = { text: '需要精读的实验结论句。', doc: '需要精读的实验结论句。', from: 0, to: 11 }
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url)
      if (init?.method === 'POST' && u.includes('/paper-assistant/read/stream')) {
        return new Response(
          'event: error\ndata: {"message":"上游模型响应超时"}\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return new Response(JSON.stringify({ proposals: [] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ProposalPanel {...baseProps({ getSelection: () => sel })} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => {
      ;(qs('[data-testid="assistant-card-read"]') as HTMLButtonElement).click()
    })
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await vi.waitFor(() => {
        expect(qs('[data-testid="assistant-reading"] [role="alert"]')?.textContent).toContain('上游模型响应超时')
      })
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
    }
    const readingText = qs('[data-testid="assistant-reading"]')?.textContent ?? ''
    expect(readingText).not.toContain('流式生成中')
    expect(readingText).not.toContain('思考中')
  })
})
