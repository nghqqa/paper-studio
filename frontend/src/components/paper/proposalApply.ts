import type { EditorView } from '@codemirror/view'

/**
 * 论文提案 → CodeMirror / 文本事务的落地核心（headless，可脱离 DOM 测试）。
 *
 * 安全规则：
 * - 强校验 project_id 与 file：文件不匹配一律返回 file_mismatch，绝不跨文件误改或把有效提案标为 stale；
 * - 替换型提案定位只认「原文精确匹配」；多处命中时用生成时上下文消歧——消歧后仍不唯一 ⇒ 拒绝（ambiguous）；
 * - 插入型提案（论文写作空光标生成）优先按生成时的 offset + 前后上下文定位，其次按唯一上下文定位；
 *   用户移动光标后仍插入原位置；缺少锚点的历史提案返回 missing_anchor；位置变化无法唯一确认返回 relocate_needed/ambiguous；
 * - 仅在用户显式选择「在当前光标处插入」时允许 forceCursor；
 * - 应用 = 一次普通 dispatch（进入 CM history，Ctrl+Z 可撤销）；选区在事务后收拢到插入文本末尾。
 */

export type LocateReason =
  | 'unique'
  | 'context'
  | 'offset'
  | 'cursor'
  | 'not_found'
  | 'ambiguous'
  | 'empty'
  | 'missing_anchor'
  | 'relocate_needed'

export interface LocateResult {
  ok: boolean
  start: number
  end: number
  reason: LocateReason
}

export interface AnchorLike {
  original_text: string
  context_before: string
  context_after: string
  file?: string
  base_sha?: string
  offset?: number | null
  insert?: boolean
  paragraph_index?: number | null
  paragraph_text?: string
  inline_offset?: number | null
  inline_before?: string
  inline_after?: string
  project_id?: string | null
}

export interface ApplyOptions {
  currentPid?: string
  currentSha?: string | null
  forceCursor?: boolean
  cursorPos?: number
}

export interface ApplyOutcome {
  ok: boolean
  reason: LocateReason | 'composing' | 'readonly' | 'no_view' | 'file_mismatch' | 'project_mismatch' | 'write_failed'
}

export function isInsertAnchor(anchor: AnchorLike): boolean {
  return anchor.insert === true || anchor.original_text === ''
}

export function hasRecordedInsertAnchor(anchor: AnchorLike, mode?: 'latex' | 'word'): boolean {
  if (mode === 'word') {
    // Word 写作插入必须有段内位置（inline_offset / inline_before / inline_after），仅含旧段落索引视为缺段内锚点
    return (
      (typeof anchor.inline_offset === 'number' && anchor.inline_offset >= 0) ||
      Boolean(anchor.inline_before) ||
      Boolean(anchor.inline_after)
    )
  }
  return (
    (typeof anchor.offset === 'number' && anchor.offset >= 0) ||
    Boolean(anchor.context_before) ||
    Boolean(anchor.context_after) ||
    (typeof anchor.inline_offset === 'number' && anchor.inline_offset >= 0) ||
    Boolean(anchor.inline_before) ||
    Boolean(anchor.inline_after)
  )
}

function findAllOccurrences(text: string, needle: string, max = 1000): number[] {
  const positions: number[] = []
  if (!needle) return positions
  let idx = text.indexOf(needle)
  while (idx !== -1 && positions.length < max) {
    positions.push(idx)
    idx = text.indexOf(needle, idx + 1)
  }
  return positions
}

export function locateInsertAnchor(text: string, anchor: AnchorLike): LocateResult {
  if (!hasRecordedInsertAnchor(anchor)) {
    return { ok: false, start: -1, end: -1, reason: 'missing_anchor' }
  }
  const before = anchor.context_before ?? ''
  const after = anchor.context_after ?? ''

  // 1. 优先核对记录的精确 offset + 前后上下文（用户移动光标或编辑他处后仍精准回到原位）
  if (typeof anchor.offset === 'number' && anchor.offset >= 0 && anchor.offset <= text.length) {
    const pos = anchor.offset
    const actualBefore = text.slice(Math.max(0, pos - before.length), pos)
    const actualAfter = text.slice(pos, pos + after.length)
    const beforeMatches = before ? actualBefore === before : pos === 0
    const afterMatches = after ? actualAfter === after : pos === text.length
    if (beforeMatches && afterMatches) {
      return { ok: true, start: pos, end: pos, reason: 'offset' }
    }
  }

  // 2. 前方行增删导致 offset 偏移时，用前后上下文唯一匹配重新锚定
  if (before && after) {
    const combined = before + after
    const exactHits = findAllOccurrences(text, combined)
    if (exactHits.length === 1) {
      const pos = exactHits[0] + before.length
      return { ok: true, start: pos, end: pos, reason: 'context' }
    }
    if (exactHits.length > 1) {
      return { ok: false, start: -1, end: -1, reason: 'ambiguous' }
    }
    // 允许远处上下文变化，但要求紧邻边界（最多各 80 字符、合计 ≥ 12 字符）唯一匹配
    const shortBefore = before.slice(-80)
    const shortAfter = after.slice(0, 80)
    if (shortBefore.length + shortAfter.length >= 12) {
      const shortHits = findAllOccurrences(text, shortBefore + shortAfter)
      if (shortHits.length === 1) {
        const pos = shortHits[0] + shortBefore.length
        return { ok: true, start: pos, end: pos, reason: 'context' }
      }
      if (shortHits.length > 1) {
        return { ok: false, start: -1, end: -1, reason: 'ambiguous' }
      }
    }
    return { ok: false, start: -1, end: -1, reason: 'relocate_needed' }
  }

  if (before) {
    const hits = findAllOccurrences(text, before)
    if (hits.length === 1) {
      const pos = hits[0] + before.length
      return { ok: true, start: pos, end: pos, reason: 'context' }
    }
    return { ok: false, start: -1, end: -1, reason: hits.length > 1 ? 'ambiguous' : 'relocate_needed' }
  }

  if (after) {
    const hits = findAllOccurrences(text, after)
    if (hits.length === 1) {
      return { ok: true, start: hits[0], end: hits[0], reason: 'context' }
    }
    return { ok: false, start: -1, end: -1, reason: hits.length > 1 ? 'ambiguous' : 'relocate_needed' }
  }

  // 仅有 offset（例如空文档 offset=0）但文档已变化（非空）
  return { ok: false, start: -1, end: -1, reason: 'relocate_needed' }
}

export function locateAnchor(text: string, anchor: AnchorLike): LocateResult {
  if (isInsertAnchor(anchor)) {
    return locateInsertAnchor(text, anchor)
  }
  const orig = anchor.original_text
  if (!orig) return { ok: false, start: -1, end: -1, reason: 'empty' }
  const positions = findAllOccurrences(text, orig)
  if (positions.length === 1) {
    return { ok: true, start: positions[0], end: positions[0] + orig.length, reason: 'unique' }
  }
  if (positions.length > 1) {
    const matched: number[] = []
    for (const s of positions) {
      const before = text.slice(Math.max(0, s - anchor.context_before.length), s)
      const after = text.slice(s + orig.length, s + orig.length + anchor.context_after.length)
      if (before.endsWith(anchor.context_before) && after.startsWith(anchor.context_after)) matched.push(s)
    }
    if (matched.length === 1) {
      return { ok: true, start: matched[0], end: matched[0] + orig.length, reason: 'context' }
    }
    // 远处文本变动时尝试紧邻上下文（48 字符）唯一消歧
    const shortBefore = anchor.context_before.slice(-48)
    const shortAfter = anchor.context_after.slice(0, 48)
    if (shortBefore || shortAfter) {
      const shortMatched: number[] = []
      for (const s of positions) {
        const before = text.slice(Math.max(0, s - shortBefore.length), s)
        const after = text.slice(s + orig.length, s + orig.length + shortAfter.length)
        if ((!shortBefore || before.endsWith(shortBefore)) && (!shortAfter || after.startsWith(shortAfter))) {
          shortMatched.push(s)
        }
      }
      if (shortMatched.length === 1) {
        return { ok: true, start: shortMatched[0], end: shortMatched[0] + orig.length, reason: 'context' }
      }
    }
    return { ok: false, start: -1, end: -1, reason: 'ambiguous' }
  }
  return { ok: false, start: -1, end: -1, reason: 'not_found' }
}

/** 纯文本应用（供跨文件安全批量采纳与无 DOM 单测复用）。 */
export function applyToText(
  doc: string,
  anchor: AnchorLike,
  suggestedText: string,
  activePath: string | null,
  file: string,
  opts?: ApplyOptions,
): { outcome: ApplyOutcome; nextDoc?: string; insertPos?: number } {
  if (opts?.currentPid && anchor.project_id && anchor.project_id !== opts.currentPid) {
    return { outcome: { ok: false, reason: 'project_mismatch' } }
  }
  const targetFile = anchor.file ?? file
  if (activePath !== targetFile) {
    return { outcome: { ok: false, reason: 'file_mismatch' } }
  }
  if (isInsertAnchor(anchor) && opts?.forceCursor) {
    const pos = Math.max(0, Math.min(doc.length, opts.cursorPos ?? doc.length))
    return {
      outcome: { ok: true, reason: 'cursor' },
      nextDoc: doc.slice(0, pos) + suggestedText + doc.slice(pos),
      insertPos: pos,
    }
  }
  const loc = locateAnchor(doc, anchor)
  if (!loc.ok) return { outcome: { ok: false, reason: loc.reason } }
  return {
    outcome: { ok: true, reason: loc.reason },
    nextDoc: doc.slice(0, loc.start) + suggestedText + doc.slice(loc.end),
    insertPos: loc.start,
  }
}

/** 纯文本撤销（保留上下文消歧；插入型提案会精确删除写入的正文）。 */
export function revertInText(
  doc: string,
  anchor: AnchorLike,
  appliedText: string,
  activePath: string | null,
  file: string,
  opts?: ApplyOptions,
): { outcome: ApplyOutcome; nextDoc?: string; insertPos?: number } {
  if (opts?.currentPid && anchor.project_id && anchor.project_id !== opts.currentPid) {
    return { outcome: { ok: false, reason: 'project_mismatch' } }
  }
  const targetFile = anchor.file ?? file
  if (activePath !== targetFile) {
    return { outcome: { ok: false, reason: 'file_mismatch' } }
  }
  if (!appliedText) {
    return { outcome: { ok: false, reason: 'empty' } }
  }
  const loc = locateAnchor(doc, {
    original_text: appliedText,
    context_before: anchor.context_before ?? '',
    context_after: anchor.context_after ?? '',
    offset: anchor.offset,
    insert: false,
  })
  if (!loc.ok) return { outcome: { ok: false, reason: loc.reason } }
  const restore = anchor.original_text ?? ''
  return {
    outcome: { ok: true, reason: loc.reason },
    nextDoc: doc.slice(0, loc.start) + restore + doc.slice(loc.end),
    insertPos: loc.start,
  }
}

/** 把建议文本写入编辑器（可撤销事务）。文件/项目不匹配或定位失败一律不写。 */
export function applyToView(
  view: EditorView | null,
  anchor: AnchorLike,
  suggestedText: string,
  activePath: string | null,
  file: string,
  opts?: ApplyOptions,
): ApplyOutcome {
  if (!view) return { ok: false, reason: 'no_view' }
  if (opts?.currentPid && anchor.project_id && anchor.project_id !== opts.currentPid) {
    return { ok: false, reason: 'project_mismatch' }
  }
  const targetFile = anchor.file ?? file
  if (activePath !== targetFile) return { ok: false, reason: 'file_mismatch' }
  if (view.composing) return { ok: false, reason: 'composing' }
  const doc = view.state.doc.toString()
  if (view.state.readOnly) return { ok: false, reason: 'readonly' }

  let start = -1
  let end = -1
  let reason: LocateReason = 'unique'

  if (isInsertAnchor(anchor) && opts?.forceCursor) {
    const sel = view.state.selection.main
    start = sel.from
    end = sel.to
    reason = 'cursor'
  } else {
    const loc = locateAnchor(doc, anchor)
    if (!loc.ok) return { ok: false, reason: loc.reason }
    start = loc.start
    end = loc.end
    reason = loc.reason
  }

  view.dispatch({
    changes: { from: start, to: end, insert: suggestedText },
    selection: { anchor: start + suggestedText.length },
    scrollIntoView: true,
    userEvent: 'input.proposal',
  })
  return { ok: true, reason }
}

/** 撤销采纳：把（应用后的）建议文本换回原文（保留上下文消歧）。定位不到时 ok:false（提示用编辑器 Ctrl+Z）。 */
export function revertInView(
  view: EditorView | null,
  anchor: AnchorLike,
  appliedText: string,
  activePath: string | null,
  file: string,
  opts?: ApplyOptions,
): ApplyOutcome {
  if (!view) return { ok: false, reason: 'no_view' }
  if (opts?.currentPid && anchor.project_id && anchor.project_id !== opts.currentPid) {
    return { ok: false, reason: 'project_mismatch' }
  }
  const targetFile = anchor.file ?? file
  if (activePath !== targetFile) return { ok: false, reason: 'file_mismatch' }
  if (view.composing) return { ok: false, reason: 'composing' }
  const doc = view.state.doc.toString()
  const loc = locateAnchor(doc, {
    original_text: appliedText,
    context_before: anchor.context_before ?? '',
    context_after: anchor.context_after ?? '',
    offset: anchor.offset,
    insert: false,
  })
  if (!loc.ok) return { ok: false, reason: loc.reason }
  const restore = anchor.original_text ?? ''
  view.dispatch({
    changes: { from: loc.start, to: loc.end, insert: restore },
    selection: { anchor: loc.start + restore.length },
    scrollIntoView: true,
    userEvent: 'undo.proposal',
  })
  return { ok: true, reason: loc.reason }
}

/** 生成请求的选区载荷：选区文本 + 前后各 ≤400 字上下文。 */
export function selectionPayload(
  doc: string,
  from: number,
  to: number,
): { original_text: string; context_before: string; context_after: string } {
  const original = doc.slice(from, to)
  return {
    original_text: original,
    context_before: doc.slice(Math.max(0, from - 400), from),
    context_after: doc.slice(to, to + 400),
  }
}

/** 当前章节范围（\section/\subsection 边界，供「按节生成」）：返回该行所在 section 的起止偏移。 */
export function sectionRange(doc: string, pos: number): { from: number; to: number } | null {
  const lines = doc.split('\n')
  let offset = 0
  let start = -1
  let startOffset = 0
  let endOffset = doc.length
  let level = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const m = /^\\(section|subsection|section\*)\{/.exec(line)
    if (m) {
      const lvl = m[1] === 'subsection' ? 2 : 1
      if (start === -1 && offset <= pos) {
        start = i
        startOffset = offset
        level = lvl
      } else if (start !== -1 && lvl <= level) {
        endOffset = offset
        break
      }
    }
    offset += line.length + 1
  }
  if (start === -1) return null
  return { from: startOffset, to: endOffset }
}
