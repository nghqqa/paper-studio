import type { PaperProposal } from '@/lib/api/paperProposals'

/**
 * 前端敏感改动核对（与 backend/app/domain/paper_proposals.py analyze_changes 同口径）：
 * 统一按「原文 vs 最终待写入文本」检查数值、单位、引用键、公式与 ref/label 变化，
 * 覆盖普通采纳、编辑后采纳与批量采纳。
 */

const NUM_RE = /(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g
const UNIT_RE =
  /[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s?(?:km|m|cm|mm|μm|um|kg|g|mg|s|ms|μs|us|min|h|Hz|kHz|MHz|GHz|GB|MB|KB|bps|%|°C|K\b)/g
const MATH_RE =
  /\\begin\{(equation|align|gather|multline|eqnarray)\*?\}[\s\S]*?\\end\{\1\*?\}|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]+\$/g
const CITE_RE =
  /\\(?:[a-zA-Z]*[cC]ite[a-zA-Z]{0,6}|autocite|parencite|textcite|footcite)\*?(?:\[[^\]]*\]){0,2}\{([^{}]*)\}/g
const REF_RE = /\\(?:ref|eqref|label|autoref|cref|Cref|vref|Vref)\*?\{([^{}]*)\}/g

function multisetDiff(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return true
  const counts = new Map<string, number>()
  for (const x of a) counts.set(x, (counts.get(x) ?? 0) + 1)
  for (const y of b) {
    const n = counts.get(y) ?? 0
    if (n <= 0) return true
    counts.set(y, n - 1)
  }
  return false
}

function matchAllStrings(text: string, re: RegExp): string[] {
  const out: string[] = []
  const copy = new RegExp(re.source, re.flags)
  let m: RegExpExecArray | null
  while ((m = copy.exec(text)) !== null) {
    out.push(m[0])
    if (m[0].length === 0) copy.lastIndex += 1
  }
  return out
}

function mathSegments(text: string): string[] {
  return matchAllStrings(text, MATH_RE).map((s) => s.replace(/\s+/g, ''))
}

function citeKeys(text: string): string[] {
  const keys: string[] = []
  const copy = new RegExp(CITE_RE.source, CITE_RE.flags)
  let m: RegExpExecArray | null
  while ((m = copy.exec(text)) !== null) {
    for (const part of m[1].split(',')) {
      const k = part.trim()
      if (k) keys.push(k)
    }
  }
  return keys
}

function refLabelKeys(text: string): string[] {
  const keys: string[] = []
  const copy = new RegExp(REF_RE.source, REF_RE.flags)
  let m: RegExpExecArray | null
  while ((m = copy.exec(text)) !== null) {
    for (const part of m[1].split(',')) {
      const k = part.trim()
      if (k) keys.push(k)
    }
  }
  return keys
}

export function analyzeProtectedChanges(original: string, candidate: string): string[] {
  const flags: string[] = []
  if (multisetDiff(matchAllStrings(original, NUM_RE), matchAllStrings(candidate, NUM_RE))) {
    flags.push('numbers')
  }
  if (multisetDiff(matchAllStrings(original, UNIT_RE), matchAllStrings(candidate, UNIT_RE))) {
    flags.push('units')
  }
  if (multisetDiff(citeKeys(original), citeKeys(candidate))) {
    flags.push('citations')
  }
  if (multisetDiff(mathSegments(original), mathSegments(candidate))) {
    flags.push('math')
  }
  if (multisetDiff(refLabelKeys(original), refLabelKeys(candidate))) {
    flags.push('refs')
  }
  return flags
}

/**
 * 计算对某个候选写入文本的有效敏感改动标记：
 * - 始终按 original_text vs candidateText 实时分析；
 * - 若 candidateText 与后端原建议一致，合并后端 protection_flags（兼容后端额外标记）。
 */
export function effectiveProtectionFlags(p: PaperProposal, candidateText: string): string[] {
  const computed = analyzeProtectedChanges(p.anchor.original_text, candidateText)
  if (candidateText === p.suggested_text && (p.protection_flags?.length ?? 0) > 0) {
    return Array.from(new Set([...(p.protection_flags ?? []), ...computed]))
  }
  const unknown = p.unknown_citations ?? []
  if (unknown.length > 0) {
    const present = new Set(citeKeys(candidateText))
    if (unknown.some((k) => present.has(k))) {
      return Array.from(new Set([...computed, 'unknown_citations']))
    }
  }
  return computed
}

export function activeUnknownCitations(p: PaperProposal, candidateText: string): string[] {
  const unknown = p.unknown_citations ?? []
  if (unknown.length === 0) return []
  if (candidateText === p.suggested_text) return unknown
  const present = new Set(citeKeys(candidateText))
  return unknown.filter((k) => present.has(k))
}
