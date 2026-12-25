import { useCallback, useEffect, useState } from 'react'
import { CloudDownload, CloudUpload, Loader2, RefreshCw, Unlink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { latexApi } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * per-project GitHub/Gitea 推拉面板（v0.6.8，#5）：
 * 配置远端（https + PAT token，token 永不回传只显 has_token）→ 推送（先自动快照提交）/
 * 拉取（仅 fast-forward，分叉拒绝并给明语义）→ 变更后由工作台刷新文件/编辑器。
 */

type GitInfo = {
  remote: { url: string; branch: string; has_token: boolean } | null
  ahead: number | null
  behind: number | null
  head: string | null
}

export function LatexGitPanel({ pid, canEdit, onPulled, onBeforePush }: {
  pid: string
  canEdit: boolean
  /** 拉取实际更新了工作区时回调（刷新文件清单/编辑器/索引） */
  onPulled: () => void
  /** 推送前回调：若有未保存修改先保存到服务器，返回 false 则中止推送 */
  onBeforePush?: () => Promise<boolean>
}) {
  const { tr } = useI18n()
  const [info, setInfo] = useState<GitInfo | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [url, setUrl] = useState('')
  const [branch, setBranch] = useState('main')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState<'save' | 'push' | 'pull' | 'remove' | null>(null)
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)

  const load = useCallback(async () => {
    setLoadErr('')
    try {
      const r = await latexApi.gitStatus(pid)
      setInfo(r)
      if (r.remote) {
        setUrl((cur) => cur || r.remote!.url)
        setBranch(r.remote.branch)
      }
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e))
    }
  }, [pid])

  useEffect(() => {
    setInfo(null)
    setUrl('')
    setBranch('main')
    setToken('')
    setMsg(null)
    void load()
  }, [load])

  const act = async (kind: 'save' | 'push' | 'pull' | 'remove', force = false) => {
    setBusy(kind)
    setMsg(null)
    try {
      if (kind === 'save') {
        const r = await latexApi.gitSetRemote(pid, url, branch, token)
        setToken('')
        setMsg({ text: tr('远端已保存', 'Remote saved'), err: false })
        setInfo((cur) => ({ ...(cur ?? { ahead: null, behind: null, head: null }), remote: r.remote }))
      } else if (kind === 'push') {
        if (onBeforePush) {
          const saved = await onBeforePush()
          if (!saved) {
            setMsg({ text: tr('当前文件存在未保存修改或冲突，保存失败，已取消推送。', 'Save failed or conflict detected; push canceled.'), err: true })
            return
          }
        }
        const r = await latexApi.gitPush(pid, force)
        setMsg({
          text: tr(
            `已推送到远端（${r.sha.slice(0, 7)}）${r.forced ? '（已覆盖远端）' : r.committed ? '，本地修改已先自动快照' : ''}`,
            `Pushed to remote (${r.sha.slice(0, 7)})${r.forced ? ' (remote overwritten)' : r.committed ? ', local changes auto-snapshotted' : ''}`,
          ),
          err: false,
        })
        await load()
      } else if (kind === 'pull') {
        const r = await latexApi.gitPull(pid, force)
        if (r.changed) {
          setMsg({
            text: r.forced
              ? tr('已强制拉取：本地独立提交已放弃，工作区回到远端版本', 'Force-pulled: local-only commits discarded, workspace reset to remote')
              : tr('已拉取并更新工作区', 'Pulled and updated workspace'),
            err: false,
          })
          onPulled()
        } else {
          setMsg({
            text: r.note === 'remote_empty'
              ? tr('远端分支还没有提交（空仓库），推送后即可同步', 'Remote branch has no commits yet (empty repo); push to sync')
              : tr('远端无新提交，本地已是最新', 'Already up to date with remote'),
            err: false,
          })
        }
        await load()
      } else {
        await latexApi.gitDeleteRemote(pid)
        setUrl('')
        setBranch('main')
        setToken('')
        setMsg({ text: tr('已解除远端关联', 'Remote unlinked'), err: false })
        await load()
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      // 非快进拒绝：显式确认后覆盖远端（防丢稿默认拒绝，覆盖必须二次确认）
      if (kind === 'push' && !force && (/强制推送/.test(text) || /force.?push/i.test(text))) {
        setBusy(null)
        if (
          window.confirm(
            tr(
              '远端已有本地没有的提交（例如建仓库时初始化的 README）。\n确认用当前工程内容完全覆盖远端？远端现有版本将不可恢复。',
              'Remote contains commits not present locally (e.g., an initial README).\nOverwrite the remote completely with your current project? Existing remote history cannot be recovered.',
            ),
          )
        ) {
          await act('push', true)
        }
        return
      }
      // 分叉拒绝：拉取方向的显式逃生门——放弃本地独立提交、回到远端版本
      if (kind === 'pull' && !force && (/各有修改/.test(text) || /diverged/i.test(text))) {
        setBusy(null)
        if (
          window.confirm(
            tr(
              '本地与远端各有提交。确认放弃本地这些独立提交、把工作区完全恢复成远端版本？\n本地提交将从同步中丢弃（版本历史页签里仍有快照）。',
              'Local and remote branches have diverged. Discard local-only commits and reset workspace to match remote?\nLocal commits will be dropped from sync (snapshots remain in History).',
            ),
          )
        ) {
          await act('pull', true)
        } else {
          setMsg({
            text: tr('已保留本地版本（未强制拉取）。远端与本地各自保留，可稍后处理。', 'Kept local version (not force-pulled). Both sides remain intact.'),
            err: false,
          })
        }
        return
      }
      setMsg({ text, err: true })
    } finally {
      setBusy(null)
    }
  }

  if (info === null && !loadErr) {
    return (
      <div className="flex h-tree-row items-center gap-1.5 px-2.5 text-base text-fg-muted" data-testid="latex-git-loading">
        <Loader2 aria-hidden className="size-4 animate-spin" /> {tr('读取同步状态…', 'Loading sync status…')}
      </div>
    )
  }

  const configured = info?.remote != null

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2.5 text-sm" data-testid="latex-git">
      <p className="text-2xs leading-4 text-fg-muted">
        {tr(
          '把工程推到自己的 GitHub / Gitea 私有仓库（仅 https + 个人访问令牌）。推送前自动保存快照；.studio 产物目录永不外发。拉取只做快进合并——本地与远端各有修改时会拒绝，绝不自动覆盖。',
          'Push your project to a GitHub / Gitea repository (HTTPS + Personal Access Token). Snapshots are auto-committed before push; .studio artifacts are never sent. Pulls require fast-forward and reject diverged histories to prevent data loss.',
        )}
      </p>
      {loadErr && <p role="alert" className="text-xs text-danger">{loadErr}</p>}

      {!configured ? (
        <div className="grid gap-2" data-testid="latex-git-setup">
          <label className="grid gap-1 text-xs">
            {tr('仓库地址（https）', 'Repository URL (https)')}
            <input
              className="rounded-md border border-line bg-app px-2 py-1.5 font-mono text-xs"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/you/paper.git"
              data-testid="latex-git-url"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-xs">
              {tr('分支', 'Branch')}
              <input
                className="rounded-md border border-line bg-app px-2 py-1.5 font-mono text-xs"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                data-testid="latex-git-branch"
              />
            </label>
            <label className="grid gap-1 text-xs">
              {tr('访问令牌（PAT，首次必填）', 'Access token (PAT, required first time)')}
              <input
                type="password"
                className="rounded-md border border-line bg-app px-2 py-1.5 text-xs"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="ghp_… / gitea token"
                autoComplete="new-password"
                data-testid="latex-git-token"
              />
            </label>
          </div>
          <Button size="sm" variant="outline" disabled={!canEdit || !url || busy !== null}
            onClick={() => void act('save')} data-testid="latex-git-save">
            {busy === 'save' ? tr('保存中…', 'Saving…') : tr('保存远端', 'Save remote')}
          </Button>
        </div>
      ) : (
        <div className="grid gap-2" data-testid="latex-git-managed">
          <div className="rounded-md border border-line bg-panel p-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono" title={info!.remote!.url}>{info!.remote!.url}</span>
              <span className="shrink-0 rounded bg-sunken px-1.5 py-0.5 font-mono">{info!.remote!.branch}</span>
            </div>
            <div className="mt-1 flex items-center gap-3 text-2xs text-fg-muted">
              <span>{tr('令牌已保存', 'Token saved')}{info!.remote!.has_token ? '' : tr('（未设置，仅公共仓库可用）', ' (not set — public repos only)')}</span>
              {info!.ahead != null && (
                <span className="tabular-nums" data-testid="latex-git-counts">
                  {tr(`本地领先 ${info!.ahead} · 落后 ${info!.behind}`, `Ahead ${info!.ahead} · Behind ${info!.behind}`)}
                </span>
              )}
            </div>
          </div>
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" className="h-7 flex-1 rounded text-xs" disabled={!canEdit || busy !== null}
              onClick={() => void act('pull')} data-testid="latex-git-pull">
              {busy === 'pull' ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <CloudDownload aria-hidden className="size-3.5" />}
              {tr('拉取', 'Pull')}
            </Button>
            <Button size="sm" className="h-7 flex-1 rounded text-xs" disabled={!canEdit || busy !== null}
              onClick={() => void act('push')} data-testid="latex-git-push">
              {busy === 'push' ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <CloudUpload aria-hidden className="size-3.5" />}
              {tr('推送', 'Push')}
            </Button>
          </div>
          <button
            type="button"
            className={cn('inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-2xs text-fg-muted hover:bg-hover disabled:opacity-50')}
            disabled={!canEdit || busy !== null}
            onClick={() => void act('remove')}
            data-testid="latex-git-remove"
          >
            {busy === 'remove' ? <Loader2 aria-hidden className="size-3 animate-spin" /> : <Unlink aria-hidden className="size-3" />}
            {tr('解除远端关联', 'Unlink remote')}
          </button>
        </div>
      )}

      {msg && (
        <p role={msg.err ? 'alert' : 'status'} className={cn('text-xs', msg.err ? 'text-danger' : 'text-fg-muted')} data-testid="latex-git-msg">
          {msg.text}
        </p>
      )}
      <button
        type="button"
        className="mt-auto inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-2xs text-fg-muted hover:bg-hover"
        onClick={() => void load()}
        aria-label={tr('刷新同步状态', 'Refresh sync status')}
        data-testid="latex-git-refresh"
      >
        <RefreshCw aria-hidden className="size-3" />
        {tr('刷新状态', 'Refresh')}
      </button>
    </div>
  )
}
