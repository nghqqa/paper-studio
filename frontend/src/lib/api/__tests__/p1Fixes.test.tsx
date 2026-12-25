// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-pdf', () => ({
  Document: ({ children }: { children?: unknown }) => <div>{children as never}</div>,
  Page: () => <div data-testid="mock-pdf-page" />,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } },
}))

import { AdminPage } from '@/components/admin/AdminPage'
import { AUDIT_KIND_LABEL, describeAudit } from '@/components/admin/AuditPanel'
import { DoctorPanel } from '@/components/admin/DoctorPanel'
import { ClientPdfView } from '@/components/client/ClientPdfView'
import { ApiError, handle } from '@/lib/api/net'
import { accountApi } from '@/lib/api/account'
import { DESKTOP_QUERY, useStudio } from '@/store'

let host: HTMLDivElement
let root: Root
const initial = useStudio.getInitialState()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (q) => ({ matches: q === DESKTOP_QUERY, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  useStudio.setState(initial, true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.location.hash = '#/admin?tab=templates'
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('P1 engineering fixes', () => {
  it('handle() converts non-JSON and broken JSON responses into ApiError', async () => {
    const htmlResp = new Response('<html>bad gateway</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })
    await expect(handle(htmlResp)).rejects.toBeInstanceOf(ApiError)
    const badJsonResp = new Response('{not json', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    await expect(handle(badJsonResp)).rejects.toBeInstanceOf(ApiError)
  })

  it('AuditPanel removes retired patent kinds and supports admin.backup_exported', () => {
    expect('oa.round' in AUDIT_KIND_LABEL).toBe(false)
    expect('deliver.filed' in AUDIT_KIND_LABEL).toBe(false)
    expect('deadline.done' in AUDIT_KIND_LABEL).toBe(false)
    expect(AUDIT_KIND_LABEL['admin.backup_exported']).toBe('导出备份')
    expect(
      describeAudit({
        id: '1',
        ts: 1700000000,
        kind: 'admin.backup_exported',
        actor: null,
        pid: null,
        data: { include_projects: true },
      }, 'zh-CN'),
    ).toContain('全量备份')
  })

  it('DoctorPanel shows data health & backup when /doctor returns 501 in AUTH=off mode', async () => {
    vi.spyOn(accountApi, 'doctor').mockRejectedValue(new ApiError(501, 'not implemented'))
    vi.spyOn(accountApi, 'dataHealth').mockResolvedValue({
      checked_at: 1,
      project_count: 2,
      formats: { latex: 1, docx: 1 },
      storage: { projects_bytes: 1024, build_cache_bytes: 0, shared_assets_bytes: 0, db_bytes: 0, total_bytes: 1024 },
      db: { exists: false, ok: true, message: 'ok', bytes: 0 },
      disk: { total_bytes: 10000, used_bytes: 2000, free_bytes: 8000 },
      corrupt_settings: [],
      top_projects: [],
    })
    await act(async () => root.render(<DoctorPanel />))
    expect(host.querySelector('[data-testid="doctor-auth-off-notice"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="admin-data-health"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="admin-data-backup-btn"]')).not.toBeNull()
  })

  it('AdminPage hides/degrades templates tab when authStatus is off', async () => {
    useStudio.setState({ authStatus: 'off', user: null })
    await act(async () => root.render(<AdminPage />))
    expect(host.querySelector('[data-testid="admin-tab-templates"]')).toBeNull()
    expect(host.querySelector('[data-testid="admin-templates-auth-off"]')).not.toBeNull()
  })

  it('ClientPdfView shows no patent copy when pending and provides retry button on failure', async () => {
    await act(async () => root.render(<ClientPdfView url="/api/public/tok/pdf" ready={false} />))
    expect(host.textContent).not.toContain('代理师')

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'))
    await act(async () => root.render(<ClientPdfView url="/api/public/tok/pdf" ready />))
    expect(host.querySelector('[data-testid="client-pdf-retry"]')).not.toBeNull()
  })
})
