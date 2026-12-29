import { useCallback, useEffect, useRef, useState } from 'react'
import { citationStyleLabel, type CitationStyle } from '@/components/paper/library/types'
import type { AnchorLike, ApplyOutcome } from '@/components/paper/proposalApply'
import type { WordCursorAnchor } from '@/components/paper/proposal/useProposalActions'
import { libraryApi, type LibraryEntry } from '@/lib/api/library'
import { bridgeAlive, refreshDocKey, runRefsTaskAuto } from '@/lib/api/refsPlugin'
import type { WordRenumberResult } from '@/lib/api/word'
import { getLocale, tr } from '@/lib/i18n'
import { mergeCitationBrackets } from './citationBrackets'

const ASSISTANT_SOURCE = 'paper-studio-assistant'
const REFS_SOURCE = 'paper-studio-refs'
const MAX_CHARS = 8000

export function useWordRefsBridge({
  pid,
  docKeyProp,
  allowedOrigin,
  onRenumberCitations,
}: {
  pid: string
  docKeyProp: string | null
  /** 当前部署配置的 ONLYOFFICE origin（如 document_server_url）；仅允许同源或该 origin 的 postMessage */
  allowedOrigin?: string | null
  onRenumberCitations?: (style?: CitationStyle, opts?: { pruneUncited?: boolean }) => Promise<WordRenumberResult | null>
}) {
  const [selection, setSelection] = useState('')
  const [mode, setMode] = useState<'sdt' | 'plain' | null>(null)
  const [bridgeError, setBridgeError] = useState('')
  const [bibMessage, setBibMessage] = useState('')
  const [ready, setReady] = useState(false)
  const [bibBusy, setBibBusy] = useState(false)
  const [superscript, setSuperscript] = useState(true)
  const [citationStyle, setCitationStyle] = useState<CitationStyle>('gb-t-7714-2015')
  const [bibWarnings, setBibWarnings] = useState<string[]>([])
  const [stripBusy, setStripBusy] = useState(false)
  const [docKey, setDocKey] = useState<string | null>(docKeyProp)
  const docKeyRef = useRef<string | null>(docKeyProp)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    setDocKey(docKeyProp)
    docKeyRef.current = docKeyProp
  }, [docKeyProp])

  useEffect(() => {
    const allowedOrigins = new Set<string>()
    if (typeof window !== 'undefined' && window.location?.origin) {
      allowedOrigins.add(window.location.origin)
    }
    if (allowedOrigin && typeof window !== 'undefined') {
      try {
        const u = new URL(allowedOrigin, window.location.origin)
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          allowedOrigins.add(u.origin)
        }
      } catch {
        /* 忽略非法 URL */
      }
    }
    const onMessage = (event: MessageEvent) => {
      if (!event.origin || !allowedOrigins.has(event.origin)) return
      const d = event.data as { source?: string; type?: string; text?: unknown; docKey?: unknown } | null
      if (!d) return
      if (d.source === ASSISTANT_SOURCE && d.type === 'selection' && typeof d.text === 'string') {
        setSelection(d.text.slice(0, MAX_CHARS))
      }
      if (d.source === REFS_SOURCE && d.type === 'ready' && typeof d.docKey === 'string' && d.docKey === docKey) {
        setReady(true)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [docKey, allowedOrigin])

  useEffect(() => {
    if (!docKey) return
    let alive = true
    const poll = async () => {
      const k = docKeyRef.current
      let ok = k ? await bridgeAlive(k) : false
      if (!ok) {
        const fresh = await refreshDocKey(pid)
        if (fresh && fresh !== k) {
          docKeyRef.current = fresh
          setDocKey(fresh)
          ok = await bridgeAlive(fresh)
        }
      }
      if (alive) setReady(ok)
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 3000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [docKey, pid])

  const effectiveReady = Boolean(docKey) && ready

  const requireReady = useCallback(() => {
    if (!docKey) {
      setBridgeError(tr('编辑器会话未就绪（缺少文档会话键），请重开工程后再试', 'Editor session not ready (missing doc key); please reopen the project and retry'))
      return false
    }
    if (!effectiveReady) {
      setBridgeError(
        tr(
          '文献桥插件未就绪（未收到编辑器插件心跳）。请确认：①使用可编辑账号 ②编辑器已完全加载 ③点「重试探测」。生产部署首次加载后刷新一次页面即可。',
          'Reference bridge plugin not ready (no heartbeat). Please verify: (1) editable account, (2) editor fully loaded, (3) click Retry. On first production load, refresh the page once.',
        ),
      )
      return false
    }
    return true
  }, [docKey, effectiveReady])

  const insertCitations = useCallback(
    async (entries: LibraryEntry[]) => {
      if (!requireReady()) return
      setBridgeError('')
      try {
        const rids = entries.map((e) => e.reference_id)
        const reg = await libraryApi.registerCitations(pid, rids)
        const bib = await libraryApi.bibliography(pid, reg.order, citationStyle)
        let label = rids
          .map((r) => bib.labels[r] ?? '')
          .filter(Boolean)
          .join(', ')
        if (!label) throw new Error(tr('参考文献渲染为空', 'Rendered bibliography is empty'))
        if (superscript) label = mergeCitationBrackets(label)
        const res = await runRefsTaskAuto<{ mode?: string }>(
          pid,
          () => docKeyRef.current,
          setDocKey,
          'insert-citation',
          { rids, label, superscript },
        )
        setMode(res.mode === 'plain' ? 'plain' : 'sdt')
        setBibMessage(
          tr(
            `已插入引用 ${label}（写完一段后点「更新文末参考文献」同步文末列表）`,
            `Inserted citation ${label} (click "Update Bibliography" to sync the reference list)`,
          ),
        )
      } catch (e) {
        setBridgeError(e instanceof Error ? e.message : String(e))
      }
    },
    [pid, requireReady, superscript, citationStyle],
  )

  const refreshBibliography = useCallback(async () => {
    if (!requireReady()) return
    setBridgeError('')
    setBibMessage('')
    setBibWarnings([])
    setBibBusy(true)
    try {
      const collected = await runRefsTaskAuto<{ numbers?: number[]; appear_order?: number[]; in_table_count?: number }>(
        pid,
        () => docKeyRef.current,
        setDocKey,
        'collect-refs',
        {},
      )
      const numbers = collected.numbers ?? []
      const appearOrder = collected.appear_order ?? numbers
      if (!numbers.length) throw new Error(tr('文中没有引用标记 [n]（插入引用后可更新参考文献表）', 'No citation markers [n] found in document (insert citations first to update bibliography)'))
      const reg = await libraryApi.registerCitations(pid, [])
      const order = reg.order ?? []
      const cited = order.filter((_, i) => numbers.includes(i + 1))
      const stale = numbers.filter((n) => n < 1 || n > order.length)
      if (!cited.length) throw new Error(tr('扫描到引用编号但在文献库中找不到对应条目——请检查编号或重新插入引用', 'Citation numbers found in document do not match any library entries — check numbers or reinsert citations'))
      const bib = await libraryApi.bibliography(pid, cited, citationStyle)
      const numOf = new Map<string, number>()
      order.forEach((rid, i) => numOf.set(rid, i + 1))
      const items = bib.bibliography.map((text, k) =>
        text.replace(/^(\s*)(?:\[\d+\]|\d+[.):])/, (_m, sp: string) => `${sp}[${numOf.get(cited[k]) ?? k + 1}]`),
      )
      await runRefsTaskAuto(pid, () => docKeyRef.current, setDocKey, 'set-bibliography', { items })
      setMode('sdt')
      const warnings: string[] = []
      let inverted = false
      for (let i = 1; i < appearOrder.length; i += 1) {
        if (appearOrder[i] <= appearOrder[i - 1]) {
          inverted = true
          break
        }
      }
      if (inverted) {
        warnings.push(
          tr(
            `检测到顺序标引倒置：正文引用首次出现顺序为 [${appearOrder.join(',')}]，与编号升序不符——` +
              '顺序编码制要求编号按首次出现顺序递增，请检查引用位置或重新插入引用',
            `Out-of-order citations detected: first appearance order is [${appearOrder.join(',')}], not ascending — sequential numbering requires ascending order of appearance; check positions or renumber`,
          ),
        )
      }
      const uniq = [...new Set(numbers)].sort((a, b) => a - b)
      const missing: number[] = []
      for (let n = uniq[0]; n <= uniq[uniq.length - 1]; n += 1) {
        if (!uniq.includes(n)) missing.push(n)
      }
      if (missing.length) {
        const missingText = missing.length <= 5 ? `[${missing.join('],[')}]` : tr(`${missing.length} 个编号`, `${missing.length} numbers`)
        warnings.push(
          tr(
            `检测到编号断号：正文缺少 ${missingText}——对应引用可能已被删除但正文未同步，请检查引用标记`,
            `Gap in citation numbering: missing ${missingText} — corresponding citations may have been deleted without syncing; check citation markers`,
          ),
        )
      }
      setBibWarnings(warnings)
      const staleText =
        stale.length === 0
          ? ''
          : stale.length <= 3
            ? tr(`；忽略失效标记 [${stale.join(',')}]`, `; ignored invalid markers [${stale.join(',')}]`)
            : tr(`；忽略失效标记 ${stale.length} 处（多为模板示例文字，无对应文献）`, `; ignored ${stale.length} invalid markers (likely template placeholders without library entries)`)
      setBibMessage(
        tr(
          `已更新参考文献表：识别 ${numbers.length} 处引用标记 → 收录 ${cited.length} 条${staleText}`,
          `Updated bibliography: found ${numbers.length} citation markers → included ${cited.length} entries${staleText}`,
        ),
      )
    } catch (e) {
      setBridgeError(e instanceof Error ? e.message : String(e))
    } finally {
      setBibBusy(false)
    }
  }, [pid, requireReady, citationStyle])

  const stripBibMarkers = useCallback(async () => {
    if (!requireReady()) return
    setBridgeError('')
    setBibMessage('')
    setBibWarnings([])
    setStripBusy(true)
    try {
      const res = await runRefsTaskAuto<{ removed?: number; entries?: number }>(
        pid,
        () => docKeyRef.current,
        setDocKey,
        'strip-bib-markers',
        {},
      )
      setBibMessage(
        tr(
          `已清理参考文献托管标记（${res.removed ?? 0} 个），${res.entries ?? 0} 条文献条目原样保留——定稿版不再带平台标记`,
          `Stripped ${res.removed ?? 0} managed bibliography marker(s); ${res.entries ?? 0} entries preserved as plain text — ready for final submission`,
        ),
      )
    } catch (e) {
      setBridgeError(e instanceof Error ? e.message : String(e))
    } finally {
      setStripBusy(false)
    }
  }, [pid, requireReady])

  const renumberCitations = useCallback(
    async (style?: CitationStyle, opts?: { pruneUncited?: boolean }): Promise<WordRenumberResult | null> => {
      if (!onRenumberCitations) return null
      setBridgeError('')
      setBibMessage('')
      setBibWarnings([])
      const res = opts ? await onRenumberCitations(style, opts) : await onRenumberCitations(style)
      if (!res) return null
      setBibWarnings(res.warnings ?? [])
      const styleLabel = citationStyleLabel(style ?? 'gb-t-7714-2015', getLocale()).replace(/（默认）| \(Default\)/, '')
      setBibMessage(
        res.changed
          ? tr(
              `已按出现顺序重排 ${Object.keys(res.mapping).length} 处引用编号` +
                (res.rebuilt_block ? `，托管参考文献表已按「${styleLabel}」样式重建` : ''),
              `Renumbered ${Object.keys(res.mapping).length} citation(s) by appearance order` +
                (res.rebuilt_block ? `; managed bibliography rebuilt in "${styleLabel}" style` : ''),
            )
          : tr('引用已按出现顺序排列，无需修改。', 'Citations are already in appearance order; no changes needed.'),
      )
      return res
    },
    [onRenumberCitations],
  )

  const applyWordProposal = useCallback(
    async (anchor: AnchorLike, suggested: string, opts?: { forceCursor?: boolean }): Promise<ApplyOutcome> => {
      if (!docKey) return { ok: false, reason: 'no_view' }
      const isInsert = anchor.insert === true || anchor.original_text === ''
      setBridgeError('')
      try {
        const res = await runRefsTaskAuto<{ ok?: boolean; reason?: string; mode?: string }>(
          pid,
          () => docKeyRef.current,
          setDocKey,
          'apply-proposal',
          {
            original_text: anchor.original_text,
            suggested_text: suggested,
            insert: isInsert,
            force_cursor: opts?.forceCursor === true,
            paragraph_index: typeof anchor.paragraph_index === 'number' ? anchor.paragraph_index : null,
            paragraph_text: anchor.paragraph_text ?? '',
            inline_offset: typeof anchor.inline_offset === 'number' ? anchor.inline_offset : null,
            inline_before: anchor.inline_before ?? '',
            inline_after: anchor.inline_after ?? '',
            context_before: anchor.context_before ?? '',
            context_after: anchor.context_after ?? '',
          },
        )
        if (res && res.ok === false) {
          return { ok: false, reason: (res.reason as ApplyOutcome['reason']) || 'write_failed' }
        }
        return { ok: true, reason: isInsert ? (opts?.forceCursor ? 'cursor' : 'offset') : 'unique' }
      } catch (e) {
        const reason = (e as { reason?: string }).reason
        const msg = e instanceof Error ? e.message : String(e)
        if (reason === 'missing_anchor' || reason === 'relocate_needed' || reason === 'write_failed') {
          return { ok: false, reason: reason as ApplyOutcome['reason'] }
        }
        if (reason === 'not_found' || msg.includes('not_found')) return { ok: false, reason: 'not_found' }
        if (reason === 'ambiguous' || msg.includes('ambiguous')) return { ok: false, reason: 'ambiguous' }
        if (reason === 'multi_paragraph') {
          setBridgeError(
            tr(
              '该提案原文跨段落（可能含公式/表格结构），已拒绝整段纯文本覆盖——请按单段选中后分别润色，或在正文中手动调整',
              'Original text spans multiple paragraphs (may contain equations or tables); plain-text replacement blocked — select a single paragraph or edit directly in the document',
            ),
          )
          return { ok: false, reason: 'not_found' }
        }
        setBridgeError(msg)
        return { ok: false, reason: 'write_failed' }
      }
    },
    [pid, docKey],
  )

  const revertWordProposal = useCallback(
    async (anchor: AnchorLike, appliedText: string): Promise<ApplyOutcome> => {
      if (!docKey) return { ok: false, reason: 'no_view' }
      const isInsertUndo = anchor.insert === true || anchor.original_text === ''
      setBridgeError('')
      try {
        const res = await runRefsTaskAuto<{ ok?: boolean; reason?: string; mode?: string }>(
          pid,
          () => docKeyRef.current,
          setDocKey,
          'apply-proposal',
          {
            undo: true,
            undo_insert: isInsertUndo,
            applied_text: appliedText,
            original_text: appliedText,
            suggested_text: anchor.original_text ?? '',
            insert: false,
            force_cursor: false,
            paragraph_index: typeof anchor.paragraph_index === 'number' ? anchor.paragraph_index : null,
            paragraph_text: anchor.paragraph_text ?? '',
            inline_offset: typeof anchor.inline_offset === 'number' ? anchor.inline_offset : null,
            inline_before: anchor.inline_before ?? '',
            inline_after: anchor.inline_after ?? '',
            context_before: anchor.context_before ?? '',
            context_after: anchor.context_after ?? '',
          },
        )
        if (res && res.ok === false) {
          return { ok: false, reason: (res.reason as ApplyOutcome['reason']) || 'not_found' }
        }
        return { ok: true, reason: 'unique' }
      } catch (e) {
        const reason = (e as { reason?: string }).reason
        const msg = e instanceof Error ? e.message : String(e)
        if (reason === 'not_found' || msg.includes('not_found')) return { ok: false, reason: 'not_found' }
        if (reason === 'ambiguous' || msg.includes('ambiguous')) return { ok: false, reason: 'ambiguous' }
        setBridgeError(msg)
        return { ok: false, reason: 'no_view' }
      }
    },
    [pid, docKey],
  )

  const captureWordCursorAnchor = useCallback(async (): Promise<WordCursorAnchor | null> => {
    if (!docKeyRef.current) return null
    try {
      const res = await runRefsTaskAuto<{
        ok?: boolean
        paragraph_index?: number | null
        paragraph_text?: string
        inline_offset?: number | null
        inline_before?: string
        inline_after?: string
        context_before?: string
        context_after?: string
        offset?: number | null
      }>(
        pid,
        () => docKeyRef.current,
        setDocKey,
        'capture-cursor',
        {},
        5000,
      )
      if (!res || res.ok !== true) return null
      return {
        paragraph_index: typeof res.paragraph_index === 'number' ? res.paragraph_index : null,
        paragraph_text: typeof res.paragraph_text === 'string' ? res.paragraph_text : '',
        inline_offset: typeof res.inline_offset === 'number' ? res.inline_offset : null,
        inline_before: typeof res.inline_before === 'string' ? res.inline_before : '',
        inline_after: typeof res.inline_after === 'string' ? res.inline_after : '',
        context_before: typeof res.context_before === 'string' ? res.context_before : '',
        context_after: typeof res.context_after === 'string' ? res.context_after : '',
        offset: typeof res.offset === 'number' ? res.offset : null,
      }
    } catch {
      return null
    }
  }, [pid])

  const getWordSelection = useCallback(() => {
    const text = selection.trim()
    if (!text) return null
    return { text, doc: text, from: 0, to: text.length }
  }, [selection])

  const retryBridge = useCallback(() => {
    setChecking(true)
    void (async () => {
      if (docKey) setReady(await bridgeAlive(docKey))
      setChecking(false)
    })()
  }, [docKey])

  return {
    selection,
    mode,
    bridgeError,
    bibMessage,
    ready: effectiveReady,
    bibBusy,
    superscript,
    setSuperscript,
    citationStyle,
    setCitationStyle,
    bibWarnings,
    stripBusy,
    checking,
    retryBridge,
    insertCitations,
    refreshBibliography,
    stripBibMarkers,
    renumberCitations,
    applyWordProposal,
    revertWordProposal,
    captureWordCursorAnchor,
    getWordSelection,
  }
}
