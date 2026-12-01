import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { patApi, type PatTokenInfo } from '@/lib/api/pat'
import { copyText as copyToClipboard } from '@/lib/download'
import { useI18n, type Locale } from '@/lib/i18n'

function fmtTs(ts: number | null | undefined, locale: Locale): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN')
}

export function AccountTokensPanel() {
  const { locale, tr } = useI18n()
  const [tokens, setTokens] = useState<PatTokenInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [name, setName] = useState('')
  const [expiresDays, setExpiresDays] = useState('')
  const [busy, setBusy] = useState(false)
  const [revealed, setRevealed] = useState<{ id: string; token: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState<'token' | 'mcp' | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const r = await patApi.list()
      setTokens(r.tokens)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleCreate = async () => {
    if (!name.trim() || busy) return
    const trimmedDays = expiresDays.trim()
    let validDays: number | null = null
    if (trimmedDays) {
      if (!/^\d+$/.test(trimmedDays)) {
        setErr(tr('有效天数须为 1 至 3650 之间的整数', 'Expiration days must be an integer between 1 and 3650'))
        return
      }
      const n = Number(trimmedDays)
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        setErr(tr('有效天数须为 1 至 3650 之间的整数', 'Expiration days must be an integer between 1 and 3650'))
        return
      }
      validDays = n
    }
    setBusy(true)
    setErr('')
    try {
      const r = await patApi.create(name.trim(), validDays)
      setRevealed({ id: r.token.id, token: r.token.token })
      setName('')
      setExpiresDays('')
      await refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleRevoke = async (id: string) => {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      await patApi.revoke(id)
      setRevealed((cur) => (cur?.id === id ? null : cur))
      await refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const origin = typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'http://localhost:8000'
  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'paper-studio': {
          url: `${origin}/api/mcp`,
          headers: {
            Authorization: `Bearer ${revealed?.token || '<YOUR_PAT_TOKEN>'}`,
          },
        },
      },
    },
    null,
    2,
  )

  const copyText = async (txt: string, kind: 'token' | 'mcp') => {
    const ok = await copyToClipboard(txt)
    if (ok) {
      setCopiedKey(kind)
      window.setTimeout(() => setCopiedKey(null), 1500)
    } else {
      setErr(tr('无法复制，请允许浏览器访问剪贴板后重试', 'Copy failed. Please allow clipboard access and try again.'))
    }
  }

  return (
    <div className="space-y-6 text-sm" data-testid="account-tokens-panel">
      <section className="space-y-3 rounded-lg border border-border bg-panel p-4">
        <h3 className="flex items-center gap-2 font-medium text-fg-strong">
          <KeyRound aria-hidden className="size-4 text-primary" /> {tr('新建个人访问令牌（PAT）', 'Create Personal Access Token (PAT)')}
        </h3>
        <p className="text-xs text-fg-muted">
          {tr(
            '令牌通过 Authorization: Bearer 调用原生 MCP Server（POST /api/mcp）。所有 AI 写入提案仅进入待审阅队列，不会静默覆盖原稿。',
            'Tokens authenticate with the native MCP Server (POST /api/mcp) via Authorization: Bearer. All external write proposals enter the review diff queue and never overwrite manuscripts silently.',
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr('令牌用途，如 Claude Code / Cursor', 'Token name, e.g. Claude Code / Cursor')}
            className="min-w-48 flex-1 rounded-md border border-border bg-app px-3 py-1.5 text-sm"
            data-testid="pat-name-input"
          />
          <input
            type="number"
            min={1}
            max={3650}
            value={expiresDays}
            onChange={(e) => setExpiresDays(e.target.value)}
            placeholder={tr('有效天数（可选）', 'Expires in days (optional)')}
            className="w-36 rounded-md border border-border bg-app px-3 py-1.5 text-sm"
            data-testid="pat-days-input"
          />
          <Button disabled={busy || !name.trim()} onClick={() => void handleCreate()} data-testid="pat-create-btn">
            <Plus aria-hidden /> {tr('生成令牌', 'Create Token')}
          </Button>
        </div>
        {err && <p role="alert" className="text-xs text-danger">{err}</p>}
        {revealed && (
          <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs" data-testid="pat-revealed-box">
            <div className="font-medium text-warning">{tr('请立即保存该明文令牌（页面关闭或刷新后将不再完整显示）：', 'Copy this token now—it will not be shown in full again after you leave this page:')}</div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 overflow-auto rounded bg-app px-2 py-1 font-mono text-fg-strong" data-testid="pat-revealed-value">
                {revealed.token}
              </code>
              <Button size="xs" variant="outline" onClick={() => void copyText(revealed.token, 'token')}>
                {copiedKey === 'token' ? <Check aria-hidden className="size-3" /> : <Copy aria-hidden className="size-3" />}
                {copiedKey === 'token' ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-border bg-panel p-4">
        <div className="flex items-center justify-between">
          <h3 className="font-medium text-fg-strong">{tr('MCP 客户端接入配置片段', 'MCP Client Configuration')}</h3>
          <Button size="xs" variant="outline" onClick={() => void copyText(mcpSnippet, 'mcp')}>
            {copiedKey === 'mcp' ? <Check aria-hidden className="size-3" /> : <Copy aria-hidden className="size-3" />}
            {copiedKey === 'mcp' ? tr('已复制 JSON', 'Copied JSON') : tr('复制配置', 'Copy Config')}
          </Button>
        </div>
        <pre className="overflow-auto rounded border border-border bg-app p-2 font-mono text-xs text-fg">{mcpSnippet}</pre>
      </section>

      <section className="space-y-2 rounded-lg border border-border bg-panel p-4">
        <h3 className="font-medium text-fg-strong">{tr('已签发令牌', 'Issued Tokens')}</h3>
        {loading && tokens.length === 0 ? (
          <p className="text-xs text-fg-muted">{tr('正在加载令牌清单…', 'Loading tokens…')}</p>
        ) : tokens.length === 0 ? (
          <p className="text-xs text-fg-muted">{tr('暂无令牌。', 'No tokens issued yet.')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs" data-testid={`pat-row-${t.id}`}>
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-fg-strong">{t.name}</span>
                    <code className="rounded bg-sunken px-1.5 py-0.5 font-mono text-fg-muted">{t.prefix}…</code>
                    {t.revoked_at && <span className="rounded bg-danger/10 px-1.5 py-0.5 text-danger">{tr('已吊销', 'Revoked')}</span>}
                  </div>
                  <div className="text-fg-muted">
                    {tr('创建：', 'Created: ')}{fmtTs(t.created_at, locale)} · {tr('最近使用：', 'Last used: ')}{fmtTs(t.last_used_at, locale)}
                    {t.expires_at ? ` · ${tr('过期：', 'Expires: ')}${fmtTs(t.expires_at, locale)}` : ''}
                  </div>
                </div>
                {!t.revoked_at && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-danger"
                    disabled={busy}
                    onClick={() => void handleRevoke(t.id)}
                    data-testid={`pat-revoke-${t.id}`}
                  >
                    <Trash2 aria-hidden className="size-3" /> {tr('吊销', 'Revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
