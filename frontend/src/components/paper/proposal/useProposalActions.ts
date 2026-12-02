import { useCallback, useEffect, useRef, useState } from 'react'
import { errorKind } from '@/lib/api/net'
import { useStudio } from '@/store'
import {
  assistantApi,
  paperProposalApi,
  proposalActionLabel,
  type FixVerification,
  type GenerateProposalInput,
  type PaperProposal,
  type ProposalAction,
} from '@/lib/api/paperProposals'
import { tr, useI18n } from '@/lib/i18n'
import type { AnchorLike, ApplyOutcome } from '../proposalApply'
import { type SelectionSnapshot, errText, extractJsonStreamField, payloadFor, sectionRangeOf, sha256Hex, truncate } from './anchorUtils'

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

export function useProposalActions({
  pid,
  activePath,
  reloadSignal,
  mode,
  hideSectionOption = false,
  getSelection,
  applyProposal,
  revertProposal,
  verifyFix,
}: {
  pid: string
  activePath: string | null
  reloadSignal: number
  mode: 'latex' | 'word'
  hideSectionOption?: boolean
  getSelection: () => SelectionSnapshot | null
  applyProposal: (anchor: AnchorLike, suggested: string) => ApplyOutcome | Promise<ApplyOutcome>
  revertProposal: (anchor: AnchorLike, appliedText: string) => ApplyOutcome | Promise<ApplyOutcome>
  verifyFix?: (proposalId: string) => Promise<FixVerification>
}) {
  const { locale } = useI18n()
  const [proposals, setProposals] = useState<PaperProposal[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'info' | 'warn'>('info')
  const [noticeNonce, setNoticeNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [protectedAck, setProtectedAck] = useState<Set<string>>(new Set())
  const [batchSel, setBatchSel] = useState<Set<string>>(new Set())
  const [activeTask, setActiveTask] = useState<string | null>(null)
  const [reading, setReading] = useState<{ answer: string; model: string } | null>(null)
  const [readingBusy, setReadingBusy] = useState(false)
  const [readingError, setReadingError] = useState('')
  const [verifyingId, setVerifyingId] = useState<string | null>(null)
  const [streamingPreview, setStreamingPreview] = useState<string | null>(null)
  const genAbortRef = useRef<AbortController | null>(null)
  const readAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      const g = genAbortRef.current
      genAbortRef.current = null
      g?.abort()
      const r = readAbortRef.current
      readAbortRef.current = null
      r?.abort()
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const r = await paperProposalApi.list(pid)
      setProposals(r.proposals)
      setError('')
    } catch (e) {
      setError(errText(e))
    }
  }, [pid])

  useEffect(() => {
    void refresh()
  }, [refresh, reloadSignal])

  const cancelGenerate = useCallback(() => {
    genAbortRef.current?.abort()
  }, [])

  const showNotice = useCallback(
    (msg: string, tone: 'info' | 'warn' = 'info', opts?: { toast?: boolean }) => {
      setNotice(msg)
      setNoticeTone(tone)
      setNoticeNonce((n) => n + 1)
      if (opts?.toast) useStudio.getState().toast(msg, tone === 'warn' ? 'warning' : 'info')
    },
    [],
  )

  const cancelReading = useCallback(() => {
    readAbortRef.current?.abort()
  }, [])

  const runGenerateRequest = useCallback(
    async (payload: GenerateProposalInput, taskKey: string, label: string) => {
      readAbortRef.current?.abort()
      genAbortRef.current?.abort()
      const ac = new AbortController()
      genAbortRef.current = ac
      setBusy(true)
      setActiveTask(taskKey)
      setError('')
      setNotice('')
      setStreamingPreview('')
      let raw = ''
      try {
        const r = await paperProposalApi.generateStream(pid, payload, {
          signal: ac.signal,
          onDelta: (chunk) => {
            if (genAbortRef.current !== ac) return
            raw += chunk
            setStreamingPreview(extractJsonStreamField(raw, 'text'))
          },
        })
        if (genAbortRef.current !== ac) return
        showNotice(tr(`已生成提案（${label}），请在下方审阅`, `Proposal generated (${label}); review below`, locale), 'info')
        setExpanded(r.proposal.proposal_id)
        await refresh()
      } catch (e) {
        if (genAbortRef.current !== ac) return
        if (isAbortError(e)) showNotice(tr('已停止生成提案', 'Stopped generating proposal', locale), 'info')
        else if (errorKind(e) === 'empty') {
          showNotice(errText(e), 'info')
          await refresh()
        } else {
          setError(errText(e))
        }
      } finally {
        if (genAbortRef.current === ac) {
          genAbortRef.current = null
          setStreamingPreview(null)
          setBusy(false)
          setActiveTask((cur) => (cur === taskKey ? null : cur))
        }
      }
    },
    [pid, refresh, locale, showNotice],
  )

  const generate = useCallback(
    async (
      action: ProposalAction,
      instruction?: string,
      useSection = false,
      contextOpts?: { useGlossary?: boolean; citeKeys?: string[] },
    ) => {
      const sel = getSelection()
      const insertMode = action === 'writing'
      let text = sel ? sel.text : ''
      let rangeFrom = sel ? sel.from : undefined
      let rangeTo = sel ? sel.to : undefined
      if (!insertMode) {
        if (useSection) {
          if (!sel || !sel.doc.trim()) {
            showNotice(
              tr('请先在编辑器中打开文档或选中要修改的文字', 'Open a file or select text in the editor first', locale),
              'warn',
              { toast: true },
            )
            return
          }
          const range = sectionRangeOf(sel.doc, sel.from)
          if (range) {
            text = sel.doc.slice(range.from, range.to)
            rangeFrom = range.from
            rangeTo = range.to
          } else if (!sel.text.trim()) {
            showNotice(
              tr('光标不在任何章节内，请将光标移至章节正文或直接拖选文字', 'Cursor is not inside a section; move cursor into a section or select text first', locale),
              'warn',
              { toast: true },
            )
            return
          }
        } else if (!sel || !sel.text.trim()) {
          showNotice(
            hideSectionOption
              ? tr('请先在编辑器中选中要修改的文字', 'Select text in the editor first', locale)
              : tr('请先在编辑器中选中要修改的文字（或勾选底部「作用于当前章节」）', 'Select text in the editor first (or enable "Current Section" below)', locale),
            'warn',
            { toast: true },
          )
          return
        }
      }
      if (!activePath) return
      if (text.length > 8000) {
        setError(tr('选区过长（>8000 字符），请缩小范围（不支持外发整篇论文）', 'Selection too long (>8,000 chars); please select a smaller range', locale))
        return
      }
      const payloadSel = insertMode
        ? { original_text: '', context_before: '', context_after: '' }
        : payloadFor(sel!.doc, text, rangeFrom, rangeTo)
      const baseSha = await sha256Hex(sel ? sel.doc : '')
      await runGenerateRequest(
        {
          mode,
          file: activePath,
          base_sha: baseSha,
          original_text: payloadSel.original_text,
          context_before: payloadSel.context_before,
          context_after: payloadSel.context_after,
          action,
          instruction,
          ...(contextOpts?.useGlossary ? { use_glossary: true } : {}),
          ...(contextOpts?.citeKeys && contextOpts.citeKeys.length > 0 ? { cite_keys: contextOpts.citeKeys } : {}),
        },
        action,
        proposalActionLabel(action, locale),
      )
    },
    [getSelection, activePath, mode, runGenerateRequest, locale, hideSectionOption, showNotice],
  )

  const refine = useCallback(
    async (base: PaperProposal, instruction: string) => {
      const trimmed = instruction.trim()
      if (!trimmed) return
      const nextAction: ProposalAction = base.action
      await runGenerateRequest(
        {
          mode,
          file: base.anchor.file,
          base_sha: base.anchor.base_sha,
          original_text: base.anchor.original_text,
          context_before: base.anchor.context_before,
          context_after: base.anchor.context_after,
          action: nextAction,
          instruction: trimmed,
          parent_proposal_id: base.proposal_id,
          previous_suggestion: base.suggested_text,
        },
        `refine:${base.proposal_id}`,
        tr(`${proposalActionLabel(nextAction, locale)}·微调`, `${proposalActionLabel(nextAction, locale)} · Refine`, locale),
      )
    },
    [mode, runGenerateRequest, locale],
  )

  const runReading = useCallback(
    async (useSection = false) => {
      const sel = getSelection()
      let readText = sel?.text ?? ''
      if (useSection) {
        if (!sel || !sel.doc.trim()) {
          showNotice(
            tr('请先在编辑器中打开文档或选中要精读的文字', 'Open a file or select text to analyze first', locale),
            'warn',
            { toast: true },
          )
          return
        }
        const range = sectionRangeOf(sel.doc, sel.from)
        if (range) {
          readText = sel.doc.slice(range.from, range.to)
        } else if (!sel.text.trim()) {
          showNotice(
            tr('光标不在任何章节内，请将光标移至章节正文或直接拖选文字', 'Cursor is not inside a section; move cursor into a section or select text first', locale),
            'warn',
            { toast: true },
          )
          return
        }
      } else if (!sel || !readText.trim()) {
        showNotice(
          hideSectionOption
            ? tr('请先在编辑器中选中要精读的文字', 'Select text in the editor to analyze first', locale)
            : tr('请先在编辑器中选中要精读的文字（或勾选底部「作用于当前章节」）', 'Select text in the editor to analyze first (or enable "Current Section" below)', locale),
          'warn',
          { toast: true },
        )
        return
      }
      if (!activePath) return
      if (readText.length > 20000) {
        setReadingError(tr('选区过长（>2 万字符），请缩小范围', 'Selection too long (>20,000 chars); please select a smaller range', locale))
        return
      }
      genAbortRef.current?.abort()
      readAbortRef.current?.abort()
      const ac = new AbortController()
      readAbortRef.current = ac
      setReadingBusy(true)
      setReadingError('')
      setActiveTask('read')
      setReading({ answer: '', model: tr('流式生成中', 'Streaming', locale) })
      let acc = ''
      try {
        const r = await assistantApi.readStream(
          pid,
          { mode, file: activePath, text: readText },
          {
            signal: ac.signal,
            onDelta: (chunk) => {
              if (readAbortRef.current !== ac) return
              acc += chunk
              setReading({ answer: acc, model: tr('流式生成中', 'Streaming', locale) })
            },
          },
        )
        if (readAbortRef.current !== ac) return
        setReading({ answer: r.answer, model: r.model })
      } catch (e) {
        if (readAbortRef.current !== ac) return
        if (isAbortError(e)) {
          if (!acc) setReading(null)
          else setReading((prev) => (prev ? { ...prev, model: tr('已停止', 'Stopped', locale) } : null))
        } else {
          if (!acc) setReading(null)
          else setReading((prev) => (prev ? { ...prev, model: tr('已中断', 'Interrupted', locale) } : null))
          setReadingError(errText(e))
        }
      } finally {
        if (readAbortRef.current === ac) {
          readAbortRef.current = null
          setReadingBusy(false)
          setActiveTask((cur) => (cur === 'read' ? null : cur))
        }
      }
    },
    [getSelection, pid, activePath, mode, locale, hideSectionOption, showNotice],
  )

  const runVerify = useCallback(
    async (proposalId: string) => {
      if (!verifyFix) return
      setVerifyingId(proposalId)
      showNotice(tr('已采纳，正在重编译验证修复…', 'Applied; recompiling to verify fix…', locale), 'info')
      setError('')
      try {
        const ver = await verifyFix(proposalId)
        showNotice(
          ver.resolved
            ? tr(
                `修复已验证：重编译通过，目标编译错误已消失${ver.issue_resolved ? '；关联 Issue 已标记解决' : ''}`,
                `Fix verified: build passed and target error resolved${ver.issue_resolved ? '; linked issue resolved' : ''}`,
                locale,
              )
            : tr('重编译仍报错——请到 Issues 页签查看当前编译错误，可继续修改后「再次验证」', 'Build still reports errors — check Issues tab, edit, and Re-verify', locale),
          'info',
        )
        await refresh()
      } catch (e) {
        setError(tr(`修复验证失败：${errText(e)}`, `Fix verification failed: ${errText(e)}`, locale))
      } finally {
        setVerifyingId(null)
      }
    },
    [verifyFix, refresh, locale, showNotice],
  )

  const doApply = useCallback(
    async (p: PaperProposal, suggestedOverride?: string) => {
      const suggested = suggestedOverride ?? p.suggested_text
      const flags = p.protection_flags ?? []
      if (flags.length && !suggestedOverride && !protectedAck.has(p.proposal_id)) {
        showNotice(tr('该提案包含数值/引用等敏感改动——请先勾选确认', 'This proposal modifies protected elements (numbers/citations) — please check to confirm first', locale), 'info')
        return
      }
      const outcome = await applyProposal(
        { original_text: p.anchor.original_text, context_before: p.anchor.context_before, context_after: p.anchor.context_after },
        suggested,
      )
      if (!outcome.ok) {
        const msg =
          outcome.reason === 'not_found'
            ? tr('原文已变化（找不到提案时的原文）——已标记为「原文已变化」', 'Original text changed (not found) — marked as Stale', locale)
            : outcome.reason === 'ambiguous'
              ? tr('原文出现多处且无法消歧——已阻止采纳（不自动猜位置）', 'Original text appears multiple times and cannot be disambiguated — blocked', locale)
              : outcome.reason === 'file_mismatch'
                ? tr(`该提案属于文件 ${p.anchor.file}，请先打开该文件再采纳`, `This proposal belongs to ${p.anchor.file}; open that file first`, locale)
                : outcome.reason === 'composing'
                  ? tr('输入法输入中，请稍候再试', 'IME composition active; please try again shortly', locale)
                  : outcome.reason === 'readonly'
                    ? tr('当前为只读模式，不能采纳', 'Read-only mode; cannot apply', locale)
                    : tr('无法在当前文档定位提案原文', 'Could not locate original text in current document', locale)
        showNotice(msg, 'info')
        if (outcome.reason === 'not_found' || outcome.reason === 'ambiguous') {
          try {
            await paperProposalApi.setStatus(pid, p.proposal_id, 'stale')
            await refresh()
          } catch (e) {
            setError(errText(e))
          }
        }
        return
      }
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'applied', suggested)
        showNotice(tr('已采纳到草稿（自动保存进行中；保存成功前不会写入服务器）', 'Applied to draft (autosaving; will sync to server once saved)', locale), 'info')
        setProtectedAck((prev) => {
          const next = new Set(prev)
          next.delete(p.proposal_id)
          return next
        })
        await refresh()
      } catch (e) {
        setError(tr(`提案已写入草稿，但状态记录失败：${errText(e)}`, `Applied to draft, but status update failed: ${errText(e)}`, locale))
        return
      }
      if (mode === 'latex' && p.error_context && verifyFix) {
        await runVerify(p.proposal_id)
      }
    },
    [applyProposal, pid, protectedAck, refresh, mode, verifyFix, runVerify, locale, showNotice],
  )

  const doUndo = useCallback(
    async (p: PaperProposal) => {
      const applied = p.applied_text ?? p.suggested_text
      const outcome = await revertProposal({ original_text: p.anchor.original_text, context_before: '', context_after: '' }, applied)
      if (!outcome.ok) {
        showNotice(tr('无法自动撤销（正文已变化）——请在编辑器中 Ctrl+Z 撤销', 'Cannot auto-undo (text changed) — use Ctrl+Z in the editor', locale), 'info')
        return
      }
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'undone')
        showNotice(tr('已撤销（回到采纳前的文本，仍可在编辑器中 Ctrl+Z 恢复）', 'Undone (restored original text; Ctrl+Z remains available)', locale), 'info')
        await refresh()
      } catch (e) {
        setError(errText(e))
      }
    },
    [revertProposal, pid, refresh, locale, showNotice],
  )

  const doReject = useCallback(
    async (p: PaperProposal) => {
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'rejected')
        await refresh()
      } catch (e) {
        setError(errText(e))
      }
    },
    [pid, refresh],
  )

  const doBatch = useCallback(
    async (pending: PaperProposal[]) => {
      if (!batchSel.size) return
      const chosen = pending.filter((p) => batchSel.has(p.proposal_id))
      let applied = 0
      const skipped: string[] = []
      for (const p of chosen) {
        if (p.protection_flags.length && !protectedAck.has(p.proposal_id)) {
          skipped.push(tr(`${p.proposal_id}（含敏感改动未确认）`, `${p.proposal_id} (unconfirmed protected changes)`, locale))
          continue
        }
        const outcome = await applyProposal(
          { original_text: p.anchor.original_text, context_before: p.anchor.context_before, context_after: p.anchor.context_after },
          p.suggested_text,
        )
        if (!outcome.ok) {
          skipped.push(
            tr(
              `${truncate(p.anchor.original_text)}（${outcome.reason === 'ambiguous' ? '位置歧义' : '原文已变化'}）`,
              `${truncate(p.anchor.original_text)} (${outcome.reason === 'ambiguous' ? 'ambiguous' : 'text changed'})`,
              locale,
            ),
          )
          continue
        }
        try {
          await paperProposalApi.setStatus(pid, p.proposal_id, 'applied')
          applied += 1
        } catch {
          skipped.push(tr(`${truncate(p.anchor.original_text)}（状态记录失败）`, `${truncate(p.anchor.original_text)} (status update failed)`, locale))
        }
      }
      setBatchSel(new Set())
      showNotice(
        tr(
          `批量采纳完成：${applied} 条写入草稿${skipped.length ? `；跳过 ${skipped.length} 条（${skipped.join('；')}）` : ''}`,
          `Batch apply done: ${applied} applied${skipped.length ? `; skipped ${skipped.length} (${skipped.join('; ')})` : ''}`,
          locale,
        ),
        'info',
      )
      await refresh()
    },
    [batchSel, protectedAck, applyProposal, pid, refresh, locale, showNotice],
  )

  return {
    proposals,
    error,
    setError,
    notice,
    noticeTone,
    noticeNonce,
    showNotice,
    busy,
    expanded,
    setExpanded,
    protectedAck,
    setProtectedAck,
    batchSel,
    setBatchSel,
    activeTask,
    reading,
    setReading,
    readingBusy,
    readingError,
    verifyingId,
    streamingPreview,
    refresh,
    generate,
    refine,
    cancelGenerate,
    runReading,
    cancelReading,
    runVerify,
    doApply,
    doUndo,
    doReject,
    doBatch,
  }
}
