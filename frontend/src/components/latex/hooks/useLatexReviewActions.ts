import { useCallback, useState } from 'react'
import { latexApi, type LatexBuildInfo, type LatexBuildOutcome, type LatexDiagnostic } from '@/lib/api/latex'
import { type FixVerification, paperProposalApi, type ProposalAction } from '@/lib/api/paperProposals'
import { tr } from '@/lib/i18n'
import type { SaveBuildController } from '../saveBuild'
import { errText } from './useLatexSession'

function findSemanticInsertOffset(fullText: string): number {
  let pos = 0
  let fallback = fullText.length
  const lines = fullText.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const stripped = line.replace(/(?<!\\)%.*$/, '')
    if (/\\(?:bibliography\s*\{|printbibliography\b)/.test(stripped)) {
      return pos
    }
    if (/\\end\s*\{document\}/.test(stripped) && fallback === fullText.length) {
      fallback = pos
    }
    pos += line.length + 1
  }
  return fallback
}

function lineStartOffset(lines: string[], lineNumber: number): number {
  const clamped = Math.max(1, Math.min(lines.length, lineNumber))
  let offset = 0
  for (let i = 0; i < clamped - 1; i += 1) {
    offset += lines[i].length + 1
  }
  return offset
}

export function useLatexReviewActions({
  pid,
  ctrl,
  active,
  canEdit,
  getLiveContent,
  openFile,
  refreshBuilds,
  setPreviewBuildId,
  setPreviewIsOld,
  setOutcome,
  setLoadErr,
  onShowProposals,
}: {
  pid: string
  ctrl: SaveBuildController
  active: string | null
  canEdit: boolean
  getLiveContent?: () => string | null
  openFile: (rel: string) => Promise<unknown>
  refreshBuilds: () => Promise<{ builds: LatexBuildInfo[]; latest_ok_build_id: string | null } | null>
  setPreviewBuildId: (id: string | null) => void
  setPreviewIsOld: (old: boolean) => void
  setOutcome: (o: LatexBuildOutcome | null) => void
  setLoadErr: (msg: string) => void
  onShowProposals: () => void
}) {
  const [proposalTick, setProposalTick] = useState(0)

  const readFileText = useCallback(
    (file: string): string => {
      if (file === active) {
        const live = getLiveContent?.()
        if (live != null) return live
      }
      return ctrl.getContent()
    },
    [active, ctrl, getLiveContent],
  )

  const aiReviewCurrentFile = useCallback(
    async (file: string): Promise<number> => {
      const content = readFileText(file)
      if (!content.trim()) {
        throw new Error(tr(`「${file}」当前内容为空，无法进行 AI 审阅`, `"${file}" is empty and cannot be reviewed by AI`))
      }
      if (
        !window.confirm(
          tr(
            `AI 审阅将把「${file}」全文（约 ${content.length} 字符）发送给你配置的模型进行审稿，\n生成的问题清单会逐条加入 Issues。\n\n继续发送？`,
            `AI review will send the full content of "${file}" (~${content.length} chars) to your configured model,\nand add findings to Issues.\n\nContinue?`,
          ),
        )
      ) {
        return -1
      }
      const r = await latexApi.aiReview(pid, file, content)
      return r.added
    },
    [pid, readFileText],
  )

  const proposeFixFromDiag = useCallback(
    async (diag: LatexDiagnostic & { action?: ProposalAction; instruction?: string }) => {
      if (!canEdit) return
      const file = diag.file.replace(/^\.\//, '')
      try {
        if (file !== active) {
          await openFile(file)
          await new Promise((r) => setTimeout(r, 150))
        }
        if (ctrl.getPath() !== file) {
          setLoadErr(tr(`无法打开 ${file}，请手动打开后再生成修复提案`, `Could not open ${file}. Please open it manually and retry.`))
          return
        }
        const fullText = readFileText(file)
        const lines = fullText.split('\n')
        const pick = (n: number) => (n >= 1 && n <= lines.length ? lines[n - 1] : '')
        const isInsert = diag.action === 'writing'
        let offset: number
        let originalText = ''
        let contextBefore = ''
        let contextAfter = ''
        if (isInsert) {
          if (diag.line == null) {
            offset = findSemanticInsertOffset(fullText)
          } else {
            const start = lineStartOffset(lines, diag.line)
            offset = Math.min(fullText.length, start + pick(diag.line).length)
          }
          contextBefore = fullText.slice(Math.max(0, offset - 400), offset)
          contextAfter = fullText.slice(offset, offset + 400)
        } else {
          const ln = diag.line ?? 1
          let used = ln
          let lineText = pick(ln).trim()
          if (!lineText) {
            for (const d of [1, -1, 2, -2]) {
              if (pick(ln + d).trim()) {
                used = ln + d
                lineText = pick(ln + d).trim()
                break
              }
            }
          }
          if (!lineText) {
            setLoadErr(
              tr(
                '错误行附近没有可定位的文本——请手动选中相关代码后用「自定义修改」生成',
                'No locatable text near the error line — select code manually and use Custom Edit.',
              ),
            )
            return
          }
          const rawLine = pick(used)
          const lineOff = lineStartOffset(lines, used)
          const leadSpaces = rawLine.indexOf(lineText)
          offset = lineOff + Math.max(0, leadSpaces)
          originalText = lineText.slice(0, 300)
          contextBefore = `${pick(used - 2)}\n${pick(used - 1)}`.slice(-400)
          contextAfter = `${pick(used + 1)}\n${pick(used + 2)}`.slice(0, 400)
        }
        const s = ctrl.snapshot()
        const resolvedAction: ProposalAction = isInsert ? 'writing' : (diag.action ?? 'custom')
        const resolvedInstruction =
          diag.instruction ||
          tr(`修复这行 LaTeX 的问题：${diag.message.slice(0, 300)}`, `Fix this LaTeX issue: ${diag.message.slice(0, 300)}`)
        onShowProposals()
        const payload = {
          mode: 'latex' as const,
          file,
          base_sha: s.savedSha || '0'.repeat(64),
          offset,
          original_text: originalText,
          context_before: contextBefore,
          context_after: contextAfter,
          action: resolvedAction,
          instruction: resolvedInstruction,
          error_context: { file, line: diag.line, message: diag.message },
        }
        if (typeof paperProposalApi.generateStream === 'function') {
          await paperProposalApi.generateStream(pid, payload)
        } else {
          await paperProposalApi.generate(pid, payload)
        }
        onShowProposals()
        setProposalTick((t) => t + 1)
      } catch (e) {
        setLoadErr(errText(e))
      }
    },
    [pid, ctrl, active, canEdit, openFile, readFileText, setLoadErr, onShowProposals],
  )

  const verifyProposalFix = useCallback(
    async (proposalId: string): Promise<FixVerification> => {
      let s = ctrl.snapshot()
      if (s.dirty || s.saving) {
        ctrl.saveNow()
        const deadline = Date.now() + 20000
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 200))
          s = ctrl.snapshot()
          if (s.conflict || s.permLost) {
            throw new Error(
              s.conflict
                ? tr('保存冲突，请先解决冲突再验证', 'Save conflict — resolve it before verifying')
                : tr('保存失败（无写入权限），无法验证', 'Save failed (no write permission) — cannot verify'),
            )
          }
          if (!s.dirty && !s.saving) break
        }
        if (s.dirty || s.saving) throw new Error(tr('保存未在限时内完成，无法验证', 'Save timed out — cannot verify'))
      }
      const r = await paperProposalApi.verifyFix(pid, proposalId)
      setPreviewBuildId(r.verification.build_id)
      setPreviewIsOld(r.verification.build_status !== 'ok')
      void refreshBuilds().then((reply) => {
        const latest = reply?.builds[0]
        if (latest) setOutcome({ ...latest, pdf_url: null, log_url: '' } as LatexBuildOutcome)
      })
      return r.verification
    },
    [ctrl, pid, refreshBuilds, setPreviewBuildId, setPreviewIsOld, setOutcome],
  )

  return {
    proposalTick,
    aiReviewCurrentFile,
    proposeFixFromDiag,
    verifyProposalFix,
  }
}
