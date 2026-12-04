// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStudio } from '@/store'
import { NewPaperProjectDialog } from '../NewPaperProjectDialog'

/** 论文统一新建入口合约：模式 Segmented（结构化仅开关开启时显示）/ 模板库列表 / profile 卡片 / 创建走对应 API。 */
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

vi.mock('@/lib/api/latex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/latex')>()
  return {
    ...actual,
    latexApi: {
      ...actual.latexApi,
      createDemo: vi.fn().mockResolvedValue({ id: 'latex-blank-1', title: '论文标题', source_format: 'latex', latex: { main: 'main.tex', engine: 'xelatex' } }),
    },
  }
})

vi.mock('@/lib/api/paperTemplates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/paperTemplates')>()
  return {
    ...actual,
    paperTemplatesApi: {
      ...actual.paperTemplatesApi,
      catalogue: vi.fn().mockResolvedValue({
        word: [
          { id: 'blank', name: '空白 Word 文档', desc: '原生 DOCX' },
          { id: 'jcip', name: '中文信息学报投稿模板', desc: '期刊原件', venue: '中文信息学报' },
          { id: 'custom-team', name: '团队自定义模板', desc: '管理员上传', venue: '团队期刊' },
        ],
        latex: [
          { id: 'blank', name: '空白中文论文', desc: '最小 ctex 骨架', language: '中文', kind: '通用', venue: '通用' },
          { id: 'ieee', name: 'IEEE 会议（IEEEtran）', desc: 'IEEEtran bare_conf 示例', language: '英文', kind: '会议', venue: 'IEEE' },
          { id: 'ieee_journal', name: 'IEEE 期刊（TPAMI 等）', desc: 'IEEEtran journal 模式', language: '英文', kind: '期刊', venue: 'IEEE' },
          { id: 'lncs_springer', name: 'Springer LNCS（ECCV 等）', desc: 'LNCS 会议/丛书格式', language: '英文', kind: '会议', venue: 'Springer' },
          { id: 'elsevier_journal', name: 'Elsevier 期刊', desc: 'elsarticle', language: '英文', kind: '期刊', venue: 'Elsevier' },
        ],
      }),
    },
  }
})

vi.mock('@/lib/api/word', () => ({ wordApi: {
  create: vi.fn().mockResolvedValue({ id: 'word-1', title: '中文论文', source_format: 'docx' }),
  import: vi.fn().mockResolvedValue({ id: 'word-2', title: '现有稿件', source_format: 'docx' }),
} }))

let root: Root | null = null
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.clearAllMocks()
  useStudio.setState({ wordEditorEnabled: true, wordEditorReady: true, product: 'paper' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
})

async function mount(el: ReactElement) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root!.render(el))
  return host
}

function setNativeValue(el: HTMLInputElement, v: string) {
  // React 受控输入：直接赋值会被 value tracker 去重，须走原型 setter
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  desc?.set?.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(h: HTMLElement, testId: string) {
  // Radix Dialog 渲染进 body portal：host 内查询不到，统一查 document
  void h
  return document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
}

async function chooseLatex() {
  await act(async () => {
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-testid="np-mode"] button')) if (b.textContent?.includes('LaTeX')) b.click()
  })
}

describe('NewPaperProjectDialog', () => {
  it('管理员上传的 Word 模板从注册表出现，创建时提交动态模板 ID', async () => {
    const { wordApi } = await import('@/lib/api/word')
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
    await act(async () => { findButton(h, 'np-word-template-custom-team')!.querySelector('input')!.click() })
    await act(async () => { findButton(h, 'np-create')!.click() })
    expect(wordApi.create).toHaveBeenCalledWith(expect.objectContaining({ template: 'custom-team', venue: '团队期刊' }))
  })
  it('LaTeX 模式保留模板库与创建参数', async () => {
    const { latexApi } = await import('@/lib/api/latex')
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
    await chooseLatex()
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).not.toBeNull()) })
    // 切到 IEEE 模板
    await act(async () => { findButton(h, 'np-template-ieee')!.querySelector('input')!.click() })
    await act(async () => { setNativeValue(document.querySelector<HTMLInputElement>('[data-testid="np-title"]')!, '我的论文') })
    await act(async () => { findButton(h, 'np-create')!.click() })
    await act(async () => { await vi.waitFor(() => expect(latexApi.createDemo).toHaveBeenCalled()) })
    expect(latexApi.createDemo).toHaveBeenCalledWith('ieee', '我的论文')
    // 结构化选项存在（开关开启 + 注册表返回 profile）
    expect(document.body.textContent).toContain('Word 论文')
  })

  it('默认 Word 模式，不依赖结构化开关，模板与投稿元数据随创建提交', async () => {
    const { wordApi } = await import('@/lib/api/word')
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
    expect(findButton(h, 'np-word-template-blank')).not.toBeNull()
    await act(async () => { findButton(h, 'np-word-template-jcip')!.querySelector('input')!.click() })
    await act(async () => { setNativeValue(document.querySelector<HTMLInputElement>('[data-testid="np-rank"]')!, 'CCF-A') })
    await act(async () => { findButton(h, 'np-create')!.click() })
    await act(async () => { await vi.waitFor(() => expect(wordApi.create).toHaveBeenCalled()) })
    expect(wordApi.create).toHaveBeenCalledWith({ title: '未命名论文', template: 'jcip', venue: '中文信息学报', field: '', rank: 'CCF-A' })
  })

  it('确实未配置：默认切到 LaTeX 并提示管理员配置 JWT，手动切回 Word 仍阻止创建，不伪装成功', async () => {
    const { wordApi } = await import('@/lib/api/word')
    useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'unconfigured' } })
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
    // 断言对象=模式 Segmented 的选项（对话框描述文案里允许出现「结构化中文论文」字样）
    const modeButtons = [...(document.querySelector('[data-testid="np-mode"]')?.querySelectorAll('button') ?? [])]
    expect(modeButtons.some((b) => b.textContent?.includes('结构化'))).toBe(false)
    expect(modeButtons.find((b) => b.textContent?.includes('Word'))?.textContent).toBe('Word 论文（不可用）')
    // 默认进入 LaTeX 时即明确提示需要管理员配置，且 LaTeX 可正常创建
    const notice = findButton(h, 'np-word-unavailable')
    expect(notice?.getAttribute('data-state')).toBe('unconfigured')
    expect(notice?.textContent).toContain('尚未配置')
    expect(notice?.textContent).toContain('ONLYOFFICE_JWT_SECRET')
    expect(notice?.textContent).not.toContain('自动重试') // 未配置不是「暂时离线」，不能误导为稍等即可
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).not.toBeNull()) })
    expect(findButton(h, 'np-create')!.disabled).toBe(false)
    await act(async () => {
      for (const b of modeButtons) if (b.textContent?.includes('Word')) b.click()
    })
    expect(findButton(h, 'np-create')!.disabled).toBe(true)
    expect(findButton(h, 'np-word-unavailable')!.textContent).toContain('ONLYOFFICE_JWT_SECRET')
    expect(wordApi.create).not.toHaveBeenCalled()
  })

  // ---- Word 偶发「未就绪」修复：三种用户可见行为 ----

  function wordModeButton() {
    return [...(document.querySelector('[data-testid="np-mode"]')?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('Word'))
  }

  type HealthStatus = 'ok' | 'down' | 'checking' | 'unconfigured' | 'disabled'

  function metaResponse(ready: boolean, status: HealthStatus, extra: Record<string, unknown> = {}) {
    return new Response(JSON.stringify({
      product: 'paper', docx_export: true, word_editor: true, word_editor_ready: ready,
      word_editor_health: { status }, demo_mode: false,
      registration: { mode: 'open', invite_code_required: false, allowed_domains: [] },
      contact: { email: '', wechat: '', note: '' },
      ...extra,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  /** 拦截 fetch：/api/meta 交给 onMeta，其余返回空 JSON（模板库等由各自的 vi.mock 处理）。 */
  function stubFetch(onMeta: (call: number) => Response) {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/meta')) return onMeta(spy.mock.calls.length)
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    return spy
  }

  function metaCallsOf(spy: ReturnType<typeof stubFetch>) {
    return spy.mock.calls.filter((c) => String(c[0]).includes('/api/meta')).length
  }

  function wordNotice() {
    return document.querySelector('[data-testid="np-word-unavailable"], [data-testid="np-word-pending"]')
  }

  it('明确未配置：显示配置指引，且不轮询 /api/meta（改配置需要重启，轮询没有意义）', async () => {
    vi.useFakeTimers()
    try {
      const spy = stubFetch(() => metaResponse(false, 'unconfigured'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'unconfigured' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文（不可用）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('unconfigured')
      expect(wordNotice()?.textContent).toContain('ONLYOFFICE_JWT_SECRET')
      expect(wordNotice()?.textContent).toContain('回传应用的地址')
      const before = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
      expect(metaCallsOf(spy)).toBe(before)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('功能关闭（PAPER_STUDIO_WORD_EDITOR=off）：提示「未开启」而不是要求配置 JWT，不轮询', async () => {
    vi.useFakeTimers()
    try {
      const spy = stubFetch(() => metaResponse(false, 'disabled', { word_editor: false, word_editor_health: { status: 'disabled' } }))
      useStudio.setState({ wordEditorEnabled: false, wordEditorReady: false, wordEditorHealth: { status: 'disabled' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文（不可用）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('disabled')
      expect(wordNotice()?.textContent).toContain('未开启')
      expect(wordNotice()?.textContent).toContain('PAPER_STUDIO_WORD_EDITOR=on')
      expect(wordNotice()?.textContent).toContain('PATENT_STUDIO_WORD_EDITOR=on')
      expect(wordNotice()?.textContent).toContain('重建应用容器')
      expect(wordNotice()?.textContent).not.toContain('JWT')
      const before = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
      expect(metaCallsOf(spy)).toBe(before)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('已配置但暂时离线（后端确认超过宽限仍失败）：提示正在自动重试、可先用 LaTeX；不提示配置 JWT', async () => {
    vi.useFakeTimers()
    try {
      const spy = stubFetch(() => metaResponse(false, 'down'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'down' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文（暂不可用）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('offline')
      const text = wordNotice()?.textContent ?? ''
      expect(text).toContain('正在自动重试')
      expect(text).toContain('LaTeX')
      expect(text).not.toContain('JWT') // 离线不是配置问题
      expect(text).not.toContain('管理员')
      // LaTeX 不受影响，可正常创建
      await act(async () => { await vi.waitFor(() => expect(findButton(host, 'np-template-ieee')).not.toBeNull()) })
      expect(findButton(host, 'np-create')!.disabled).toBe(false)
      // 持续自动重试
      const before = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(metaCallsOf(spy)).toBe(before + 1)
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(metaCallsOf(spy)).toBe(before + 2)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('离线状态下手动切到 Word 并点创建：报错是「暂时不可用，可先创建 LaTeX」，不是让管理员配置', async () => {
    vi.useFakeTimers()
    try {
      const { wordApi } = await import('@/lib/api/word')
      stubFetch(() => metaResponse(false, 'down'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'down' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
      await act(async () => {
        for (const b of document.querySelectorAll<HTMLButtonElement>('[data-testid="np-mode"] button')) if (b.textContent?.includes('Word')) b.click()
      })
      // Word 不可用时创建按钮本就禁用；即使绕过禁用直接触发，也不能给出「请联系管理员配置」的误导
      const create = findButton(host, 'np-create')!
      expect(create.disabled).toBe(true)
      create.disabled = false
      await act(async () => { create.click() })
      expect(wordApi.create).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain('暂时不可用，正在自动重试')
      expect(document.body.textContent).not.toContain('请联系管理员配置')
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('/api/meta 尚未返回：显示「检查中」，不提前下结论说不可用、也不提示配置 JWT；LaTeX 仍可创建', async () => {
    vi.useFakeTimers()
    try {
      // /api/meta 一直挂起不返回：模拟服务端首次探测尚未完成 / 网络慢
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        if (String(input).includes('/api/meta')) return new Promise<Response>(() => {})
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      })
      useStudio.setState({ wordEditorEnabled: null, wordEditorReady: null, wordEditorHealth: null })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文（检查中…）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('checking')
      expect(wordNotice()?.textContent).not.toContain('JWT')
      expect(wordModeButton()?.textContent).not.toContain('不可用')
      // 元信息未知时窗口停在 Word 页签；用户可随时切到 LaTeX 正常创建
      await chooseLatex()
      await act(async () => { await vi.waitFor(() => expect(findButton(host, 'np-template-ieee')).not.toBeNull()) })
      expect(findButton(host, 'np-create')!.disabled).toBe(false)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('首次启动尚无结论：显示「检查中」而非「不可用」，LaTeX 仍可创建；服务就绪后自动启用 Word，轮询降为每 30 秒复核', async () => {
    vi.useFakeTimers()
    try {
      let metaCalls = 0
      const spy = stubFetch(() => metaResponse(++metaCalls >= 3, metaCalls >= 3 ? 'ok' : 'checking'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'checking' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文（检查中…）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('checking')
      expect(wordNotice()?.textContent).toContain('自动启用')
      expect(wordNotice()?.textContent).not.toContain('JWT')
      await act(async () => { await vi.waitFor(() => expect(findButton(host, 'np-template-ieee')).not.toBeNull()) })
      expect(findButton(host, 'np-create')!.disabled).toBe(false) // LaTeX 不受影响，可正常创建
      const callsAtOpen = metaCallsOf(spy)
      expect(callsAtOpen).toBeGreaterThanOrEqual(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(3100) }) // 3s 一次轮询
      expect(metaCallsOf(spy)).toBe(callsAtOpen + 1)
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) }) // 第 3 次 /api/meta 返回就绪
      expect(wordModeButton()?.textContent).toBe('Word 论文')
      expect(wordNotice()).toBeNull()
      expect(findButton(host, 'np-word-template-blank')).not.toBeNull()

      const afterRecover = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
      expect(metaCallsOf(spy)).toBe(afterRecover) // 恢复后不再是 3 秒轮询
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) }) // 可用期间降为每 30 秒复核一次
      expect(metaCallsOf(spy)).toBe(afterRecover + 1)
      expect(wordModeButton()?.textContent).toBe('Word 论文')
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('Word 可用期间服务掉线：30 秒复核发现后转为「自动重试」提示并让出 LaTeX，不提示配置 JWT', async () => {
    vi.useFakeTimers()
    try {
      let down = false
      const spy = stubFetch(() => metaResponse(!down, down ? 'down' : 'ok'))
      const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
      expect(wordModeButton()?.textContent).toBe('Word 论文')
      expect(wordNotice()).toBeNull()
      const before = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000) })
      expect(metaCallsOf(spy)).toBe(before) // 可用期间不频繁请求
      down = true // 文档服务在窗口打开期间停止
      await act(async () => { await vi.advanceTimersByTimeAsync(1_500) }) // 30 秒复核命中
      expect(wordModeButton()?.textContent).toBe('Word 论文（暂不可用）')
      expect(wordNotice()?.getAttribute('data-state')).toBe('offline')
      expect(wordNotice()?.textContent).toContain('正在自动重试')
      expect(wordNotice()?.textContent).not.toContain('JWT')
      await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).not.toBeNull()) })
      expect(findButton(h, 'np-create')!.disabled).toBe(false)
      const atDown = metaCallsOf(spy)
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100) }) // 转为离线后按 3 秒重查
      expect(metaCallsOf(spy)).toBe(atDown + 1)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('离线期间用户主动选择 LaTeX：服务恢复后 Word 选项恢复可用，但停留在 LaTeX（不覆盖用户选择）', async () => {
    vi.useFakeTimers()
    try {
      let metaCalls = 0
      stubFetch(() => metaResponse(++metaCalls >= 2, metaCalls >= 2 ? 'ok' : 'down'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'down' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} onZipImport={() => {}} />)
      expect(wordNotice()?.getAttribute('data-state')).toBe('offline')
      await chooseLatex() // 用户主动选择 LaTeX
      await act(async () => { await vi.waitFor(() => expect(findButton(host, 'np-template-ieee')).not.toBeNull()) })
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) }) // 轮询 -> 服务恢复
      expect(wordModeButton()?.textContent).toBe('Word 论文') // Word 选项恢复可用
      expect(wordNotice()).toBeNull()
      expect(findButton(host, 'np-template-ieee')).not.toBeNull() // 仍停留在 LaTeX
      expect(document.querySelector('[data-testid="np-word-template-blank"]')).toBeNull()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('用户未主动选择时，离线恢复后默认模式回到 Word', async () => {
    vi.useFakeTimers()
    try {
      let metaCalls = 0
      stubFetch(() => metaResponse(++metaCalls >= 2, metaCalls >= 2 ? 'ok' : 'down'))
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: { status: 'down' } })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) }) // 轮询 -> 服务恢复
      expect(wordModeButton()?.textContent).toBe('Word 论文')
      expect(findButton(host, 'np-word-template-blank')).not.toBeNull()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('后端未返回诊断字段（旧版本后端）：不猜是配置问题，按暂时离线处理并自动重试，恢复后重新启用 Word', async () => {
    vi.useFakeTimers()
    try {
      let metaCalls = 0
      stubFetch(() => {
        metaCalls += 1
        return new Response(JSON.stringify({
          product: 'paper', docx_export: true, word_editor: true, word_editor_ready: metaCalls >= 2, demo_mode: false,
          registration: { mode: 'open' }, contact: {},
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      })
      useStudio.setState({ wordEditorEnabled: true, wordEditorReady: false, wordEditorHealth: null })
      await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
      expect(wordNotice()?.getAttribute('data-state')).toBe('offline')
      expect(wordNotice()?.textContent).not.toContain('JWT')
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(wordModeButton()?.textContent).toBe('Word 论文')
      expect(useStudio.getState().wordEditorReady).toBe(true)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('上传现有 DOCX 通过原生 Word 导入接口，不转结构化，且原生 file 控件视觉隐藏不重复露出', async () => {
    const { wordApi } = await import('@/lib/api/word')
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
    const file = new File(['docx'], '期刊模板.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    const input = document.querySelector<HTMLInputElement>('[data-testid="np-word-file"]')!
    expect(input.classList.contains('sr-only')).toBe(true)
    expect(document.querySelector('label[for="np-word-file"]')?.contains(input)).toBe(true)
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(document.querySelector('[data-testid="np-word-selected"]')?.textContent).toContain('期刊模板.docx')
    await act(async () => { findButton(h, 'np-create')!.click() })
    expect(wordApi.import).toHaveBeenCalledWith(file, undefined)
    expect(wordApi.create).not.toHaveBeenCalled()
  })

  it('未提供 onZipImport（移动端）：不出现上传压缩包按钮', async () => {
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
    await chooseLatex()
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).not.toBeNull()) })
    expect(findButton(h, 'np-zip')).toBeNull()
  })
})

describe('NewPaperProjectDialog 模板库搜索', () => {
  it('搜索关键词过滤模板列表（按 venue/名称）', async () => {
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
    await chooseLatex()
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).not.toBeNull()) })
    await act(async () => { setNativeValue(document.querySelector<HTMLInputElement>('[data-testid="np-template-search"]')!, 'Springer') })
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-ieee')).toBeNull()) })
    expect(findButton(h, 'np-template-lncs_springer')).not.toBeNull()
  })

  it('清空搜索恢复全列表；模板总数=注册表长度', async () => {
    const h = await mount(<NewPaperProjectDialog open onOpenChange={() => {}} />)
    await chooseLatex()
    await act(async () => { await vi.waitFor(() => expect(findButton(h, 'np-template-elsevier_journal')).not.toBeNull()) })
    const all = document.querySelectorAll('[data-testid="np-templates"] label')
    expect(all.length).toBe(5)
  })
})
