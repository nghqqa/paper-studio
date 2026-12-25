import { useCallback, useEffect, useRef, useState } from 'react'
import { errorKind } from '@/lib/api/net'
import {
  paperProposalApi,
  proposalActionLabel,
  type FixVerification,
  type GenerateProposalInput,
  type PaperProposal,
  type ProposalAction,
} from '@/lib/api/paperProposals'
import { getLocale, tr } from '@/lib/i18n'
import { useStudio } from '@/store'
import { errText, extractJsonStreamField, payloadFor, sha256Hex } from '@/components/paper/proposal/anchorUtils'
import { effectiveProtectionFlags } from '@/components/paper/proposal/protectionCheck'
import { isInsertAnchor, type AnchorLike, type ApplyOutcome } from '@/components/paper/proposalApply'
import type { InlineStreamingPreview } from '../latexInlineDiff'

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

function normPath(p: string | null | undefined): string {
  return (p ?? '').replace(/^\.\//, '')
}

function anchorFromProposal(p: PaperProposal, pid: string): AnchorLike {
  return {
    file: p.anchor.file,
    base_sha: p.anchor.base_sha,
    offset: p.anchor.offset,
    original_text: p.anchor.original_text,
    context_before: p.anchor.context_before,
    context_after: p.anchor.context_after,
    insert: p.anchor.insert ?? (p.action === 'writing' && p.anchor.original_text === ''),
    paragraph_index: p.anchor.paragraph_index,
    paragraph_text: p.anchor.paragraph_text,
    inline_offset: p.anchor.inline_offset,
    inline_before: p.anchor.inline_before,
    inline_after: p.anchor.inline_after,
    project_id: p.project_id ?? pid,
  }
}

/**
 * 编辑器行内 Inline Diff 与右侧 ProposalPanel 的统一状态与 Proposal-Only 流式协同 Hook：
 * - 所有生成均走既有 `POST /paper-proposals/generate/stream` 落盘台账；
 * - 所有采纳/拒绝均走既有 `POST /paper-proposals/{id}/status` 记账，绝不静默改稿；
 * - 带 `protection_flags` 的提案未经二次确认绝不写入编辑器。
 */
export function useLatexProposalsSync({
  pid,
  activePath,
  canEdit,
  externalTick = 0,
  applyProposal,
  verifyFix,
  onOpenFile,
}: {
  pid: string
  activePath: string | null
  canEdit: boolean
  externalTick?: number
  applyProposal: (anchor: AnchorLike, suggested: string, opts?: { forceCursor?: boolean }) => ApplyOutcome
  verifyFix?: (proposalId: string) => Promise<FixVerification>
  onOpenFile?: (file: string) => Promise<unknown>
}) {
  const [proposals, setProposals] = useState<PaperProposal[]>([])
  const [syncTick, setSyncTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [streaming, setStreaming] = useState<InlineStreamingPreview | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      const ac = abortRef.current
      abortRef.current = null
      ac?.abort()
    }
  }, [])

  const refreshProposals = useCallback(async (bumpPanel = false) => {
    try {
      const r = await paperProposalApi.list(pid)
      setProposals(r.proposals)
      if (bumpPanel) setSyncTick((t) => t + 1)
    } catch {
      /* 静默保留当前列表，右侧面板会呈现错误提示 */
    }
  }, [pid])

  useEffect(() => {
    void refreshProposals(false)
  }, [refreshProposals, externalTick])

  const cancelStream = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const handlePanelProposalsChange = useCallback((next: PaperProposal[]) => {
    setProposals(next)
  }, [])

  const generateFromEditor = useCallback(
    async ({
      action,
      instruction,
      from,
      to,
      doc,
    }: {
      action: ProposalAction
      instruction?: string
      from: number
      to: number
      doc: string
    }) => {
      const loc = getLocale()
      if (!canEdit || !activePath) return
      const isInsert = action === 'writing'
      const text = isInsert ? '' : doc.slice(from, to)
      if (!isInsert && !text.trim()) return
      if (text.length > 8000) {
        useStudio.getState().toast(
          tr('选区过长（>8000 字符），请缩小范围', 'Selection too long (>8,000 chars); please select a smaller range', loc),
          'warning',
        )
        return
      }

      abortRef.current?.abort()
      const ac = new AbortController()
      abortRef.current = ac
      const label = proposalActionLabel(action, loc)
      setBusy(true)
      setStreaming({ from, to, label, preview: '' })

      const selPayload = isInsert
        ? {
            original_text: '',
            context_before: doc.slice(Math.max(0, from - 400), from),
            context_after: doc.slice(from, from + 400),
          }
        : payloadFor(doc, text, from, to)

      const baseSha = await sha256Hex(doc)
      const body: GenerateProposalInput = {
        mode: 'latex',
        file: activePath,
        base_sha: baseSha,
        original_text: selPayload.original_text,
        offset: from,
        context_before: selPayload.context_before,
        context_after: selPayload.context_after,
        action,
        ...(instruction ? { instruction } : {}),
      }

      let raw = ''
      try {
        const res = await paperProposalApi.generateStream(pid, body, {
          signal: ac.signal,
          onDelta: (chunk) => {
            if (abortRef.current !== ac) return
            raw += chunk
            setStreaming({ from, to, label, preview: extractJsonStreamField(raw, 'text') })
          },
        })
        if (abortRef.current !== ac) return
        setFocusedId(res.proposal.proposal_id)
        setProposals((prev) => [res.proposal, ...prev.filter((p) => p.proposal_id !== res.proposal.proposal_id)])
        setSyncTick((t) => t + 1)
        useStudio.getState().toast(
          tr(`已生成「${label}」提案，可在行内对比或右侧面板采纳`, `"${label}" proposal ready — review inline or in the side panel`, loc),
          'info',
        )
      } catch (e) {
        if (abortRef.current !== ac) return
        if (isAbortError(e)) {
          useStudio.getState().toast(tr('已停止生成提案', 'Stopped generating proposal', loc), 'info')
        } else if (errorKind(e) === 'empty') {
          useStudio.getState().toast(errText(e), 'info')
          await refreshProposals(true)
        } else {
          useStudio.getState().toast(errText(e), 'error')
        }
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null
          setStreaming(null)
          setBusy(false)
        }
      }
    },
    [pid, activePath, canEdit, refreshProposals],
  )

  const refineInlineProposal = useCallback(
    async (base: PaperProposal, instruction: string) => {
      const loc = getLocale()
      const trimmed = instruction.trim()
      if (!canEdit || !trimmed) return
      abortRef.current?.abort()
      const ac = new AbortController()
      abortRef.current = ac
      const label = tr(`${proposalActionLabel(base.action, loc)}·微调`, `${proposalActionLabel(base.action, loc)} · Refine`, loc)
      const anchorPos = typeof base.anchor.offset === 'number' ? base.anchor.offset : 0
      setBusy(true)
      setStreaming({ from: anchorPos, to: anchorPos + base.anchor.original_text.length, label, preview: '' })

      let raw = ''
      try {
        const res = await paperProposalApi.generateStream(
          pid,
          {
            mode: 'latex',
            file: base.anchor.file,
            base_sha: base.anchor.base_sha,
            original_text: base.anchor.original_text,
            ...(typeof base.anchor.offset === 'number' ? { offset: base.anchor.offset } : {}),
            context_before: base.anchor.context_before,
            context_after: base.anchor.context_after,
            action: base.action,
            instruction: trimmed,
            parent_proposal_id: base.proposal_id,
            previous_suggestion: base.suggested_text,
          },
          {
            signal: ac.signal,
            onDelta: (chunk) => {
              if (abortRef.current !== ac) return
              raw += chunk
              setStreaming({ from: anchorPos, to: anchorPos + base.anchor.original_text.length, label, preview: extractJsonStreamField(raw, 'text') })
            },
          },
        )
        if (abortRef.current !== ac) return
        setFocusedId(res.proposal.proposal_id)
        setProposals((prev) => [res.proposal, ...prev.filter((p) => p.proposal_id !== res.proposal.proposal_id)])
        setSyncTick((t) => t + 1)
      } catch (e) {
        if (abortRef.current !== ac) return
        if (!isAbortError(e)) useStudio.getState().toast(errText(e), 'error')
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null
          setStreaming(null)
          setBusy(false)
        }
      }
    },
    [pid, canEdit],
  )

  const acceptInlineProposal = useCallback(
    async (p: PaperProposal, opts?: { confirmedProtection?: boolean }): Promise<boolean> => {
      const loc = getLocale()
      if (!canEdit) return false
      const flags = effectiveProtectionFlags(p, p.suggested_text)
      if (flags.length > 0 && !opts?.confirmedProtection) {
        useStudio.getState().toast(
          tr(
            '检测到敏感元素改动，请先在行内确认保护提示后再采纳',
            'Protected changes detected — please confirm the inline warning before applying',
            loc,
          ),
          'warning',
        )
        return false
      }
      if (normPath(p.anchor.file) !== normPath(activePath)) {
        if (onOpenFile) await onOpenFile(p.anchor.file)
        useStudio.getState().toast(
          tr(`该提案属于 ${p.anchor.file}，请核对位置后采纳`, `Proposal belongs to ${p.anchor.file}; review and apply there`, loc),
          'info',
        )
        return false
      }
      const outcome = applyProposal(anchorFromProposal(p, pid), p.suggested_text)
      if (!outcome.ok) {
        if (outcome.reason === 'not_found' || outcome.reason === 'ambiguous') {
          if (!isInsertAnchor(anchorFromProposal(p, pid))) {
            await paperProposalApi.setStatus(pid, p.proposal_id, 'stale').catch(() => {})
            await refreshProposals(true)
          }
        }
        useStudio.getState().toast(
          tr('原文已变化或无法唯一定位，请在右侧提案面板手动处理', 'Source text changed or ambiguous — please review in the side panel', loc),
          'warning',
        )
        return false
      }
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'applied', p.suggested_text)
        setProposals((prev) =>
          prev.map((x) => (x.proposal_id === p.proposal_id ? { ...x, status: 'applied', applied_text: p.suggested_text } : x)),
        )
        setFocusedId((cur) => (cur === p.proposal_id ? null : cur))
        setSyncTick((t) => t + 1)
        useStudio.getState().toast(
          tr('已采纳提案并记录至 AI 披露台账', 'Proposal applied and logged to AI disclosure ledger', loc),
          'info',
        )
        if (p.error_context && verifyFix) {
          void verifyFix(p.proposal_id).then(() => refreshProposals(true)).catch(() => {})
        }
        return true
      } catch (e) {
        useStudio.getState().toast(
          tr(`已写入草稿，但台账记账失败：${errText(e)}`, `Applied to draft, but status update failed: ${errText(e)}`, loc),
          'error',
        )
        return false
      }
    },
    [pid, activePath, canEdit, applyProposal, verifyFix, onOpenFile, refreshProposals],
  )

  const rejectInlineProposal = useCallback(
    async (p: PaperProposal): Promise<boolean> => {
      const loc = getLocale()
      if (!canEdit) return false
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'rejected')
        setProposals((prev) => prev.map((x) => (x.proposal_id === p.proposal_id ? { ...x, status: 'rejected' } : x)))
        setFocusedId((cur) => (cur === p.proposal_id ? null : cur))
        setSyncTick((t) => t + 1)
        useStudio.getState().toast(tr('已拒绝提案', 'Proposal rejected', loc), 'info')
        return true
      } catch (e) {
        useStudio.getState().toast(errText(e), 'error')
        return false
      }
    },
    [pid, canEdit],
  )

  return {
    proposals,
    syncTick,
    busy,
    focusedId,
    setFocusedId,
    streaming,
    cancelStream,
    refreshProposals,
    handlePanelProposalsChange,
    generateFromEditor,
    refineInlineProposal,
    acceptInlineProposal,
    rejectInlineProposal,
  }
}
