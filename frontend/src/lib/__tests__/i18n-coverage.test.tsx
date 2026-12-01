// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountPage } from '@/components/account/AccountPage'
import { AdminPage } from '@/components/admin/AdminPage'
import { ChangelogPage } from '@/components/auth/ChangelogPage'
import { LandingPage } from '@/components/auth/LandingPage'
import { LoginPage } from '@/components/auth/LoginPage'
import { ManualPage } from '@/components/auth/ManualPage'
import { DeadlineCalendar } from '@/components/dashboard/DeadlineCalendar'
import { PaperDashboard } from '@/components/dashboard/PaperDashboard'
import { SharedAssetsView } from '@/components/dashboard/SharedAssetsView'
import { ScientificFigures } from '@/components/figures/ScientificFigures'
import { GlossaryPanel } from '@/components/paper/GlossaryPanel'
import { RebuttalPanel } from '@/components/rebuttal/RebuttalPanel'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { api } from '@/lib/api'
import { glossaryApi } from '@/lib/api/glossary'
import { figuresApi } from '@/lib/api/projectFigures'
import { rebuttalApi } from '@/lib/api/rebuttal'
import { sharedAssetsApi } from '@/lib/api/sharedAssets'
import { getLocale, setLocale } from '@/lib/i18n'
import type { ProjectDetail, ProjectSummary, User } from '@/lib/types'
import { DESKTOP_QUERY, useStudio } from '@/store'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const initialStore = useStudio.getInitialState()
const testQC = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } })

const now = new Date()
const currentMonthDeadline = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-20`

const enUser: User = {
  id: 'u1',
  email: 'alice@example.com',
  display_name: 'Alice Chen',
  is_superuser: true,
  title: 'Researcher',
  avatar_color: '',
}

const enProjects: ProjectSummary[] = [
  {
    id: 'word-alpha',
    title: 'Word Paper Alpha',
    mtime: 1760000000,
    source_format: 'docx',
    my_role: 'owner',
    submission: {
      stage: 'internal_review',
      keywords: 'classification, benchmark',
      venue: 'ACL 2027',
      rank: 'CCF-A',
      deadline: currentMonthDeadline,
    },
  },
  {
    id: 'latex-beta',
    title: 'LaTeX Paper Beta',
    mtime: 1770000000,
    source_format: 'latex',
    my_role: 'editor',
    submission: {
      stage: 'draft',
      venue: 'NeurIPS 2027',
    },
  },
]

let host: HTMLDivElement | null = null
let root: Root | null = null

async function resetMount() {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  host = null
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (q: string) =>
    ({
      matches: q === DESKTOP_QUERY,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  localStorage.clear()
  setLocale('zh-CN')
  useStudio.setState(initialStore, true)
  useStudio.setState({
    product: 'paper',
    authStatus: 'authed',
    user: enUser,
    settings: { ai_enabled: true },
  })
  window.location.hash = '#/'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const u = new URL(String(input), 'http://localhost')
    const p = u.pathname
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (p === '/api/notifications') return json({ items: [], unread_count: 0 })
    if (p === '/api/pat') return json({ tokens: [] })
    if (p === '/api/admin/users') return json([])
    if (p === '/api/admin/org') return json({ name: 'Acme Research Lab' })
    if (p === '/api/tags') return json({ tags: [] })
    if (p === '/api/templates') return json([])
    if (p === '/api/deadlines') return json({ items: [], counts: {}, holidays_missing: true })
    if (p === '/api/admin/settings') {
      return json({
        ai_enabled: true,
        default_collab: { editor_mode: 'edit', allow_viewer_comment: true },
        smtp: null,
        ai_daily_tokens: 200000,
        ai_user_daily_tokens: 0,
        ai_provider: null,
      })
    }
    if (p === '/api/admin/ai-usage') {
      return json({
        today_tokens: 1234,
        budget: 200000,
        by_project: [{ pid: 'word-alpha', title: 'Word Paper Alpha', today_tokens: 1234 }],
        by_model: [{ model: 'gpt-5', tokens: 1234, calls: 2 }],
        user_quota: 50000,
        by_user: [],
      })
    }
    if (p === '/api/admin/audit') {
      return json({
        items: [
          {
            id: 'e1',
            ts: 1_757_000_000,
            kind: 'ai.sent',
            actor: { id: 'u1', display_name: 'Alice Chen' },
            pid: 'word-alpha',
            data: { model: 'gpt-5' },
          },
        ],
        total: 1,
      })
    }
    if (p === '/api/admin/doctor') {
      return json({
        overall: 'ok',
        checked_at: 1_757_000_000,
        product: 'paper',
        demo_mode: false,
        checks: [{ id: 'db', name: 'Database', status: 'ok', summary: 'Connected', hint: '' }],
      })
    }
    if (p === '/api/admin/data/health') {
      return json({
        checked_at: 1_757_000_000,
        project_count: 1,
        formats: { latex: 1 },
        storage: { projects_bytes: 1024, build_cache_bytes: 0, shared_assets_bytes: 0, db_bytes: 512, total_bytes: 1536 },
        db: { exists: true, ok: true, message: 'OK', bytes: 512 },
        disk: { total_bytes: 100_000_000, used_bytes: 10_000_000, free_bytes: 90_000_000 },
        corrupt_settings: [],
        top_projects: [{ pid: 'word-alpha', title: 'Word Paper Alpha', total_bytes: 1024, cache_bytes: 0 }],
      })
    }
    return json({})
  })
})

afterEach(async () => {
  await act(async () => {
    setLocale('zh-CN')
    localStorage.clear()
    testQC.clear()
  })
  await resetMount()
  window.location.hash = '#/'
  vi.restoreAllMocks()
})

async function flushUi() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

async function mount(el: ReactElement): Promise<HTMLDivElement> {
  if (host || root) await resetMount()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root!.render(el))
  await flushUi()
  return host
}

function assertNoChinese(el: HTMLElement, context = 'EN UI') {
  const clone = el.cloneNode(true) as HTMLElement
  // The language toggle intentionally displays the target native script ("中文") when active locale is English.
  clone.querySelectorAll('[data-testid="locale-toggle"]').forEach((node) => node.remove())
  // Explicit language picker options literally displaying "中文" (e.g., export language selector).
  clone.querySelectorAll('button').forEach((btn) => {
    if (btn.textContent?.trim() === '中文') btn.remove()
  })
  const text = clone.textContent ?? ''
  const matches = text.match(/[\u4e00-\u9fff]+/g)
  expect(matches, `${context} leaked Chinese text: ${JSON.stringify(matches)}`).toBeNull()

  const attrProblems: string[] = []
  clone.querySelectorAll('[placeholder], [aria-label], [title]').forEach((node) => {
    for (const attr of ['placeholder', 'aria-label', 'title']) {
      const val = node.getAttribute(attr)
      if (val && /[\u4e00-\u9fff]/.test(val)) {
        attrProblems.push(`${attr}="${val}"`)
      }
    }
  })
  expect(attrProblems, `${context} leaked Chinese attributes: ${JSON.stringify(attrProblems)}`).toEqual([])
}

describe('English UI coverage & zero residual Chinese check', () => {
  it('LanguageToggle toggles between EN and 中文', async () => {
    const el = await mount(<LanguageToggle />)
    expect(getLocale()).toBe('zh-CN')
    expect(el.textContent).toContain('EN')
    const btn = el.querySelector<HTMLButtonElement>('[data-testid="locale-toggle"]')!
    await act(async () => btn.click())
    expect(getLocale()).toBe('en')
    expect(el.textContent).toContain('中文')
  })

  it('PaperDashboard empty state (0 papers) renders full English UI and toggles back cleanly', async () => {
    await act(async () => setLocale('en'))
    vi.spyOn(api, 'projects').mockResolvedValue([])
    const el = await mount(<PaperDashboard />)

    expect(el.textContent).toContain('Workspace')
    expect(el.textContent).toContain('All Papers')
    expect(el.textContent).toContain('My Papers')
    expect(el.textContent).toContain('Shared with Me')
    expect(el.textContent).toContain('Archived')
    expect(el.textContent).toContain('Trash')
    expect(el.textContent).toContain('0 papers')
    expect(el.textContent).toContain('No grouping')
    expect(el.textContent).toContain('Filter')
    expect(el.textContent).toContain('All formats')
    assertNoChinese(el, 'PaperDashboard empty')

    const toggle = el.querySelector<HTMLButtonElement>('[data-testid="locale-toggle"]')!
    await act(async () => toggle.click())
    await flushUi()
    expect(getLocale()).toBe('zh-CN')
    expect(el.textContent).toContain('所有项目')
  })

  it('PaperDashboard populated list & Kanban board views render zero Chinese in EN mode', async () => {
    await act(async () => setLocale('en'))
    vi.spyOn(api, 'projects').mockResolvedValue(structuredClone(enProjects))
    const el = await mount(<PaperDashboard />)

    expect(el.textContent).toContain('Word Paper Alpha')
    expect(el.textContent).toContain('ACL 2027')
    expect(el.textContent).toContain('Internal Review')
    assertNoChinese(el, 'PaperDashboard list')

    const boardBtn = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Board')
    expect(boardBtn).toBeTruthy()
    await act(async () => boardBtn!.click())
    expect(el.querySelector('.paper-board')).not.toBeNull()
    assertNoChinese(el, 'PaperDashboard board')
  })

  it('SharedAssetsView & DeadlineCalendar render English UI', async () => {
    await act(async () => setLocale('en'))
    vi.spyOn(sharedAssetsApi, 'listLibrary').mockResolvedValue({ items: [] })
    vi.spyOn(sharedAssetsApi, 'listSnippets').mockResolvedValue({ items: [] })
    const sharedEl = await mount(<SharedAssetsView />)
    assertNoChinese(sharedEl, 'SharedAssetsView')

    const calEl = await mount(<DeadlineCalendar projects={structuredClone(enProjects)} />)
    expect(calEl.textContent).toContain('ACL 2027')
    assertNoChinese(calEl, 'DeadlineCalendar')
  })

  it('Public/Auth pages (LandingPage, LoginPage, ManualPage, ChangelogPage) render zero Chinese in EN mode', async () => {
    await act(async () => setLocale('en'))
    useStudio.setState({
      authStatus: 'anon',
      user: null,
      demoMode: true,
      oidc: { enabled: true, label: '机构单点登录 (SSO)' },
    })

    const landing = await mount(<LandingPage />)
    expect(landing.textContent).toContain('Paper Studio')
    assertNoChinese(landing, 'LandingPage')

    const login = await mount(<LoginPage />)
    expect(login.querySelector('[data-testid="login-oidc-btn"]')?.textContent).toContain('Institutional SSO')
    expect(login.querySelector('[data-testid="login-demo-btn"]')?.textContent).toContain('Try Demo Workspace')
    assertNoChinese(login, 'LoginPage')

    const manual = await mount(<ManualPage />)
    expect(manual.textContent).toContain('1. Overview & 5-Minute Quickstart')
    assertNoChinese(manual, 'ManualPage')

    const changelog = await mount(<ChangelogPage />)
    expect(changelog.textContent).toContain('Changelog')
    assertNoChinese(changelog, 'ChangelogPage')
  })

  it('AccountPage & AdminPage tabs render zero Chinese in EN mode', async () => {
    await act(async () => setLocale('en'))
    window.location.hash = '#/account'
    const accEl = await mount(<AccountPage />)
    assertNoChinese(accEl, 'AccountPage profile')
    await act(async () => {
      window.location.hash = '#/account?tab=security'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    assertNoChinese(accEl, 'AccountPage security')
    await act(async () => {
      window.location.hash = '#/account?tab=ai'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await flushUi()
    assertNoChinese(accEl, 'AccountPage ai')

    window.location.hash = '#/admin'
    const admEl = await mount(
      <QueryClientProvider client={testQC}>
        <AdminPage />
      </QueryClientProvider>,
    )
    assertNoChinese(admEl, 'AdminPage members')
    for (const tab of ['org', 'audit', 'ai', 'doctor']) {
      await act(async () => {
        window.location.hash = `#/admin?tab=${tab}`
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      })
      await flushUi()
      assertNoChinese(admEl, `AdminPage ${tab}`)
    }
  })

  it('Workspace panels (GlossaryPanel, RebuttalPanel, ScientificFigures) render zero Chinese in EN mode', async () => {
    await act(async () => setLocale('en'))
    useStudio.setState({
      projects: structuredClone(enProjects),
      project: { id: 'word-alpha', title: 'Word Paper Alpha', role: 'owner' } as unknown as ProjectDetail,
    })

    vi.spyOn(glossaryApi, 'list').mockResolvedValue({
      entries: [
        {
          id: 'g1',
          term: 'Neural Network',
          category: 'term',
          aliases: ['NN'],
          symbol: '\\mathcal{N}',
          definition: 'Standard network term',
          enforce: true,
          updated_at: 1700000000,
        },
      ],
    })
    const glossEl = await mount(<GlossaryPanel pid="word-alpha" canEdit />)
    expect(glossEl.textContent).toContain('Neural Network')
    assertNoChinese(glossEl, 'GlossaryPanel')

    vi.spyOn(rebuttalApi, 'load').mockResolvedValue({
      updated_at: null,
      round: 1,
      items: [
        {
          id: 'rb-1',
          reviewer: 'Reviewer 1',
          category: 'major',
          text: 'Clarify baseline hyperparameters.',
          status: 'todo',
          location: null,
          response: '',
          edits_summary: '',
          ai_draft: null,
          updated_at: null,
          round: 1,
        },
      ],
      warnings: [],
    })
    vi.spyOn(rebuttalApi, 'rounds').mockResolvedValue({ rounds: [] })
    const rebEl = await mount(
      <RebuttalPanel pid="word-alpha" canEdit activeFile="main.tex" cursorLine={1} onJump={() => {}} />,
    )
    expect(rebEl.textContent).toContain('Rebuttal')
    assertNoChinese(rebEl, 'RebuttalPanel')

    vi.spyOn(figuresApi, 'list').mockResolvedValue({ figures: [] })
    const figEl = await mount(<ScientificFigures pid="word-alpha" />)
    assertNoChinese(figEl, 'ScientificFigures')
  })
})
