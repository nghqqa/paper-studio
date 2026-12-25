import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { fmtTokens, fmtWhen } from '@/lib/format'
import { Construction, RotateCcw, Trash2, TriangleAlert } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { EmptyState, NOT_IMPLEMENTED_TITLE } from '@/components/ui/empty-state'
import { Field, FieldControl, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { getLocale, tr, useI18n, type Locale } from '@/lib/i18n'
import { useStudio } from '@/store'
import type { OrgSettings } from '@/types/org'

const AiUsageChart = lazy(() => import('./AiUsageChart'))

export function validateBudget(raw: string, locale: Locale = getLocale()): string | undefined {
  if (raw.trim() === '') return tr('请填写日预算', 'Please enter a daily budget', locale)
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) return tr('须为不小于 0 的整数（token）', 'Must be a non-negative integer (tokens)', locale)
  return undefined
}

/**
 * AI tab（21 §4.6 / R-AI-01 / R-AI-09）：机构级开关（关闭 → 全机构所有案卷禁用外发，案级开关 disabled）·
 * 模型路由只读 · 今日用量 Chart（lazy，Recharts 只在此 tab 加载）· 日预算 → PUT /api/admin/settings.ai_daily_tokens。
 * 「本月用量」需要 AiUsageSummary 增加月度字段，见 integration_requests。
 */
export function AiPanel() {
  const { locale, tr } = useI18n()
  const settings = useStudio((s) => s.orgSettings)
  const unavailable = useStudio((s) => s.orgSettingsUnavailable)
  const saving = useStudio((s) => s.orgSettingsSaving)
  const loadOrgSettings = useStudio((s) => s.loadOrgSettings)
  const saveOrgSettings = useStudio((s) => s.saveOrgSettings)
  const usage = useStudio((s) => s.orgAiUsage)
  const usageUnavailable = useStudio((s) => s.orgAiUsageUnavailable)
  const loadOrgAiUsage = useStudio((s) => s.loadOrgAiUsage)

  useEffect(() => {
    void loadOrgSettings()
    void loadOrgAiUsage()
  }, [loadOrgSettings, loadOrgAiUsage])

  const [budget, setBudget] = useState('')
  const [budgetError, setBudgetError] = useState<string | undefined>()
  // v0.3 模型接入：管理员配置自定义 API（OpenAI 兼容）
  const [provider, setProvider] = useState({ base_url: '', api_key: '', model_interactive: '', model_heavy: '', model_fallback: '' })
  const [providerSaving, setProviderSaving] = useState(false)
  const [providerMsg, setProviderMsg] = useState<{ text: string; err: boolean } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const prevSavedProviderRef = useRef<OrgSettings['ai_provider'] | null>(null)
  const restoreClearFocusRef = useRef(false)
  const clearBtnRef = useRef<HTMLButtonElement | null>(null)
  const cancelClearBtnRef = useRef<HTMLButtonElement | null>(null)
  const urlInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const saved = settings?.ai_provider ?? null
    const prev = prevSavedProviderRef.current
    prevSavedProviderRef.current = saved
    if (saved) {
      setProvider((cur) => ({
        base_url: saved.base_url,
        model_interactive: saved.model_interactive,
        model_heavy: saved.model_heavy,
        model_fallback: saved.model_fallback,
        api_key: cur.api_key, // 密钥不回显：留空=保留已存值
      }))
    } else if (prev) {
      // 机构接入被清除（本页确认或其它管理员操作）：表单与确认态一并复位，焦点回到表单首个输入框
      setProvider({ base_url: '', api_key: '', model_interactive: '', model_heavy: '', model_fallback: '' })
      setConfirmClear(false)
      urlInputRef.current?.focus()
    }
  }, [settings?.ai_provider])
  // 确认态切换后移动焦点（必须等提交后再取 ref——queueMicrotask 会在按钮挂载前执行）：
  // 进入确认 →「取消」（安全项）；取消/清除失败 → 回到「清除」按钮
  useEffect(() => {
    if (confirmClear) cancelClearBtnRef.current?.focus()
    else if (restoreClearFocusRef.current) {
      restoreClearFocusRef.current = false
      clearBtnRef.current?.focus()
    }
  }, [confirmClear])

  const saveProvider = async (e: FormEvent) => {
    e.preventDefault()
    setProviderSaving(true); setProviderMsg(null); setConfirmClear(false)
    try {
      // PATCH 的 ai_provider 允许携带 api_key（后端 AiProviderIn），与脱敏回显类型不同
      // heavy/fallback 留空时自动沿用 interactive（用户只填一个模型名的场景）
      const interactive = provider.model_interactive || provider.model_heavy || provider.model_fallback
      await api.putOrgSettings({ ai_provider: {
        ...provider,
        api_key: provider.api_key.trim(),
        model_heavy: provider.model_heavy || interactive,
        model_fallback: provider.model_fallback || interactive,
      } as unknown as OrgSettings['ai_provider'] })
      setProvider((cur) => ({ ...cur, api_key: '' }))
      await loadOrgSettings()
      setProviderMsg({ text: tr('模型接入已保存', 'Model provider saved'), err: false })
    } catch (err) {
      setProviderMsg({ text: err instanceof Error ? err.message : String(err), err: true })
    } finally {
      setProviderSaving(false)
    }
  }

  const clearProvider = async () => {
    setProviderMsg(null)
    // 走 store 的 saveOrgSettings：PUT { ai_provider: null } 的响应直接回写 store，不再补一次 GET
    const ok = await saveOrgSettings({ ai_provider: null })
    if (ok) {
      setProviderMsg({
        text: tr('机构模型接入已清除（成员仍可在「账户 → AI 接入」使用个人 Key）', 'Team model provider cleared (members can still use personal keys)'),
        err: false,
      })
    } else {
      // 失败（store 已 toast 错误）：退出确认态，焦点回到「清除」按钮，方便重试
      restoreClearFocusRef.current = true
      setConfirmClear(false)
    }
  }

  const armClearProvider = () => setConfirmClear(true)

  const cancelClearProvider = () => {
    restoreClearFocusRef.current = true
    setConfirmClear(false)
  }

  const testProvider = async () => {
    setProviderSaving(true); setProviderMsg(null)
    try {
      const key = provider.api_key === '' && settings?.ai_provider?.has_api_key ? '__SAVED__' : provider.api_key
      const r = await api.testAiProvider({ base_url: provider.base_url, api_key: key, model: provider.model_interactive })
      setProviderMsg(r.ok
        ? { text: tr(`连接成功（模型 ${(r.models ?? []).length} 个）`, `Connected (${(r.models ?? []).length} models)`), err: false }
        : { text: r.error || tr('连接失败', 'Connection failed'), err: true })
    } catch (err) {
      setProviderMsg({ text: err instanceof Error ? err.message : String(err), err: true })
    } finally {
      setProviderSaving(false)
    }
  }
  useEffect(() => {
    if (settings) setBudget(String(settings.ai_daily_tokens))
  }, [settings])

  // ---- per-user 每日限额（v0.6.7）：护机构 key；BYOK 不占额度 ----
  const [userQuota, setUserQuota] = useState('')
  const [userQuotaError, setUserQuotaError] = useState<string | undefined>()
  const [resetBusy, setResetBusy] = useState<string | null>(null)
  useEffect(() => {
    if (settings) setUserQuota(String(settings.ai_user_daily_tokens ?? 0))
  }, [settings])
  const dayStr =
    usage?.today ||
    (() => {
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
      } catch {
        const d = new Date()
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      }
    })()
  const usersList = useStudio((s) => s.adminUsers)
  const emailOf = (uid: string) => usersList.find((u) => u.id === uid)?.email ?? null
  const todayUsers = (usage?.by_user ?? []).filter((r) => r.day === dayStr && r.used > 0)

  const onUserQuota = async (e: FormEvent) => {
    e.preventDefault()
    const err = validateBudget(userQuota, locale)
    setUserQuotaError(err)
    if (err) return
    // 上限变了：每人用量行旁的「/ 上限」要立即跟着变 → 重拉用量
    if (await saveOrgSettings({ ai_user_daily_tokens: Number(userQuota) })) void loadOrgAiUsage()
  }
  const userQuotaDirty = settings && userQuota !== String(settings.ai_user_daily_tokens ?? 0)
  const [quotaMsg, setQuotaMsg] = useState<{ text: string; err: boolean } | null>(null)
  const resetUser = async (uid: string) => {
    setResetBusy(uid)
    setQuotaMsg(null)
    try {
      await api.resetAiUsage(uid)
      await loadOrgAiUsage()
      setQuotaMsg({ text: tr('已重置该用户今日用量', 'Reset user\'s daily usage'), err: false })
    } catch (err) {
      setQuotaMsg({ text: `${tr('重置失败：', 'Reset failed: ')}${err instanceof Error ? err.message : String(err)}`, err: true })
    } finally {
      setResetBusy(null)
    }
  }

  if (unavailable) {
    return (
      <EmptyState
        icon={Construction}
        title={tr(NOT_IMPLEMENTED_TITLE, 'Feature in Development')}
        reason={tr('机构 AI 设置接口（GET/PUT /api/admin/settings）尚未提供（501）。', 'Team AI settings API (GET/PUT /api/admin/settings) is not implemented (501).')}
        data-testid="admin-ai-unavailable"
      />
    )
  }
  if (!settings) {
    return (
      <div className="grid max-w-form gap-3" aria-busy data-testid="admin-ai-loading">
        <Skeleton className="h-md-control" />
        <Skeleton className="h-24" />
      </div>
    )
  }

  const enabled = settings.ai_enabled
  const onToggle = (v: boolean) => void saveOrgSettings({ ai_enabled: v })
  const onBudget = async (e: FormEvent) => {
    e.preventDefault()
    const err = validateBudget(budget, locale)
    setBudgetError(err)
    if (err) return
    // 预算变了：顶部进度条的 budget 口径要立即跟着变 → 重拉用量
    if (await saveOrgSettings({ ai_daily_tokens: Number(budget) })) void loadOrgAiUsage()
  }
  const budgetDirty = budget !== String(settings.ai_daily_tokens)
  const pct = usage && usage.budget > 0 ? Math.min(100, Math.round((usage.today_tokens / usage.budget) * 100)) : 0
  const providerBusy = providerSaving || saving
  // 首次配置（或刚清除后重配）必须填 Key——后端同样校验（留空 ⇒ 422），这里前置拦住避免一次必败请求
  const needsNewKey = !settings.ai_provider?.has_api_key
  const canSaveProvider =
    provider.base_url.trim() !== '' && provider.model_interactive.trim() !== '' && (!needsNewKey || provider.api_key.trim() !== '')

  return (
    <div className="grid max-w-form gap-6" data-testid="admin-ai-panel">
      <section aria-labelledby="admin-ai-switch-h" className="grid gap-3">
        <h3 id="admin-ai-switch-h" className="text-sm font-semibold">{tr('团队级 AI 开关', 'Team-Wide AI Switch')}</h3>
        <div className="flex items-center justify-between gap-3 rounded-md border bg-panel px-3 py-2">
          <div className="min-w-0">
            <Label htmlFor="org-ai-enabled" className="text-sm">{tr('允许向 AI 服务外发论文项目内容', 'Allow sending paper project content to AI services')}</Label>
            <p className="text-xs text-fg-muted">{tr('关闭后所有论文项目的 AI 功能都停止外发；各项目的 AI 操作开关变为不可用。', 'When off, AI requests are blocked across all papers and per-project AI toggles are disabled.')}</p>
          </div>
          <Switch id="org-ai-enabled" checked={enabled} disabled={saving} onCheckedChange={onToggle} data-testid="org-ai-enabled" />
        </div>
        {!enabled && (
          <Alert variant="warn" data-testid="org-ai-disabled-alert">
            <TriangleAlert aria-hidden />
            <AlertTitle>{tr('AI 已对全团队关闭', 'AI Disabled Team-Wide')}</AlertTitle>
            <AlertDescription>{tr('此设置对团队内所有成员与所有论文项目生效；各项目 AI 功能将显示为禁用，直到这里重新开启。', 'This applies to all team members and papers; AI controls remain disabled until re-enabled here.')}</AlertDescription>
          </Alert>
        )}
      </section>

      <section aria-labelledby="admin-ai-provider-h" className="grid gap-2">
        <form className="grid gap-2" aria-labelledby="admin-ai-provider-h" onSubmit={(e) => void saveProvider(e)} data-testid="ai-provider-form">
          <h3 id="admin-ai-provider-h" className="text-sm font-semibold">{tr('模型接入', 'Model Provider')}</h3>
          <p className="text-xs text-fg-muted">{tr('填写 OpenAI 兼容接口地址与 API Key；日常任务/长文任务/兜底可填同一模型名。润色等功能使用此接入。', 'Enter an OpenAI-compatible API endpoint and key. Interactive, heavy, and fallback slots can share the same model name.')}</p>
          <div className="grid gap-1">
            <Label htmlFor="ai-provider-url" className="text-xs">{tr('API 地址', 'API Base URL')}</Label>
            <Input ref={urlInputRef} id="ai-provider-url" value={provider.base_url} onChange={(e) => setProvider((c) => ({ ...c, base_url: e.target.value }))} placeholder="https://api.example.com/v1" data-testid="ai-provider-url" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            <p className="text-2xs text-fg-muted">
              {tr(
                '支持主机根地址、/v1 结尾或反向代理前缀（如 https://proxy.example.com/openai/v1），请求自动保留前缀并仅拼接一个 /v1。',
                'Supports host root, /v1 suffix, or reverse-proxy prefix (e.g., https://proxy.example.com/openai/v1); prefixes are preserved with a single /v1.',
              )}
            </p>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="ai-provider-key" className="text-xs">API Key {settings.ai_provider?.has_api_key ? tr(`（已保存 ${settings.ai_provider.api_key_hint}，留空保留）`, `(saved ${settings.ai_provider.api_key_hint}, leave blank to keep)`) : ''}</Label>
            <Input id="ai-provider-key" type="password" value={provider.api_key} onChange={(e) => setProvider((c) => ({ ...c, api_key: e.target.value }))} placeholder={settings.ai_provider?.has_api_key ? tr('留空保留已存密钥', 'Leave blank to keep saved key') : 'sk-…'} data-testid="ai-provider-key" autoComplete="new-password" />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="grid gap-1">
              <Label htmlFor="ai-model-interactive" className="text-xs">{tr('日常任务模型', 'Interactive Model')}</Label>
              <Input id="ai-model-interactive" value={provider.model_interactive} onChange={(e) => setProvider((c) => ({ ...c, model_interactive: e.target.value }))} placeholder={tr('例如 gpt-4o-mini', 'e.g., gpt-4o-mini')} data-testid="ai-model-interactive" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="ai-model-heavy" className="text-xs">{tr('长文任务模型', 'Heavy Model')}</Label>
              <Input id="ai-model-heavy" value={provider.model_heavy} onChange={(e) => setProvider((c) => ({ ...c, model_heavy: e.target.value }))} data-testid="ai-model-heavy" placeholder={tr('留空 = 同日常任务模型', 'Blank = same as interactive')} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="ai-model-fallback" className="text-xs">{tr('兜底模型', 'Fallback Model')}</Label>
              <Input id="ai-model-fallback" value={provider.model_fallback} onChange={(e) => setProvider((c) => ({ ...c, model_fallback: e.target.value }))} data-testid="ai-model-fallback" placeholder={tr('留空 = 同日常任务模型', 'Blank = same as interactive')} autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            </div>
          </div>
          {providerMsg && <p className={providerMsg.err ? 'text-sm text-danger-fg' : 'text-sm text-ok-fg'} role={providerMsg.err ? 'alert' : 'status'} data-testid="ai-provider-msg">{providerMsg.text}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={providerBusy || !canSaveProvider} data-testid="ai-provider-save">{tr('保存模型接入', 'Save Provider')}</Button>
            <Button type="button" variant="outline" size="sm" disabled={providerBusy || !provider.base_url} onClick={() => void testProvider()} data-testid="ai-provider-test">{tr('测试连接', 'Test Connection')}</Button>
            {settings.ai_provider && !confirmClear && (
              <Button ref={clearBtnRef} type="button" variant="ghost" size="sm" className="text-fg-muted hover:text-danger-fg" disabled={providerBusy} onClick={armClearProvider} data-testid="ai-provider-clear">
                <Trash2 aria-hidden className="size-3.5" />
                {tr('清除机构接入', 'Clear Team Provider')}
              </Button>
            )}
            {settings.ai_provider && confirmClear && (
              <span className="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label={tr('确认清除机构模型接入', 'Confirm clearing team model provider')}>
                <span className="text-danger-fg">{tr('清除后不再使用机构 Key，成员仍可自带 Key，确认？', 'Removes team key; members can still use personal keys. Confirm?')}</span>
                <Button type="button" variant="danger" size="sm" disabled={providerBusy} onClick={() => void clearProvider()} data-testid="ai-provider-clear-confirm">
                  {tr('确认清除', 'Confirm Clear')}
                </Button>
                <Button ref={cancelClearBtnRef} type="button" variant="ghost" size="sm" disabled={providerBusy} onClick={cancelClearProvider} data-testid="ai-provider-clear-cancel">
                  {tr('取消', 'Cancel')}
                </Button>
              </span>
            )}
          </div>
        </form>
      </section>

      <section aria-labelledby="admin-ai-usage-h" className="grid gap-3">
        <h3 id="admin-ai-usage-h" className="text-sm font-semibold">{tr('今日用量', 'Today\'s Usage')}</h3>
        {usageUnavailable ? (
          <EmptyState icon={Construction} title={tr(NOT_IMPLEMENTED_TITLE, 'Feature in Development')} reason={tr('AI 用量接口（GET /api/admin/ai-usage）尚未提供（501）。', 'AI usage API (GET /api/admin/ai-usage) is not implemented (501).')} size="sm" data-testid="ai-usage-unavailable" />
        ) : !usage ? (
          <Skeleton className="h-48" data-testid="ai-usage-loading" />
        ) : (
          <div className="grid gap-3 rounded-md border bg-panel p-3" data-testid="ai-usage">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span>
                {tr('今日', 'Today')} <strong className="tabular-nums">{fmtTokens(usage.today_tokens, locale)}</strong> {tr('token', 'tokens')}
              </span>
              <span className="text-xs tabular-nums text-fg-muted">{tr('预算', 'Budget')} {fmtTokens(usage.budget, locale)} · {pct}%</span>
            </div>
            <Progress value={pct} aria-label={tr('今日用量占预算比例', 'Daily AI token usage percentage')} />
            {usage.by_project.length === 0 ? (
              <p className="text-xs text-fg-muted">{tr('今日尚无 AI 调用。', 'No AI requests today.')}</p>
            ) : (
              <Suspense fallback={<Skeleton className="h-48" />}>
                <AiUsageChart usage={usage} />
              </Suspense>
            )}
            {usage.by_model.length > 0 && (
              <ul className="flex flex-wrap gap-2 text-xs text-fg-muted" data-testid="ai-usage-by-model">
                {usage.by_model.map((m) => (
                  <li key={m.model} className="rounded-sm bg-sunken px-2 py-0.5 tabular-nums">
                    <code className="font-mono">{m.model}</code> {fmtTokens(m.tokens, locale)} · {tr(`${m.calls} 次`, `${m.calls} calls`)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="admin-ai-userquota-h" className="grid gap-3">
        <h3 id="admin-ai-userquota-h" className="text-sm font-semibold">{tr('每人每日限额', 'Per-User Daily Quota')}</h3>
        <form className="grid gap-3" onSubmit={(e) => void onUserQuota(e)} noValidate data-testid="ai-user-quota-form">
          <Field error={userQuotaError}>
            <FieldLabel>{tr('每人每日 token 上限', 'Daily tokens per user')}</FieldLabel>
            <FieldControl>
              <Input type="number" inputMode="numeric" min={0} step={10000} value={userQuota} onChange={(e) => setUserQuota(e.target.value)} className="max-w-48 tabular-nums" data-testid="ai-user-quota" />
            </FieldControl>
            <FieldDescription>
              {tr('多账号共用机构 API Key 时按人封顶：达到上限后该用户当日机构通道的 AI 调用被拒（自带 Key 不受影响）。0 表示不限。', 'Caps per-user requests using the shared team key (personal keys are unaffected). Set 0 for unlimited.')}
            </FieldDescription>
            <FieldError data-testid="ai-user-quota-error" />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={!userQuotaDirty || saving} data-testid="ai-user-quota-save">
              {saving ? tr('保存中…', 'Saving…') : tr('保存限额', 'Save Quota')}
            </Button>
            {quotaMsg && <span className={quotaMsg.err ? 'ml-2 text-xs text-danger-fg' : 'ml-2 text-xs text-ok-fg'} role="status">{quotaMsg.text}</span>}
          </div>
        </form>
        {todayUsers.length > 0 && (
          <div className="overflow-hidden rounded-md border bg-panel" data-testid="ai-usage-by-user">
            <table className="w-full text-left text-xs">
              <thead className="bg-sunken text-fg-muted">
                <tr>
                  <th className="px-2.5 py-1.5 font-medium">{tr('用户', 'User')}</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">{tr('今日用量', 'Today\'s Usage')}</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">{tr('最近调用', 'Last Call')}</th>
                  <th className="px-2.5 py-1.5 font-medium"><span className="sr-only">{tr('操作', 'Actions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {todayUsers.map((r) => (
                  <tr key={r.uid} className="border-t border-line">
                    <td className="max-w-40 truncate px-2.5 py-1.5" title={emailOf(r.uid) ?? r.uid}>
                      {emailOf(r.uid) ?? <code className="font-mono">{r.uid.slice(0, 13)}…</code>}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums">
                      {fmtTokens(r.used, locale)}
                      {usage && usage.user_quota > 0 && <span className="text-fg-muted"> / {fmtTokens(usage.user_quota, locale)}</span>}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-fg-muted">{r.updated_at ? fmtWhen(r.updated_at, undefined, locale) : '—'}</td>
                    <td className="px-2.5 py-1.5 text-right">
                      <Button size="xs" variant="ghost" disabled={resetBusy === r.uid} onClick={() => void resetUser(r.uid)} title={tr('清零该用户今日计数（解除封顶）', 'Reset this user\'s daily token counter')} data-testid={`ai-usage-reset-${r.uid}`}>
                        <RotateCcw aria-hidden className="size-3" />
                        {tr('重置', 'Reset')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="admin-ai-budget-h" className="grid gap-3">
        <h3 id="admin-ai-budget-h" className="text-sm font-semibold">{tr('日预算', 'Daily Team Budget')}</h3>
        <form className="grid gap-3" onSubmit={(e) => void onBudget(e)} noValidate data-testid="ai-budget-form">
          <Field error={budgetError}>
            <FieldLabel>{tr('每日 token 上限', 'Daily team token limit')}</FieldLabel>
            <FieldControl>
              <Input type="number" inputMode="numeric" min={0} step={1000} value={budget} onChange={(e) => setBudget(e.target.value)} className="max-w-48 tabular-nums" data-testid="ai-budget" />
            </FieldControl>
            <FieldDescription>{tr('达到上限后当日新的 AI 任务排队到次日；0 表示不限。', 'New team AI requests are deferred once reached until the next day. Set 0 for unlimited.')}</FieldDescription>
            <FieldError data-testid="ai-budget-error" />
          </Field>
          <div>
            <Button type="submit" variant="outline" disabled={!budgetDirty || saving} data-testid="ai-budget-save">
              {saving ? tr('保存中…', 'Saving…') : tr('保存预算', 'Save Budget')}
            </Button>
          </div>
        </form>
      </section>
    </div>
  )
}
