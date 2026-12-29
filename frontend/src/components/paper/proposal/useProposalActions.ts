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
import { isInsertAnchor, type AnchorLike, type ApplyOutcome } from '../proposalApply'
import { type SelectionSnapshot, errText, extractJsonStreamField, payloadFor, sectionRangeOf, sha256Hex, truncate } from './anchorUtils'
import { effectiveProtectionFlags } from './protectionCheck'

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

export interface WordCursorAnchor {
  paragraph_index?: number | null
  paragraph_text?: string
  inline_offset?: number | null
  inline_before?: string
  inline_after?: string
  context_before?: string
  context_after?: string
  offset?: number | null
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

export function useProposalActions({
  pid,
  activePath,
  reloadSignal,
  mode,
  hideSectionOption = false,
  getSelection,
  captureCursorAnchor,
  applyProposal,
  revertProposal,
  applyFileProposal,
  revertFileProposal,
  onOpenFile,
  verifyFix,
  onProposalsChange,
}: {
  pid: string
  activePath: string | null
  reloadSignal: number
  mode: 'latex' | 'word'
  hideSectionOption?: boolean
  getSelection: () => SelectionSnapshot | null
  captureCursorAnchor?: () => Promise<WordCursorAnchor | null>
  applyProposal: (anchor: AnchorLike, suggested: string, opts?: { forceCursor?: boolean }) => ApplyOutcome | Promise<ApplyOutcome>
  revertProposal: (anchor: AnchorLike, appliedText: string) => ApplyOutcome | Promise<ApplyOutcome>
  applyFileProposal?: (anchor: AnchorLike, suggested: string) => Promise<ApplyOutcome>
  revertFileProposal?: (anchor: AnchorLike, appliedText: string) => Promise<ApplyOutcome>
  onOpenFile?: (file: string) => Promise<unknown>
  verifyFix?: (proposalId: string) => Promise<FixVerification>
  onProposalsChange?: (proposals: PaperProposal[]) => void
}) {
  const { locale } = useI18n()
  const [proposals, setProposals] = useState<PaperProposal[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'info' | 'warn'>('info')
  const [noticeNonce, setNoticeNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  /** proposal_id -> 已核对确认的具体待写入文本（文本一变立即失效，支持取消勾选） */
  const [protectedAck, setProtectedAck] = useState<Map<string, string>>(new Map())
  /** 插入型提案缺少锚点或原位置变化无法唯一确认时，提示显式按当前光标插入 */
  const [relocatePromptIds, setRelocatePromptIds] = useState<Set<string>>(new Set())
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
      onProposalsChange?.(r.proposals)
      setError('')
    } catch (e) {
      setError(errText(e))
    }
  }, [pid, onProposalsChange])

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

  const toggleProtectedAck = useCallback((proposalId: string, candidateText: string) => {
    setProtectedAck((prev) => {
      const next = new Map(prev)
      if (next.get(proposalId) === candidateText) next.delete(proposalId)
      else next.set(proposalId, candidateText)
      return next
    })
  }, [])

  const clearProtectedAck = useCallback((proposalId: string) => {
    setProtectedAck((prev) => {
      if (!prev.has(proposalId)) return prev
      const next = new Map(prev)
      next.delete(proposalId)
      return next
    })
  }, [])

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

      let payloadSel: { original_text: string; context_before: string; context_after: string }
      let offset: number | undefined
      let paragraphIndex: number | undefined
      let paragraphText: string | undefined
      let inlineOffset: number | undefined
      let inlineBefore: string | undefined
      let inlineAfter: string | undefined

      if (insertMode) {
        if (mode === 'word') {
          const wordAnchor = await captureCursorAnchor?.().catch(() => null)
          payloadSel = {
            original_text: '',
            context_before: (wordAnchor?.context_before ?? '').slice(-400),
            context_after: (wordAnchor?.context_after ?? '').slice(0, 400),
          }
          if (typeof wordAnchor?.offset === 'number' && wordAnchor.offset >= 0) offset = wordAnchor.offset
          if (typeof wordAnchor?.paragraph_index === 'number' && wordAnchor.paragraph_index >= 0) {
            paragraphIndex = wordAnchor.paragraph_index
          }
          if (typeof wordAnchor?.paragraph_text === 'string' && wordAnchor.paragraph_text) {
            paragraphText = wordAnchor.paragraph_text.slice(0, 2000)
          }
          if (typeof wordAnchor?.inline_offset === 'number' && wordAnchor.inline_offset >= 0) {
            inlineOffset = wordAnchor.inline_offset
          }
          if (typeof wordAnchor?.inline_before === 'string') {
            inlineBefore = wordAnchor.inline_before.slice(-400)
          }
          if (typeof wordAnchor?.inline_after === 'string') {
            inlineAfter = wordAnchor.inline_after.slice(0, 400)
          }
        } else {
          // LaTeX 空光标写作：记录生成时的光标偏移与前后上下文
          const doc = sel ? sel.doc : ''
          const pos = sel ? Math.max(0, Math.min(doc.length, sel.from)) : 0
          offset = sel ? pos : undefined
          payloadSel = {
            original_text: '',
            context_before: doc.slice(Math.max(0, pos - 400), pos),
            context_after: doc.slice(pos, pos + 400),
          }
        }
      } else {
        payloadSel = payloadFor(sel!.doc, text, rangeFrom, rangeTo)
        if (typeof rangeFrom === 'number' && rangeFrom >= 0) offset = rangeFrom
      }

      const baseSha = await sha256Hex(sel ? sel.doc : (paragraphText ?? ''))
      await runGenerateRequest(
        {
          mode,
          file: activePath,
          base_sha: baseSha,
          original_text: payloadSel.original_text,
          ...(offset !== undefined ? { offset } : {}),
          context_before: payloadSel.context_before,
          context_after: payloadSel.context_after,
          ...(paragraphIndex !== undefined ? { paragraph_index: paragraphIndex } : {}),
          ...(paragraphText !== undefined ? { paragraph_text: paragraphText } : {}),
          ...(inlineOffset !== undefined ? { inline_offset: inlineOffset } : {}),
          ...(inlineBefore !== undefined ? { inline_before: inlineBefore } : {}),
          ...(inlineAfter !== undefined ? { inline_after: inlineAfter } : {}),
          action,
          instruction,
          ...(contextOpts?.useGlossary ? { use_glossary: true } : {}),
          ...(contextOpts?.citeKeys && contextOpts.citeKeys.length > 0 ? { cite_keys: contextOpts.citeKeys } : {}),
        },
        action,
        proposalActionLabel(action, locale),
      )
    },
    [getSelection, captureCursorAnchor, activePath, mode, runGenerateRequest, locale, hideSectionOption, showNotice],
  )

  const refine = useCallback(
    async (
      base: PaperProposal,
      instruction: string,
      contextOpts?: { useGlossary?: boolean; citeKeys?: string[] },
    ) => {
      const trimmed = instruction.trim()
      if (!trimmed) return
      const nextAction: ProposalAction = base.action
      await runGenerateRequest(
        {
          mode,
          file: base.anchor.file,
          base_sha: base.anchor.base_sha,
          original_text: base.anchor.original_text,
          ...(typeof base.anchor.offset === 'number' ? { offset: base.anchor.offset } : {}),
          context_before: base.anchor.context_before,
          context_after: base.anchor.context_after,
          ...(typeof base.anchor.paragraph_index === 'number' ? { paragraph_index: base.anchor.paragraph_index } : {}),
          ...(base.anchor.paragraph_text ? { paragraph_text: base.anchor.paragraph_text } : {}),
          ...(typeof base.anchor.inline_offset === 'number' ? { inline_offset: base.anchor.inline_offset } : {}),
          ...(base.anchor.inline_before ? { inline_before: base.anchor.inline_before } : {}),
          ...(base.anchor.inline_after ? { inline_after: base.anchor.inline_after } : {}),
          action: nextAction,
          instruction: trimmed,
          parent_proposal_id: base.proposal_id,
          previous_suggestion: base.suggested_text,
          ...(contextOpts?.useGlossary ? { use_glossary: true } : {}),
          ...(contextOpts?.citeKeys && contextOpts.citeKeys.length > 0 ? { cite_keys: contextOpts.citeKeys } : {}),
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
    async (p: PaperProposal, suggestedOverride?: string, opts?: { forceCursor?: boolean }): Promise<boolean> => {
      const suggested = suggestedOverride ?? p.suggested_text
      if (!suggested.trim()) return false
      if (p.project_id && p.project_id !== pid) {
        showNotice(tr('该提案属于其他项目，已阻止采纳', 'This proposal belongs to another project; blocked', locale), 'warn')
        return false
      }
      // 敏感改动核对：普通采纳与编辑后采纳统一按「原文 vs 最终待写入文本」检查，确认仅对当前文本有效
      const flags = effectiveProtectionFlags(p, suggested)
      if (flags.length > 0 && protectedAck.get(p.proposal_id) !== suggested) {
        showNotice(
          tr(
            '待写入文本包含数值/引用/公式等敏感改动——请先勾选「我已核对」确认当前文本',
            'Text to apply modifies protected elements (numbers/citations/formulas) — confirm the current text first',
          ),
          'warn',
        )
        return false
      }
      // 跨文件保护：当前未打开目标文件时绝不误改其他文件，也绝不把有效提案标为失效
      if (p.anchor.file !== activePath) {
        if (onOpenFile) {
          await onOpenFile(p.anchor.file)
          showNotice(
            tr(
              `该提案属于 ${p.anchor.file}，已安全切换至目标文件——请核对位置后再次点击采纳`,
              `This proposal belongs to ${p.anchor.file}; safely switched to the target file — review and click Apply again`,
            ),
            'info',
          )
        } else {
          showNotice(
            tr(`该提案属于文件 ${p.anchor.file}，请先打开该文件再采纳`, `This proposal belongs to ${p.anchor.file}; open that file first`),
            'warn',
          )
        }
        return false
      }
      const anchor = anchorFromProposal(p, pid)
      const outcome = await applyProposal(anchor, suggested, opts)
      if (!outcome.ok) {
        const insertProposal = isInsertAnchor(anchor)
        if (outcome.reason === 'missing_anchor') {
          setRelocatePromptIds((prev) => new Set(prev).add(p.proposal_id))
          showNotice(
            tr(
              '该历史写作提案缺少插入锚点——请将光标移至目标位置后，点击卡片中的「在当前光标处插入」',
              'This legacy writing proposal has no insertion anchor — place your cursor at the target location and click "Insert at Cursor"',
            ),
            'warn',
          )
          return false
        }
        if (insertProposal && (outcome.reason === 'relocate_needed' || outcome.reason === 'ambiguous')) {
          setRelocatePromptIds((prev) => new Set(prev).add(p.proposal_id))
          showNotice(
            tr(
              '原插入位置已变化且无法唯一确认——请将光标移至目标位置后，点击「重新定位并在光标处插入」',
              'Original insertion point changed and cannot be uniquely confirmed — move your cursor and click "Insert at Cursor"',
            ),
            'warn',
          )
          return false
        }
        const msg =
          outcome.reason === 'not_found'
            ? tr('原文已变化（找不到提案时的原文）——已标记为「原文已变化」', 'Original text changed (not found) — marked as Stale', locale)
            : outcome.reason === 'ambiguous'
              ? tr('原文出现多处且无法消歧——已阻止采纳（不自动猜位置）', 'Original text appears multiple times and cannot be disambiguated — blocked', locale)
              : outcome.reason === 'file_mismatch'
                ? tr(`该提案属于文件 ${p.anchor.file}，请先打开该文件再采纳`, `This proposal belongs to ${p.anchor.file}; open that file first`, locale)
                : outcome.reason === 'project_mismatch'
                  ? tr('该提案属于其他项目，已阻止采纳', 'This proposal belongs to another project; blocked', locale)
                  : outcome.reason === 'write_failed'
                    ? tr('未能确认正文写入成功，提案未标记为已采纳——请检查编辑器状态后重试', 'Write could not be verified; proposal was not marked Applied — please retry', locale)
                    : outcome.reason === 'composing'
                    ? tr('输入法输入中，请稍候再试', 'IME composition active; please try again shortly', locale)
                    : outcome.reason === 'readonly'
                      ? tr('当前为只读模式，不能采纳', 'Read-only mode; cannot apply', locale)
                      : tr('无法在当前文档定位提案原文', 'Could not locate original text in current document', locale)
        showNotice(msg, 'warn')
        // 仅当在正确目标文件中确实找不到替换原文或歧义时才标记 stale；跨文件/插入型绝不误标失效
        if (!insertProposal && p.anchor.file === activePath && (outcome.reason === 'not_found' || outcome.reason === 'ambiguous')) {
          try {
            await paperProposalApi.setStatus(pid, p.proposal_id, 'stale')
            await refresh()
          } catch (e) {
            setError(errText(e))
          }
        }
        return false
      }
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'applied', suggested)
        showNotice(tr('已采纳到草稿（自动保存进行中；保存成功前不会写入服务器）', 'Applied to draft (autosaving; will sync to server once saved)', locale), 'info')
        setProtectedAck((prev) => {
          const next = new Map(prev)
          next.delete(p.proposal_id)
          return next
        })
        setRelocatePromptIds((prev) => {
          if (!prev.has(p.proposal_id)) return prev
          const next = new Set(prev)
          next.delete(p.proposal_id)
          return next
        })
        await refresh()
      } catch (e) {
        setError(tr(`提案已写入草稿，但状态记录失败：${errText(e)}`, `Applied to draft, but status update failed: ${errText(e)}`, locale))
        return false
      }
      if (mode === 'latex' && p.error_context && verifyFix) {
        await runVerify(p.proposal_id)
      }
      return true
    },
    [applyProposal, activePath, onOpenFile, pid, protectedAck, refresh, mode, verifyFix, runVerify, locale, showNotice],
  )

  const doUndo = useCallback(
    async (p: PaperProposal) => {
      if (p.project_id && p.project_id !== pid) {
        showNotice(tr('该提案属于其他项目，已阻止撤销', 'This proposal belongs to another project; undo blocked', locale), 'warn')
        return
      }
      const applied = p.applied_text ?? p.suggested_text
      const anchor = anchorFromProposal(p, pid)
      let outcome: ApplyOutcome
      if (p.anchor.file === activePath) {
        outcome = await revertProposal(anchor, applied)
      } else if (revertFileProposal) {
        outcome = await revertFileProposal(anchor, applied)
      } else {
        if (onOpenFile) {
          await onOpenFile(p.anchor.file)
          showNotice(
            tr(
              `该提案属于 ${p.anchor.file}，已切换至目标文件——请再次点击撤销`,
              `This proposal belongs to ${p.anchor.file}; switched to target file — click Undo again`,
            ),
            'info',
          )
        } else {
          showNotice(
            tr(`该提案属于文件 ${p.anchor.file}，请先打开该文件再撤销`, `This proposal belongs to ${p.anchor.file}; open that file first to undo`),
            'warn',
          )
        }
        return
      }
      if (!outcome.ok) {
        showNotice(
          outcome.reason === 'file_mismatch'
            ? tr(`该提案属于文件 ${p.anchor.file}，请先打开该文件再撤销`, `This proposal belongs to ${p.anchor.file}; open that file first to undo`, locale)
            : tr('无法自动撤销（正文已变化）——请在编辑器中 Ctrl+Z 撤销', 'Cannot auto-undo (text changed) — use Ctrl+Z in the editor', locale),
          'warn',
        )
        return
      }
      try {
        await paperProposalApi.setStatus(pid, p.proposal_id, 'undone')
        showNotice(
          tr(
            p.anchor.file === activePath
              ? '已撤销（回到采纳前的文本，仍可在编辑器中 Ctrl+Z 恢复）'
              : `已跨文件撤销 ${p.anchor.file} 中的修改`,
            p.anchor.file === activePath
              ? 'Undone (restored original text; Ctrl+Z remains available)'
              : `Undone change in ${p.anchor.file}`,
          ),
          'info',
        )
        await refresh()
      } catch (e) {
        setError(errText(e))
      }
    },
    [revertProposal, revertFileProposal, onOpenFile, activePath, pid, refresh, locale, showNotice],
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
        if (p.project_id && p.project_id !== pid) {
          skipped.push(tr(`${p.proposal_id}（项目不匹配）`, `${p.proposal_id} (project mismatch)`, locale))
          continue
        }
        const flags = effectiveProtectionFlags(p, p.suggested_text)
        if (flags.length > 0 && protectedAck.get(p.proposal_id) !== p.suggested_text) {
          skipped.push(tr(`${p.proposal_id}（含敏感改动未确认）`, `${p.proposal_id} (unconfirmed protected changes)`, locale))
          continue
        }
        const anchor = anchorFromProposal(p, pid)
        let outcome: ApplyOutcome
        if (p.anchor.file === activePath) {
          outcome = await applyProposal(anchor, p.suggested_text)
        } else if (applyFileProposal) {
          outcome = await applyFileProposal(anchor, p.suggested_text)
        } else {
          outcome = { ok: false, reason: 'file_mismatch' }
        }
        if (!outcome.ok) {
          const label = p.anchor.original_text ? truncate(p.anchor.original_text) : p.anchor.file
          const reasonText =
            outcome.reason === 'ambiguous'
              ? tr('位置歧义', 'ambiguous', locale)
              : outcome.reason === 'file_mismatch'
                ? tr(`不属于当前文件 ${activePath ?? ''}`, `belongs to ${p.anchor.file}`, locale)
                : outcome.reason === 'missing_anchor' || outcome.reason === 'relocate_needed'
                  ? tr('需手动定位光标插入', 'manual cursor relocation required', locale)
                  : tr('原文已变化', 'text changed', locale)
          skipped.push(`${label}（${reasonText}）`)
          continue
        }
        try {
          await paperProposalApi.setStatus(pid, p.proposal_id, 'applied', p.suggested_text)
          applied += 1
        } catch {
          skipped.push(tr(`${truncate(p.anchor.original_text || p.anchor.file)}（状态记录失败）`, `${truncate(p.anchor.original_text || p.anchor.file)} (status update failed)`, locale))
        }
      }
      setBatchSel(new Set())
      showNotice(
        tr(
          `批量采纳完成：${applied} 条已写入${skipped.length ? `；跳过 ${skipped.length} 条（${skipped.join('；')}）` : ''}`,
          `Batch apply done: ${applied} applied${skipped.length ? `; skipped ${skipped.length} (${skipped.join('; ')})` : ''}`,
          locale,
        ),
        'info',
      )
      await refresh()
    },
    [batchSel, protectedAck, applyProposal, applyFileProposal, activePath, pid, refresh, locale, showNotice],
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
    toggleProtectedAck,
    clearProtectedAck,
    relocatePromptIds,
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
