// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiDisclosurePanel } from '@/components/paper/proposal/AiDisclosurePanel'
import { PreflightPanel, type PreflightReportBase } from '@/components/paper/PreflightPanel'
import { RebuttalPanel } from '@/components/rebuttal/RebuttalPanel'
import { latexApi } from '@/lib/api/latex'
import { paperProposalApi, type AiDisclosureResponse } from '@/lib/api/paperProposals'
import { rebuttalApi, type SimulatedReviewResult } from '@/lib/api/rebuttal'
import { useStudio } from '@/store'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

vi.mock('@/lib/api/paperProposals', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/paperProposals')>()
  return {
    ...actual,
    paperProposalApi: {
      ...actual.paperProposalApi,
      disclosure: vi.fn(),
    },
  }
})

vi.mock('@/lib/api/rebuttal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/rebuttal')>()
  return {
    ...actual,
    rebuttalApi: {
      ...actual.rebuttalApi,
      load: vi.fn(),
      rounds: vi.fn(),
      parse: vi.fn(),
      simulateReview: vi.fn(),
    },
  }
})

vi.mock('@/lib/api/latex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/latex')>()
  return {
    ...actual,
    latexApi: {
      ...actual.latexApi,
      addIssue: vi.fn(),
    },
  }
})

let host: HTMLElement | null = null
let root: Root | null = null

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView ??= () => {}
  if (!URL.createObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:mock'), configurable: true })
  }
  if (!URL.revokeObjectURL) {
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
  }
})

async function mount(el: ReactElement) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(el))
  await act(async () => {
    await Promise.resolve()
  })
}

const q = (sel: string) => host?.querySelector(sel)
const btn = (testid: string) => q(`[data-testid="${testid}"]`) as HTMLButtonElement | null

beforeEach(() => {
  vi.clearAllMocks()
  useStudio.setState({ pid: 'p1', settings: { ai_enabled: true }, authStatus: 'off', aiDisabledByOrg: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  host = null
  vi.restoreAllMocks()
})

describe('Phase 2C Compliance & Review UI', () => {
  it('PreflightPanel shows inline AI fix button only when canEdit and triggers handler with fix_hint', async () => {
    const onAskAiFix = vi.fn()
    const report: PreflightReportBase = {
      ruleset_id: 'submission-readiness',
      ruleset_version: '1',
      generated_at: '2026-12-25T00:00:00Z',
      items: [
        {
          rule_id: 'sub-ethics-statements',
          status: 'warn',
          evidence: '缺少利益冲突声明',
          source: 'desk-reject',
          fix_hint: {
            file: 'main.tex',
            line: null,
            action: 'writing',
            suggested_instruction: '补充利益冲突声明段落',
          },
        },
      ],
    }

    await mount(
      <PreflightPanel
        testIdPrefix="pf"
        description="desc"
        notRunText="none"
        footerPrefix="time"
        rulesets={[{ id: 'submission-readiness', label: '就绪度', hint: 'hint' }]}
        defaultRuleset="submission-readiness"
        loadReport={async () => ({ report, expired: false })}
        runReport={async () => ({ report, expired: false })}
        canEdit
        expiredText={() => 'stale'}
        renderMeta={() => <span>meta</span>}
        onAskAiFix={onAskAiFix}
      />,
    )

    const fixBtn = btn('pf-ai-fix-sub-ethics-statements')!
    expect(fixBtn).toBeTruthy()
    expect(fixBtn.textContent).toContain('AI 生成修复提案')
    await act(async () => fixBtn.click())
    expect(onAskAiFix).toHaveBeenCalledWith(report.items[0])

    await act(async () => root?.unmount())
    host?.remove()
    await mount(
      <PreflightPanel
        testIdPrefix="pf2"
        description="desc"
        notRunText="none"
        footerPrefix="time"
        rulesets={[{ id: 'submission-readiness', label: '就绪度', hint: 'hint' }]}
        defaultRuleset="submission-readiness"
        loadReport={async () => ({ report, expired: false })}
        runReport={async () => ({ report, expired: false })}
        canEdit={false}
        expiredText={() => 'stale'}
        renderMeta={() => <span>meta</span>}
        onAskAiFix={onAskAiFix}
      />,
    )
    expect(btn('pf2-ai-fix-sub-ethics-statements')).toBeNull()
  })

  it('AiDisclosurePanel switches publisher templates and exports AI Card JSON', async () => {
    const mkResp = (template: string, format: 'markdown' | 'latex' | 'ai_card_json'): AiDisclosureResponse => ({
      lang: 'zh',
      format,
      template: template as AiDisclosureResponse['template'],
      filename: format === 'ai_card_json' ? `ai-usage-card-${template}.json` : `ai-disclosure-${template}-zh.md`,
      summary: {
        used_ai: true,
        total_proposals: 2,
        applied_count: 1,
        human_edited_count: 1,
        rejected_count: 1,
        undone_count: 0,
        pending_count: 0,
        protected_applied_count: 0,
        protected_by_flag: {},
        by_action: { polish: 1 },
        models: ['test-model'],
        files: ['main.tex'],
        time_range: { start: '2026-12-25', end: '2026-12-25' },
        generated_at: '2026-12-25T00:00:00Z',
      },
      content: format === 'ai_card_json' ? '{"schema":"paper-studio/ai-usage-card@1"}' : `TEMPLATE=${template}`,
    })
    vi.mocked(paperProposalApi.disclosure).mockImplementation(async (_pid, params) =>
      mkResp(params?.template ?? 'generic', params?.format ?? 'markdown'),
    )
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    await mount(<AiDisclosurePanel pid="p1" open proposals={[]} onClose={() => {}} onError={() => {}} />)
    expect(q('[data-testid="ai-disclosure-content"]')?.textContent).toContain('TEMPLATE=generic')

    const sel = q('[data-testid="ai-disclosure-template"]') as HTMLSelectElement
    await act(async () => {
      sel.value = 'ieee'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    expect(paperProposalApi.disclosure).toHaveBeenCalledWith('p1', { lang: 'zh', format: 'markdown', template: 'ieee' })
    expect(q('[data-testid="ai-disclosure-content"]')?.textContent).toContain('TEMPLATE=ieee')

    await act(async () => {
      btn('ai-disclosure-download-json')!.click()
      await Promise.resolve()
    })
    expect(paperProposalApi.disclosure).toHaveBeenCalledWith('p1', { lang: 'zh', format: 'ai_card_json', template: 'ieee' })
    expect(clickSpy).toHaveBeenCalled()
  })

  it('RebuttalPanel simulated review imports selected findings into Rebuttal and LaTeX Issues', async () => {
    vi.mocked(rebuttalApi.load).mockResolvedValue({ updated_at: null, round: 0, items: [], warnings: [] })
    vi.mocked(rebuttalApi.rounds).mockResolvedValue({ rounds: [] })
    const simResult: SimulatedReviewResult = {
      simulated: true,
      venue: 'NeurIPS 2026',
      focus: ['实验评估'],
      generated_at: '2026-12-25T00:00:00Z',
      summary: 'Strong idea, needs ablation.',
      strengths: ['Novel framing'],
      weaknesses: [
        {
          severity: 'major',
          section: 'Experiments',
          comment: 'Missing ablation study.',
          actionable_fix: 'Add ablation table.',
        },
      ],
      questions: ['What about runtime overhead?'],
      overall_readiness: 'minor_revision',
      meta: { source_chars: 1200, excerpt_chars: 1200, truncated: false, max_chars: 16000, preflight_included: true },
    }
    vi.mocked(rebuttalApi.simulateReview).mockResolvedValueOnce(simResult)
    vi.mocked(rebuttalApi.parse).mockResolvedValueOnce({ round: 1, items: [], warnings: [] })
    vi.mocked(latexApi.addIssue).mockResolvedValueOnce({
      id: 'i1',
      file: 'main.tex',
      line: null,
      message: 'ok',
      status: 'open',
      created_at: 1,
      resolved_at: null,
    })

    await mount(<RebuttalPanel pid="p1" canEdit activeFile="main.tex" cursorLine={1} onJump={() => {}} mode="latex" />)
    await act(async () => {
      btn('rebuttal-simulate-toggle')!.click()
      await Promise.resolve()
    })
    await act(async () => {
      btn('sim-run-btn')!.click()
      await Promise.resolve()
    })
    expect(q('[data-testid="sim-result"]')?.textContent).toContain('[模拟预演]')
    expect(q('[data-testid="sim-result"]')?.textContent).toContain('Missing ablation study.')

    await act(async () => {
      btn('sim-import-issues')!.click()
      await Promise.resolve()
    })
    expect(latexApi.addIssue).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ message: expect.stringContaining('[模拟预演][Major][Experiments]') }),
    )

    await act(async () => {
      btn('sim-import-rebuttal')!.click()
      await Promise.resolve()
    })
    expect(rebuttalApi.parse).toHaveBeenCalledWith(
      'p1',
      expect.stringContaining('[模拟预演][Experiments] Missing ablation study.'),
      'append',
    )
  })
})
