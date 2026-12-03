// @vitest-environment jsdom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { SaveBuildController } from '@/components/latex/saveBuild'
import { LatexStatusBar } from '@/components/latex/parts/LatexStatusBar'
import { LatexTopBar } from '@/components/latex/parts/LatexTopBar'
import { ProposalPanel } from '@/components/paper/ProposalPanel'
import { applyToText, applyToView, locateInsertAnchor, revertInText, revertInView, type AnchorLike, type ApplyOutcome } from '@/components/paper/proposalApply'
import { analyzeProtectedChanges } from '@/components/paper/proposal/protectionCheck'
import { WordCommentsPanel } from '@/components/word/WordCommentsPanel'
import { ClientReviewPage } from '@/components/client/ClientReviewPage'
import { api } from '@/lib/api'
import { commentsApi } from '@/lib/api/comments'
import { paperProposalApi, type PaperProposal } from '@/lib/api/paperProposals'
import { setLocale } from '@/lib/i18n'
import { useStudio } from '@/store'
import type { PublicShareMeta } from '@/types/public-share'

vi.mock('@/components/client/ClientPdfView', () => ({
  ClientPdfView: ({ url }: { url: string }) => <div data-testid="mock-client-pdf" data-url={url} />,
}))

let host: HTMLDivElement
let root: Root | null = null

beforeEach(() => {
  setLocale('zh-CN')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  host.remove()
  vi.restoreAllMocks()
})

function makeProposal(overrides: Partial<PaperProposal> = {}): PaperProposal {
  return {
    proposal_id: 'pp_111111111111',
    project_id: 'pid-1',
    mode: 'latex',
    action: 'polish',
    instruction: null,
    anchor: {
      file: 'sec1.tex',
      base_sha: 'sha-1',
      offset: 10,
      context_before: '\\section{Intro}\n',
      context_after: '\nNext line.',
      original_text: 'Our method achieves 80% accuracy.',
      insert: false,
    },
    suggested_text: 'Our proposed approach achieves 80% accuracy.',
    rationale: 'More formal',
    model: 'mock-gpt',
    created_by: 'u1',
    created_at: 1_750_000_000,
    updated_at: 1_750_000_000,
    status: 'pending',
    protection_flags: [],
    error: null,
    applied_at: null,
    applied_text: null,
    applied_by: null,
    ...overrides,
  }
}

describe('Issue 2 & 9: SaveBuildController 跨文件迟到保存隔离 + 取消编译状态机', () => {
  it('飞行中切换文件时，迟到保存响应不污染新文件，且 open 重置 draftPaused/permLost', async () => {
    let resolveSave!: (v: { sha: string }) => void
    const onSaved = vi.fn()
    const ctrl = new SaveBuildController(
      {
        save: () => new Promise<{ sha: string }>((r) => { resolveSave = r }),
        reload: () => Promise.resolve({ content: '', sha: 's' }),
        build: () => Promise.resolve({ buildId: 'b1', status: 'ok', durationMs: 10 }),
        isConflict: () => false,
        isForbidden: () => false,
        message: (e) => String(e),
        schedule: () => () => {},
        onBuildResult: () => {},
      },
      { onSaved },
    )
    ctrl.open('a.tex', 'init-a', 'sha-a0')
    ctrl.restoreDraft('draft-a')
    expect(ctrl.snapshot().draftPaused).toBe(true)
    ctrl.saveNow() // 发起保存 a.tex（飞行中）
    // 立即切换到 b.tex
    ctrl.open('b.tex', 'init-b', 'sha-b0')
    expect(ctrl.snapshot().draftPaused).toBe(false)
    expect(ctrl.snapshot().savedSha).toBe('sha-b0')
    // a.tex 迟到响应到达
    resolveSave({ sha: 'sha-a1' })
    await Promise.resolve()
    await Promise.resolve()
    expect(ctrl.snapshot().path).toBe('b.tex')
    expect(ctrl.snapshot().savedSha).toBe('sha-b0')
    expect(ctrl.snapshot().dirty).toBe(false)
    expect(onSaved).toHaveBeenCalledWith('a.tex', 'sha-a1', 'draft-a', false)
  })

  it('取消编译：显示取消中、兼容 409 已结束不报红错、取消后允许再次编译，状态栏显示「已取消」', async () => {
    let resolveBuild!: (v: { buildId: string; status: 'ok' | 'canceled'; durationMs: number }) => void
    let cancelCalls = 0
    const ctrl = new SaveBuildController({
      save: () => Promise.resolve({ sha: 's' }),
      reload: () => Promise.resolve({ content: '', sha: 's' }),
      build: () => new Promise((r) => { resolveBuild = r }),
      cancelBuild: () => {
        cancelCalls += 1
        return Promise.resolve({ ok: true })
      },
      isCancelNoOp: (e) => (e as { status?: number })?.status === 409,
      isConflict: () => false,
      isForbidden: () => false,
      message: (e) => String(e),
      schedule: () => () => {},
      onBuildResult: () => {},
    })
    ctrl.open('main.tex', 'x', 'sha-0')
    ctrl.buildNow()
    expect(ctrl.snapshot().building).toBe(true)
    ctrl.cancelBuild()
    expect(cancelCalls).toBe(1)
    expect(ctrl.snapshot().canceling).toBe(true)
    // 取消中重复点击不重复发送
    ctrl.cancelBuild()
    expect(cancelCalls).toBe(1)

    resolveBuild({ buildId: 'b-cancel', status: 'canceled', durationMs: 50 })
    await Promise.resolve()
    await Promise.resolve()
    expect(ctrl.snapshot().building).toBe(false)
    expect(ctrl.snapshot().canceling).toBe(false)
    expect(ctrl.snapshot().error).toBeNull()

    // 取消后允许再次编译，且恰好已结束（409）时不报红错
    const ctrl2 = new SaveBuildController({
      save: () => Promise.resolve({ sha: 's' }),
      reload: () => Promise.resolve({ content: '', sha: 's' }),
      build: () => new Promise((r) => { resolveBuild = r }),
      cancelBuild: () => Promise.reject({ status: 409, message: '没有进行中的编译' }),
      isCancelNoOp: (e) => (e as { status?: number })?.status === 409,
      isConflict: () => false,
      isForbidden: () => false,
      message: (e) => String((e as { message?: string }).message ?? e),
      schedule: () => () => {},
      onBuildResult: () => {},
    })
    ctrl2.open('main.tex', 'x', 'sha-0')
    ctrl2.buildNow()
    ctrl2.cancelBuild()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctrl2.snapshot().error).toBeNull()

    // TopBar 取消中禁用 & StatusBar 展示「已取消」而非「失败」
    await act(async () => {
      root!.render(
        <>
          <LatexTopBar
            title="t"
            engine="pdflatex"
            main="main.tex"
            canEdit={false}
            dirty={false}
            saving={false}
            building={true}
            canceling={true}
            permLost={false}
            autoBuild={true}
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
            onOpenFigures={() => {}}
          />
          <LatexStatusBar
            active="main.tex"
            dirty={false}
            building={false}
            latest={{ build_id: '20261203-000001', pid: 'p1', digest: {}, engine: 'pdflatex', main: 'main.tex', status: 'canceled', started_at: '', duration_ms: 10, error: null, diagnostics: [], stale: false }}
            staleNow={false}
            onJumpToLine={() => {}}
          />
        </>,
      )
    })
    const cancelBtn = host.querySelector<HTMLButtonElement>('[data-testid="latex-build-cancel"]')!
    expect(cancelBtn.disabled).toBe(true)
    expect(cancelBtn.textContent).toContain('取消中')
    expect(host.querySelector('[data-testid="latex-statusbar"]')!.textContent).toContain('已取消')
    expect(host.querySelector('[data-testid="latex-statusbar"]')!.textContent).not.toContain('失败')
  })
})

describe('Issue 3: ClientReviewPage 绑定构建产物、展示待编译提示并禁用误确认', () => {
  it('v2 尚未编译时展示 v1 审阅状态与 v2 待编译警示，固定 PDF build_id 并禁用确认按钮', async () => {
    const meta: PublicShareMeta = {
      org_name: '研稿',
      title: '测试论文',
      case_no: null,
      status: 'review',
      version: 1,
      sha: 'sha-v1',
      build_id: 'b-v1-0001',
      source_digest: 'dig-v1',
      latest_version: 2,
      latest_sha: 'sha-v2',
      latest_needs_build: true,
      review_is_stale: true,
      scope: 'confirm',
      allow_download: true,
      allow_copy: true,
      allow_comment: true,
      expires_at: null,
      confirmation: null,
      pdf_ready: true,
      source_format: 'latex',
      document_type: 'paper',
      layout_supported: false,
    }
    vi.spyOn(api, 'publicMeta').mockResolvedValue(meta)
    vi.spyOn(api, 'publicComments').mockResolvedValue([])

    await act(async () => {
      root!.render(<ClientReviewPage token="tok-ver" />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(host.querySelector('[data-testid="mock-client-pdf"]')?.getAttribute('data-url')).toContain('build_id=b-v1-0001')
    expect(host.querySelector('[data-testid="client-version-status"]')?.textContent).toContain('v1')
    expect(host.querySelector('[data-testid="client-version-status"]')?.textContent).toContain('v2')
    const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="client-confirm"]')!
    expect(confirmBtn.disabled).toBe(true)
    useStudio.getState().resetPublic()
  })
})

describe('Issue 5 & 6: 跨文件提案、同句两章节隔离、空光标插入锚点与撤销', () => {
  it('两章节有相同句子时：单条/批量跨文件绝不改错章节且不误标 stale', async () => {
    const docSec1 = '\\section{Sec 1}\nThis sentence is identical.\nUnique to sec1.\n'
    const docSec2 = '\\section{Sec 2}\nThis sentence is identical.\nUnique to sec2.\n'
    const viewHost = document.createElement('div')
    const view = new EditorView({ state: EditorState.create({ doc: docSec1 }), parent: viewHost })

    const anchorSec2 = {
      file: 'sec2.tex',
      project_id: 'pid-1',
      original_text: 'This sentence is identical.',
      context_before: '\\section{Sec 2}\n',
      context_after: '\nUnique to sec2.',
    }
    // 当前打开 sec1.tex，尝试把 sec2.tex 提案写进 view -> 必须 file_mismatch 且 sec1 不变
    const bad = applyToView(view, anchorSec2, 'Rewritten sec2.', 'sec1.tex', 'sec2.tex', { currentPid: 'pid-1' })
    expect(bad.ok).toBe(false)
    expect(bad.reason).toBe('file_mismatch')
    expect(view.state.doc.toString()).toBe(docSec1)

    // 纯文本目标文件应用仅改 sec2.tex，且撤销能恢复 sec2.tex
    const applied = applyToText(docSec2, anchorSec2, 'Rewritten sec2.', 'sec2.tex', 'sec2.tex', { currentPid: 'pid-1' })
    expect(applied.outcome.ok).toBe(true)
    expect(applied.nextDoc).toContain('Rewritten sec2.')
    expect(applied.nextDoc).toContain('Unique to sec2.')

    const reverted = revertInText(applied.nextDoc!, anchorSec2, 'Rewritten sec2.', 'sec2.tex', 'sec2.tex', { currentPid: 'pid-1' })
    expect(reverted.outcome.ok).toBe(true)
    expect(reverted.nextDoc).toBe(docSec2)
    view.destroy()
  })

  it('LaTeX 空光标写作锚点：移动光标后仍插入原位；原位置变化提示重新定位；历史无锚点返回 missing_anchor；支持撤销', () => {
    const doc = 'Intro line.\n\nMethod line.\nConclusion line.'
    const insertPos = 'Intro line.\n'.length
    const anchor = {
      file: 'main.tex',
      project_id: 'pid-1',
      original_text: '',
      offset: insertPos,
      context_before: 'Intro line.\n',
      context_after: '\nMethod line.\nConclusion line.',
      insert: true,
    }
    const viewHost = document.createElement('div')
    const view = new EditorView({ state: EditorState.create({ doc }), parent: viewHost })
    // 用户把光标移到文档最末尾
    view.dispatch({ selection: { anchor: doc.length } })

    const res = applyToView(view, anchor, 'Drafted paragraph.', 'main.tex', 'main.tex', { currentPid: 'pid-1' })
    expect(res.ok).toBe(true)
    expect(view.state.doc.toString()).toBe('Intro line.\nDrafted paragraph.\nMethod line.\nConclusion line.')

    // 撤销插入型提案
    const undo = revertInView(view, anchor, 'Drafted paragraph.', 'main.tex', 'main.tex', { currentPid: 'pid-1' })
    expect(undo.ok).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    view.destroy()

    // 缺少锚点的历史提案
    const legacy = locateInsertAnchor(doc, { original_text: '', context_before: '', context_after: '', insert: true })
    expect(legacy.ok).toBe(false)
    expect(legacy.reason).toBe('missing_anchor')

    // 原上下文已完全改写 -> relocate_needed
    const changed = locateInsertAnchor('Completely different text.', anchor)
    expect(changed.ok).toBe(false)
    expect(changed.reason).toBe('relocate_needed')
  })

  it('ProposalPanel 跨文件批量采纳与撤销：不误改当前文件，也不误标有效提案为 stale', async () => {
    const p1 = makeProposal({
      proposal_id: 'pp_batch_sec1',
      anchor: {
        file: 'sec1.tex',
        base_sha: 'sha-1',
        offset: 17,
        context_before: '\\section{Sec 1}\n',
        context_after: '\nUnique1',
        original_text: 'Same sentence.',
        insert: false,
      },
      suggested_text: 'Updated section alpha.',
    })
    const p2 = makeProposal({
      proposal_id: 'pp_batch_sec2',
      anchor: {
        file: 'sec2.tex',
        base_sha: 'sha-2',
        offset: 17,
        context_before: '\\section{Sec 2}\n',
        context_after: '\nUnique2',
        original_text: 'Same sentence.',
        insert: false,
      },
      suggested_text: 'Updated section beta.',
    })
    let curProposals: PaperProposal[] = [p1, p2]
    vi.spyOn(paperProposalApi, 'list').mockImplementation(async () => ({ proposals: curProposals }))
    const setStatus = vi.spyOn(paperProposalApi, 'setStatus').mockImplementation(async (_pid, id, status, appliedText) => {
      curProposals = curProposals.map((item) =>
        item.proposal_id === id ? { ...item, status, applied_text: appliedText ?? item.applied_text } : item,
      )
      return { proposal: curProposals.find((x) => x.proposal_id === id)! }
    })

    const activeApply = vi.fn<(anchor: AnchorLike, suggested: string) => ApplyOutcome>(() => ({ ok: true, reason: 'unique' }))
    const fileApply = vi.fn<(anchor: AnchorLike, suggested: string) => Promise<ApplyOutcome>>(async () => ({ ok: true, reason: 'unique' }))
    const fileRevert = vi.fn<(anchor: AnchorLike, appliedText: string) => Promise<ApplyOutcome>>(async () => ({ ok: true, reason: 'unique' }))

    await act(async () => {
      root!.render(
        <ProposalPanel
          pid="pid-1"
          canEdit={true}
          activePath="sec1.tex"
          dirty={false}
          saving={false}
          getSelection={() => null}
          applyProposal={activeApply}
          revertProposal={() => ({ ok: true, reason: 'unique' })}
          applyFileProposal={fileApply}
          revertFileProposal={fileRevert}
          locateProposal={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    // 切换到「全部文件」视图并全选批量采纳
    const allFilesBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === '全部文件')!
    await act(async () => { allFilesBtn.click() })
    const selectAll = host.querySelector<HTMLInputElement>('input[aria-label="全选待审阅"]')!
    await act(async () => { selectAll.click() })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-batch"]')!.click()
    })
    await act(async () => { await Promise.resolve() })

    expect(activeApply).toHaveBeenCalledTimes(1)
    expect(fileApply).toHaveBeenCalledTimes(1)
    expect(fileApply.mock.calls[0][0].file).toBe('sec2.tex')
    expect(setStatus).not.toHaveBeenCalledWith('pid-1', 'pp_batch_sec2', 'stale')

    // 跨文件撤销 sec2.tex 提案
    const details = host.querySelector<HTMLDetailsElement>('[data-testid="proposal-processed"]')!
    details.open = true
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-undo-pp_batch_sec2"]')!.click()
    })
    await act(async () => { await Promise.resolve() })
    expect(fileRevert).toHaveBeenCalledTimes(1)
    expect(fileRevert.mock.calls[0][0].file).toBe('sec2.tex')
    expect(setStatus).toHaveBeenCalledWith('pid-1', 'pp_batch_sec2', 'undone')
  })
})

describe('Issue 7: 敏感改动核对（80% -> 90% 编辑后采纳 / 取消勾选 / 直接进编辑原样提交）', () => {
  it('把 80% 改为 90% 后点击「按编辑后文本采纳」被阻断直到重新核对，取消勾选后再次禁用', async () => {
    const p = makeProposal({
      proposal_id: 'pp_num_edit_1',
      anchor: {
        file: 'sec1.tex',
        base_sha: 'sha-1',
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'Our method achieves 80% accuracy.',
        insert: false,
      },
      suggested_text: 'Our refined method achieves 80% accuracy.',
      protection_flags: [],
    })
    vi.spyOn(paperProposalApi, 'list').mockResolvedValue({ proposals: [p] })
    const setStatus = vi.spyOn(paperProposalApi, 'setStatus').mockResolvedValue({ proposal: { ...p, status: 'applied' } })
    const applyFn = vi.fn(() => ({ ok: true, reason: 'unique' as const }))

    expect(analyzeProtectedChanges('Our method achieves 80% accuracy.', 'Our refined method achieves 90% accuracy.')).toContain('numbers')

    await act(async () => {
      root!.render(
        <ProposalPanel
          pid="pid-1"
          canEdit={true}
          activePath="sec1.tex"
          dirty={false}
          saving={false}
          getSelection={() => null}
          applyProposal={applyFn}
          revertProposal={() => ({ ok: true, reason: 'unique' })}
          locateProposal={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    // 展开提案 -> 点「编辑建议后采纳」
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-pp_num_edit_1"] button')!.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-edit-pp_num_edit_1"]')!.click()
    })

    // 把 80% 改为 90%
    const ta = host.querySelector<HTMLTextAreaElement>('[data-testid="proposal-edit-text-pp_num_edit_1"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(ta, 'Our refined method achieves 90% accuracy.')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // 检测到敏感改动，「按编辑后文本采纳」必须被禁用，未确认不能写入
    const applyEditedBtn = host.querySelector<HTMLButtonElement>('[data-testid="proposal-apply-edited-pp_num_edit_1"]')!
    expect(applyEditedBtn.disabled).toBe(true)
    expect(host.querySelector('[data-testid="proposal-protect-warn-pp_num_edit_1"]')).not.toBeNull()

    // 勾选确认 -> 启用；取消勾选 -> 再次禁用
    const ackBox = host.querySelector<HTMLInputElement>('[data-testid="proposal-ack-pp_num_edit_1"]')!
    await act(async () => { ackBox.click() })
    expect(applyEditedBtn.disabled).toBe(false)
    await act(async () => { ackBox.click() })
    expect(applyEditedBtn.disabled).toBe(true)

    // 再次勾选并点击「按编辑后文本采纳」 -> 成功写入
    await act(async () => { ackBox.click() })
    await act(async () => { applyEditedBtn.click() })
    expect(applyFn).toHaveBeenCalledTimes(1)
    expect(setStatus).toHaveBeenCalledWith('pid-1', 'pp_num_edit_1', 'applied', 'Our refined method achieves 90% accuracy.')
  })

  it('带敏感改动的提案直接进入编辑后原样提交，同样必须核对确认', async () => {
    const p = makeProposal({
      proposal_id: 'pp_num_same_1',
      anchor: {
        file: 'sec1.tex',
        base_sha: 'sha-1',
        offset: 0,
        context_before: '',
        context_after: '',
        original_text: 'Latency is 10ms.',
        insert: false,
      },
      suggested_text: 'Latency is 5ms.',
      protection_flags: ['numbers', 'units'],
    })
    vi.spyOn(paperProposalApi, 'list').mockResolvedValue({ proposals: [p] })
    const applyFn = vi.fn(() => ({ ok: true, reason: 'unique' as const }))

    await act(async () => {
      root!.render(
        <ProposalPanel
          pid="pid-1"
          canEdit={true}
          activePath="sec1.tex"
          dirty={false}
          saving={false}
          getSelection={() => null}
          applyProposal={applyFn}
          revertProposal={() => ({ ok: true, reason: 'unique' })}
          locateProposal={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-pp_num_same_1"] button')!.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-edit-pp_num_same_1"]')!.click()
    })
    const applyEditedBtn = host.querySelector<HTMLButtonElement>('[data-testid="proposal-apply-edited-pp_num_same_1"]')!
    expect(applyEditedBtn.disabled).toBe(true)
    expect(applyFn).not.toHaveBeenCalled()
  })
})

describe('Issue 8: WordCommentsPanel 分别判断回复批注、解决与转回复信权限', () => {
  it('拥有评论权限的 reviewer（canEdit=false, canComment=true, canResolve=true, canPromoteRebuttal=false）可回复但不能转回复信', async () => {
    const c = {
      id: 'c-rev-1',
      anchor: { block_id: 'pdf:page-1', line: 1, quote: '第 1 页' },
      body: '请导师确认公式推导',
      author: { id: 'u-author', name: '作者' },
      created_at: 1_750_000_000,
      updated_at: 1_750_000_000,
      resolved: false,
      replies: [],
      source: 'human' as const,
    }
    vi.spyOn(commentsApi, 'comments').mockResolvedValue([c])
    const replySpy = vi.spyOn(commentsApi, 'replyComment').mockResolvedValue({
      ...c,
      replies: [{ id: 'r1', body: '公式推导无误', author: { id: 'u-rev', name: '导师' }, created_at: 1_750_000_100 }],
    })

    await act(async () => {
      root!.render(
        <WordCommentsPanel
          pid="word-1"
          canEdit={false}
          canComment={true}
          canResolve={true}
          canPromoteRebuttal={false}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    expect(host.querySelector('[data-testid="word-comment-reply-c-rev-1"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="word-comment-resolve-c-rev-1"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="word-comment-to-rebuttal-c-rev-1"]')).toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="word-comment-reply-c-rev-1"]')!.click()
    })
    const input = host.querySelector<HTMLInputElement>('[data-testid="word-comment-reply-body-c-rev-1"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '公式推导无误')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="word-comment-reply-send-c-rev-1"]')!.click()
    })
    expect(replySpy).toHaveBeenCalledWith('word-1', 'c-rev-1', '公式推导无误')
  })
})

describe('Word 段内插入回归防线：旧提案缺段内位置提示手动定位，写入/撤销失败不误改提案状态', () => {
  it('仅有旧段落索引但缺少段内位置的 Word 写作提案展示手动定位入口；write_failed 时绝不记为 applied', async () => {
    const legacyWord = makeProposal({
      proposal_id: 'pp_word_legacy_1',
      mode: 'word',
      action: 'writing',
      anchor: {
        file: 'document.docx',
        base_sha: 'sha-w1',
        offset: null,
        context_before: '',
        context_after: '',
        original_text: '',
        insert: true,
        paragraph_index: 0,
        paragraph_text: '本研究采用分层抽样。',
      },
      suggested_text: '按年龄',
    })
    vi.spyOn(paperProposalApi, 'list').mockResolvedValue({ proposals: [legacyWord] })
    const setStatus = vi.spyOn(paperProposalApi, 'setStatus').mockResolvedValue({ proposal: { ...legacyWord, status: 'applied' } })
    const failWrite = vi.fn(async () => ({ ok: false, reason: 'write_failed' as const }))

    await act(async () => {
      root!.render(
        <ProposalPanel
          pid="pid-1"
          mode="word"
          canEdit={true}
          activePath="document.docx"
          dirty={false}
          saving={false}
          getSelection={() => null}
          applyProposal={failWrite}
          revertProposal={() => ({ ok: false, reason: 'ambiguous' })}
          locateProposal={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="proposal-pp_word_legacy_1"] button')!.click()
    })
    // 旧提案缺少段内位置：卡片必须明确展示手动定位提示与「在当前光标处插入」按钮
    expect(host.querySelector('[data-testid="proposal-relocate-pp_word_legacy_1"]')).not.toBeNull()
    const insertCursorBtn = host.querySelector<HTMLButtonElement>('[data-testid="proposal-insert-cursor-pp_word_legacy_1"]')!
    expect(insertCursorBtn).not.toBeNull()

    // 若编辑器实际写入核验失败（write_failed），绝不可调用 setStatus(..., 'applied')
    await act(async () => { insertCursorBtn.click() })
    await act(async () => { await Promise.resolve() })
    expect(failWrite).toHaveBeenCalledTimes(1)
    expect(setStatus).not.toHaveBeenCalled()
  })
})
