// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyToView } from '@/components/paper/proposalApply'
import { ProposalPanel } from '@/components/paper/ProposalPanel'
import { paperProposalApi, type PaperProposal } from '@/lib/api/paperProposals'
import {
  createInlineDiffExtension,
  locateInlineDiffs,
  setInlineDiffEffect,
  setInlineStreamingEffect,
} from '../latexInlineDiff'
import {
  createSelectionToolbarExtension,
  inferTranslateAction,
  isInLatexComment,
  makeSlashCommandSource,
} from '../latexQuickAssist'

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
  // jsdom 缺少 Range.getClientRects / getBoundingClientRect，供 CM6 tooltip 定位
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} } as unknown as DOMRectList)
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
  vi.restoreAllMocks()
})

function makeProposal(overrides: Partial<PaperProposal> = {}): PaperProposal {
  return {
    proposal_id: 'pp_inline_001',
    project_id: 'proj_1',
    mode: 'latex',
    action: 'polish',
    instruction: null,
    anchor: {
      file: 'main.tex',
      base_sha: '0'.repeat(64),
      offset: 0,
      context_before: 'Intro ',
      context_after: ' End.',
      original_text: 'this is a rough sentence',
    },
    suggested_text: 'this is a refined academic sentence',
    rationale: '更加简洁且符合学术语域',
    model: 'test-model',
    created_by: 'author@test',
    created_at: 1760000000,
    updated_at: 1760000000,
    status: 'pending',
    protection_flags: [],
    error: null,
    applied_at: null,
    applied_text: null,
    applied_by: null,
    ...overrides,
  }
}

function mountEditor(doc: string, extensions: Extension[]) {
  container = document.body.appendChild(document.createElement('div'))
  const state = EditorState.create({ doc, extensions })
  const view = new EditorView({ state, parent: container })
  activeView = view
  return view
}

describe('Inline Diff 装饰层与 Proposal-Only 安全契约', () => {
  it('正确渲染红删绿增 Inline Diff 及动作按钮，点击采纳后更新文档并调用 setStatus("applied")', async () => {
    const doc = 'Intro this is a rough sentence End.'
    const prop = makeProposal()
    const setStatusSpy = vi.spyOn(paperProposalApi, 'setStatus').mockResolvedValue({
      proposal: { ...prop, status: 'applied', applied_text: prop.suggested_text },
    })
    const onReject = vi.fn()
    const onRefine = vi.fn()

    let viewRef: EditorView | null = null
    const ext = createInlineDiffExtension({
      onAccept: (p) => {
        const res = applyToView(viewRef, p.anchor, p.suggested_text, 'main.tex', 'main.tex', { currentPid: 'proj_1' })
        expect(res.ok).toBe(true)
        void paperProposalApi.setStatus('proj_1', p.proposal_id, 'applied', p.suggested_text)
      },
      onReject,
      onRefine,
    })

    const view = mountEditor(doc, [ext.extension])
    viewRef = view
    view.dispatch({
      effects: setInlineDiffEffect.of({
        proposals: [prop],
        activePath: 'main.tex',
        canEdit: true,
      }),
    })

    const delEl = container!.querySelector(`[data-testid="inline-diff-del-${prop.proposal_id}"]`)
    const insEl = container!.querySelector(`[data-testid="inline-diff-ins-${prop.proposal_id}"]`)
    const acceptBtn = container!.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-accept-${prop.proposal_id}"]`)
    const rejectBtn = container!.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-reject-${prop.proposal_id}"]`)
    const rationaleBtn = container!.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-rationale-btn-${prop.proposal_id}"]`)

    expect(delEl?.textContent).toBe('this is a rough sentence')
    expect(insEl?.textContent).toBe('this is a refined academic sentence')
    expect(acceptBtn).not.toBeNull()
    expect(rejectBtn).not.toBeNull()
    expect(rationaleBtn).not.toBeNull()

    // 展开理由
    rationaleBtn!.click()
    expect(container!.querySelector(`[data-testid="inline-diff-rationale-${prop.proposal_id}"]`)?.textContent).toContain('学术语域')

    // 点击采纳 → 文档更新 + 台账记账
    acceptBtn!.click()
    await Promise.resolve()

    expect(view.state.doc.toString()).toBe('Intro this is a refined academic sentence End.')
    expect(setStatusSpy).toHaveBeenCalledTimes(1)
    expect(setStatusSpy).toHaveBeenCalledWith('proj_1', prop.proposal_id, 'applied', prop.suggested_text)
  })

  it('带 protection_flags 的提案显示保护徽章，未经二次确认绝不写入文档或调用 setStatus', () => {
    const doc = 'Accuracy improved by 12.5% compared to \\cite{smith2024}.'
    const flagged = makeProposal({
      proposal_id: 'pp_flagged_001',
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'Accuracy improved by 12.5% compared to \\cite{smith2024}.',
      },
      suggested_text: 'Accuracy improved by 15.0% compared to \\cite{jones2025}.',
      protection_flags: ['numbers', 'citations'],
    })

    const onAccept = vi.fn()
    const ext = createInlineDiffExtension({
      onAccept,
      onReject: vi.fn(),
      onRefine: vi.fn(),
    })

    const view = mountEditor(doc, [ext.extension])
    view.dispatch({
      effects: setInlineDiffEffect.of({
        proposals: [flagged],
        activePath: 'main.tex',
        canEdit: true,
      }),
    })

    expect(container!.querySelector(`[data-testid="inline-diff-warn-${flagged.proposal_id}"]`)).not.toBeNull()
    expect(container!.querySelector(`[data-testid="inline-diff-confirm-${flagged.proposal_id}"]`)).toBeNull()

    // 首次点击「采纳」：仅打开二次确认条，绝不触发 onAccept 或修改文档
    container!.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-accept-${flagged.proposal_id}"]`)!.click()
    expect(onAccept).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe(doc)
    expect(container!.querySelector(`[data-testid="inline-diff-confirm-${flagged.proposal_id}"]`)).not.toBeNull()

    // 确认后才携带 confirmedProtection: true 回调
    container!.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-confirm-apply-${flagged.proposal_id}"]`)!.click()
    expect(onAccept).toHaveBeenCalledTimes(1)
    expect(onAccept).toHaveBeenCalledWith(flagged, { confirmedProtection: true })
  })

  it('原文漂移或出现多处歧义时优雅降级（不渲染 Inline Diff，不误替换）', () => {
    const staleProp = makeProposal({
      proposal_id: 'pp_stale',
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'nonexistent sentence',
      },
    })
    const dupProp = makeProposal({
      proposal_id: 'pp_dup',
      anchor: {
        file: 'main.tex',
        base_sha: '0'.repeat(64),
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'same phrase',
      },
    })
    expect(locateInlineDiffs('same phrase and same phrase', [staleProp, dupProp], 'main.tex', null)).toEqual([])
  })

  it('流式生成预览微条可在选区下方实时渲染', () => {
    const ext = createInlineDiffExtension({
      onAccept: vi.fn(),
      onReject: vi.fn(),
      onRefine: vi.fn(),
      onCancelStream: vi.fn(),
    })
    const view = mountEditor('Hello world.', [ext.extension])
    view.dispatch({
      effects: setInlineStreamingEffect.of({ from: 0, to: 12, label: '润色', preview: 'Refined draft…' }),
    })
    const widget = container!.querySelector('[data-testid="inline-stream-widget"]')
    expect(widget?.textContent).toContain('Refined draft…')
    expect(container!.querySelector('[data-testid="inline-stream-stop"]')).not.toBeNull()
  })
})

describe('Selection Floating Toolbar（选中悬浮微条）', () => {
  it('inferTranslateAction 根据是否包含中文自动切换互译方向', () => {
    expect(inferTranslateAction('这是一段中文实验描述')).toBe('translate_en')
    expect(inferTranslateAction('This is an English paragraph.')).toBe('translate_zh')
    expect(inferTranslateAction('Method 基于注意力机制')).toBe('translate_en')
  })

  it('拖选 ≥ 4 字符时浮出工具条并按语言触发翻译，少于 4 字符或只读时不显示', async () => {
    const onTrigger = vi.fn()
    let canEdit = true
    const ext = createSelectionToolbarExtension({
      getCanEdit: () => canEdit,
      onTrigger,
      requireFocus: false,
    })

    const doc = '我们提出了全新的自适应检索架构。We propose a novel retrieval method.'
    const view = mountEditor(doc, [ext])

    // 少于 4 字符：不浮出
    view.dispatch({ selection: { anchor: 0, head: 2 } })
    expect(container!.querySelector('[data-testid="selection-floating-toolbar"]')).toBeNull()

    // 选中中文：显示「中译英」，点击触发 translate_en
    view.dispatch({ selection: { anchor: 0, head: 15 } })
    const zhTranslateBtn = container!.querySelector<HTMLButtonElement>('[data-testid="sel-tb-translate"]')
    expect(zhTranslateBtn?.textContent).toBe('中译英')
    zhTranslateBtn!.click()
    expect(onTrigger).toHaveBeenCalledWith(expect.objectContaining({ action: 'translate_en', from: 0, to: 15 }))

    // 选中英文：显示「英译中」，点击触发 translate_zh
    const enStart = doc.indexOf('We propose')
    view.dispatch({ selection: { anchor: enStart, head: doc.length } })
    const enTranslateBtn = container!.querySelector<HTMLButtonElement>('[data-testid="sel-tb-translate"]')
    expect(enTranslateBtn?.textContent).toBe('英译中')
    enTranslateBtn!.click()
    expect(onTrigger).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'translate_zh', from: enStart, to: doc.length }))

    // 自定义指令展开与提交（先清空选区再重选以模拟用户再次划词）
    view.dispatch({ selection: { anchor: 0, head: 0 } })
    view.dispatch({ selection: { anchor: enStart, head: doc.length } })
    container!.querySelector<HTMLButtonElement>('[data-testid="sel-tb-custom-toggle"]')!.click()
    const input = container!.querySelector<HTMLInputElement>('[data-testid="sel-tb-custom-input"]')!
    input.value = '改成 IEEE 风格'
    container!.querySelector<HTMLFormElement>('[data-testid="sel-tb-custom-form"]')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    expect(onTrigger).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'custom', instruction: '改成 IEEE 风格' }))

    // 只读状态不显示（换一个选区确认也不会弹出）
    canEdit = false
    view.dispatch({ selection: { anchor: 0, head: 10 } })
    expect(container!.querySelector('[data-testid="selection-floating-toolbar"]')).toBeNull()
  })
})

describe('/ Slash Command（@codemirror/autocomplete）', () => {
  function runSlash(doc: string, pos: number, handlers?: Partial<Parameters<typeof makeSlashCommandSource>[0]>) {
    const h = {
      onRewriteParagraph: vi.fn(),
      onWriteDraft: vi.fn(),
      onCite: vi.fn(),
      onTable: vi.fn(),
      onFixLatestError: vi.fn(),
      ...handlers,
    }
    const state = EditorState.create({ doc, selection: { anchor: pos } })
    const ctx = new CompletionContext(state, pos, false)
    const res = makeSlashCommandSource(h)(ctx)
    return { res, handlers: h }
  }

  it('在行首和空白后触发完整 Slash 命令菜单', () => {
    const { res } = runSlash('/', 1)
    expect(res).not.toBeNull()
    const labels = res!.options.map((o) => o.label)
    expect(labels).toEqual(['/rewrite', '/write', '/cite', '/table', '/math', '/fix'])

    const afterSpace = runSlash('hello /fi', 9)
    expect(afterSpace.res?.options.map((o) => o.label)).toEqual(['/fix'])
  })

  it('在 % 注释行内和 \\/ 转义命令后不触发', () => {
    expect(isInLatexComment('% comment /write', 12)).toBe(true)
    expect(isInLatexComment('50\\% /math', 7)).toBe(false)

    expect(runSlash('% /write', 8).res).toBeNull()
    expect(runSlash('正文 % /cite', 10).res).toBeNull()
    expect(runSlash('italic\\/', 8).res).toBeNull()

    // 转义百分号 \% 不是注释，应正常触发
    expect(runSlash('50\\% /math', 10).res?.options.map((o) => o.label)).toEqual(['/math'])
  })

  it('执行 /math 会清除触发词并插入 equation 环境模板', () => {
    const { res } = runSlash('Text /math', 10)
    const view = mountEditor('Text /math', [])
    const mathOpt = res!.options.find((o) => o.label === '/math')!
    ;(mathOpt.apply as (v: EditorView, c: unknown, f: number, t: number) => void)(view, mathOpt, res!.from, 10)
    expect(view.state.doc.toString()).toBe('Text \\begin{equation}\n  \n\\end{equation}')
  })
})

describe('ProposalPanel 空态场景快捷卡', () => {
  it('无历史提案时展示一键场景快捷卡', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ proposals: [] }), { status: 200 })))
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    await act(async () => {
      root!.render(
        <ProposalPanel
          pid="p1"
          canEdit
          activePath="main.tex"
          dirty={false}
          saving={false}
          getSelection={() => null}
          applyProposal={() => ({ ok: true, reason: 'unique' })}
          revertProposal={() => ({ ok: true, reason: 'unique' })}
          locateProposal={() => {}}
          hasBuildError
          onFixLatestError={() => {}}
        />,
      )
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="empty-scenario-academic"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="empty-scenario-related-work"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="empty-scenario-fix-error"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="empty-scenario-read"]')).not.toBeNull()
  })
})
