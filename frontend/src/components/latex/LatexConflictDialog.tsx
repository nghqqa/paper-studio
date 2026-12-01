import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { computeDiff } from '@/components/paper/proposalDiff'
import { latexApi } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'

/** 409 保存冲突可视化对比与合并弹窗 */
export function LatexConflictDialog({
  pid,
  file,
  localContent,
  open,
  onOpenChange,
  onMerged,
}: {
  pid: string
  file: string
  localContent: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onMerged: (file: string, mergedContent: string, newSha: string) => void
}) {
  const { tr } = useI18n()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [serverContent, setServerContent] = useState('')
  const [serverSha, setServerSha] = useState('')
  const [merged, setMerged] = useState('')
  const reqSeqRef = useRef(0)
  const initKeyRef = useRef<string | null>(null)
  const localRef = useRef(localContent)
  localRef.current = localContent

  const loadServer = useCallback(async () => {
    if (!file) return
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError('')
    setServerContent('')
    setServerSha('')
    try {
      const res = await latexApi.read(pid, file)
      if (reqSeqRef.current !== seq) return
      setServerContent(res.content)
      setServerSha(res.sha)
    } catch (e: unknown) {
      if (reqSeqRef.current !== seq) return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (reqSeqRef.current === seq) setLoading(false)
    }
  }, [pid, file])

  useEffect(() => {
    if (!open || !file) {
      initKeyRef.current = null
      reqSeqRef.current += 1
      return
    }
    const key = `${pid}:${file}`
    if (initKeyRef.current !== key) {
      initKeyRef.current = key
      setMerged(localRef.current)
    }
    void loadServer()
  }, [open, pid, file, loadServer])

  const diffParts = useMemo(
    () => (loading ? [] : computeDiff(serverContent, localContent)),
    [loading, serverContent, localContent],
  )

  const saveMerged = async () => {
    if (saving || !serverSha) return
    setSaving(true)
    setError('')
    try {
      const reply = await latexApi.save(pid, file, merged, serverSha)
      onMerged(file, merged, reply.sha)
      onOpenChange(false)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !saving) onOpenChange(false) }}>
      <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto" data-testid="latex-conflict-dialog">
        <DialogHeader>
          <DialogTitle>{tr(`解决保存冲突：${file}`, `Resolve Save Conflict: ${file}`)}</DialogTitle>
          <DialogDescription>
            {tr(
              '红底删除段为服务器较新内容，绿底新增段为当前本地内容。请在下方编辑最终合并文本并保存。',
              'Red deletions reflect newer server content; green additions reflect your local edits. Edit the merged text below and save.',
            )}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-fg-muted">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {tr('正在读取服务器最新版本…', 'Loading latest server version…')}
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-2 font-mono leading-5" data-testid="latex-conflict-diff">
              {diffParts.map((part, idx) =>
                part.type === 'same' ? (
                  <span key={idx}>{part.text}</span>
                ) : part.type === 'del' ? (
                  <del key={idx} className="bg-danger/10 text-danger">{part.text}</del>
                ) : (
                  <ins key={idx} className="bg-ok/10 text-ok no-underline">{part.text}</ins>
                ),
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg-strong">{tr('合并结果（可直接编辑）：', 'Merged result (editable):')}</span>
              <Button type="button" size="xs" variant="outline" disabled={loading || saving} onClick={() => void loadServer()}>
                {tr('重新读取服务器版本', 'Reload server version')}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => setMerged(serverContent)}>
                {tr('填入服务器版本', 'Use server version')}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => setMerged(localContent)}>
                {tr('填入本地版本', 'Use local version')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  setMerged(
                    `% <<<<<<< ${tr('服务器版本', 'SERVER')}\n${serverContent}\n% =======\n${localContent}\n% >>>>>>> ${tr('本地修改', 'LOCAL')}`,
                  )
                }
              >
                {tr('插入冲突对照块', 'Insert conflict markers')}
              </Button>
            </div>
            <textarea
              className="h-52 w-full rounded-md border border-line bg-app p-2 font-mono text-xs leading-5 outline-none"
              value={merged}
              onChange={(e) => setMerged(e.target.value)}
              data-testid="latex-conflict-merged-input"
            />
          </div>
        )}
        {error && <p role="alert" className="text-xs text-danger-fg">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={loading || saving || !serverSha}
            onClick={() => void saveMerged()}
            data-testid="latex-conflict-save-merged"
          >
            {saving ? tr('保存中…', 'Saving…') : tr('保存合并结果', 'Save merged result')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
