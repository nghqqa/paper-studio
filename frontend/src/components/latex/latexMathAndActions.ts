import { EditorSelection, type ChangeSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export interface MathPreview {
  tex: string
  displayMode: boolean
}

const MATH_ENV_RE = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?)\}/g
const CMD_LABEL_TAG_RE = /\\(?:label|tag\*?)\{[^}]*\}/g

export function normalizeEnvMath(env: string, inner: string): string {
  const clean = inner.replace(CMD_LABEL_TAG_RE, '').trim()
  if (env === 'align' || env === 'align*') return `\\begin{aligned}${clean}\\end{aligned}`
  if (env === 'gather' || env === 'gather*' || env === 'multline' || env === 'multline*') {
    return `\\begin{gathered}${clean}\\end{gathered}`
  }
  return clean
}

function isEscaped(src: string, idx: number): boolean {
  let bs = 0
  for (let i = idx - 1; i >= 0 && src[i] === '\\'; i--) bs++
  return bs % 2 === 1
}

export function stripCommentInLine(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%' && !isEscaped(line, i)) return line.slice(0, i)
  }
  return line
}

/** 提取光标或选区所在的 TeX 数学公式用于 KaTeX 实时预览；无则返回 null。 */
export function extractMathAtCursor(doc: string, from: number, to: number): MathPreview | null {
  if (!doc) return null

  if (from !== to) {
    const sel = doc.slice(from, to).trim()
    const envM = sel.match(/^\\begin\{(equation\*?|align\*?|gather\*?|multline\*?)\}([\s\S]+)\\end\{\1\}$/)
    if (envM) {
      const tex = normalizeEnvMath(envM[1], envM[2])
      return tex ? { tex, displayMode: true } : null
    }
    if (sel.startsWith('$$') && sel.endsWith('$$') && sel.length > 4) {
      const tex = sel.slice(2, -2).replace(CMD_LABEL_TAG_RE, '').trim()
      return tex ? { tex, displayMode: true } : null
    }
    if (sel.startsWith('\\[') && sel.endsWith('\\]') && sel.length > 4) {
      const tex = sel.slice(2, -2).replace(CMD_LABEL_TAG_RE, '').trim()
      return tex ? { tex, displayMode: true } : null
    }
    if (sel.startsWith('\\(') && sel.endsWith('\\)') && sel.length > 4) {
      const tex = sel.slice(2, -2).trim()
      return tex ? { tex, displayMode: false } : null
    }
    if (/^\$[^$\n]+\$$/.test(sel)) {
      const tex = sel.slice(1, -1).trim()
      return tex ? { tex, displayMode: false } : null
    }
    return null
  }

  const wStart = Math.max(0, from - 4000)
  const wEnd = Math.min(doc.length, from + 4000)
  const slice = doc.slice(wStart, wEnd)
  const pos = from - wStart

  // 1) \begin{equation/align/gather/multline}...\end{...}
  MATH_ENV_RE.lastIndex = 0
  let em: RegExpExecArray | null
  while ((em = MATH_ENV_RE.exec(slice)) !== null) {
    if (em.index > pos) break
    const env = em[1]
    const endToken = `\\end{${env}}`
    const endIdx = slice.indexOf(endToken, em.index + em[0].length)
    if (endIdx !== -1 && pos <= endIdx + endToken.length) {
      const tex = normalizeEnvMath(env, slice.slice(em.index + em[0].length, endIdx))
      return tex ? { tex, displayMode: true } : null
    }
  }

  // 2) $$...$$ 与 \[...\]
  let i = 0
  while (i < slice.length) {
    if (slice[i] === '%' && !isEscaped(slice, i)) {
      const nl = slice.indexOf('\n', i)
      i = nl === -1 ? slice.length : nl + 1
      continue
    }
    if (slice[i] === '$' && slice[i + 1] === '$' && !isEscaped(slice, i)) {
      let end = i + 2
      while (end < slice.length - 1) {
        if (slice[end] === '$' && slice[end + 1] === '$' && !isEscaped(slice, end)) break
        end++
      }
      if (end < slice.length - 1 && slice[end] === '$' && slice[end + 1] === '$') {
        if (pos >= i && pos <= end + 2) {
          const tex = slice.slice(i + 2, end).replace(CMD_LABEL_TAG_RE, '').trim()
          return tex ? { tex, displayMode: true } : null
        }
        i = end + 2
        continue
      }
    }
    if (slice[i] === '\\' && slice[i + 1] === '[' && !isEscaped(slice, i)) {
      let end = i + 2
      while (end < slice.length - 1) {
        if (slice[end] === '\\' && slice[end + 1] === ']' && !isEscaped(slice, end)) break
        end++
      }
      if (end < slice.length - 1 && slice[end] === '\\' && slice[end + 1] === ']') {
        if (pos >= i && pos <= end + 2) {
          const tex = slice.slice(i + 2, end).replace(CMD_LABEL_TAG_RE, '').trim()
          return tex ? { tex, displayMode: true } : null
        }
        i = end + 2
        continue
      }
    }
    i++
  }

  // 3) 单行行内公式 \(...\) 或 $...$（忽略 \% 与 \$）
  const lineStart = doc.lastIndexOf('\n', Math.max(0, from - 1)) + 1
  const nextNl = doc.indexOf('\n', from)
  const rawLineEnd = nextNl === -1 ? doc.length : nextNl
  const activeLine = stripCommentInLine(doc.slice(lineStart, rawLineEnd))
  const col = from - lineStart
  if (col > activeLine.length) return null

  let j = 0
  while (j < activeLine.length) {
    if (activeLine[j] === '\\' && activeLine[j + 1] === '(' && !isEscaped(activeLine, j)) {
      let end = j + 2
      while (end < activeLine.length - 1) {
        if (activeLine[end] === '\\' && activeLine[end + 1] === ')' && !isEscaped(activeLine, end)) break
        end++
      }
      if (end < activeLine.length - 1 && activeLine[end] === '\\' && activeLine[end + 1] === ')') {
        if (col >= j && col <= end + 2) {
          const tex = activeLine.slice(j + 2, end).trim()
          return tex ? { tex, displayMode: false } : null
        }
        j = end + 2
        continue
      }
    }
    if (activeLine[j] === '$' && activeLine[j + 1] !== '$' && !isEscaped(activeLine, j)) {
      let end = j + 1
      while (end < activeLine.length) {
        if (activeLine[end] === '$' && activeLine[end + 1] !== '$' && !isEscaped(activeLine, end)) break
        end++
      }
      if (end < activeLine.length && activeLine[end] === '$') {
        if (col >= j && col <= end + 1) {
          const tex = activeLine.slice(j + 1, end).trim()
          return tex ? { tex, displayMode: false } : null
        }
        j = end + 1
        continue
      }
    }
    j++
  }

  return null
}

/** 包装当前选区（或插入前后缀并将光标停在中央），用于 Ctrl/Cmd+B 与 Ctrl/Cmd+I。 */
export function wrapSelectionCommand(prefix: string, suffix: string) {
  return (view: EditorView): boolean => {
    if (view.state.readOnly) return false
    const tr = view.state.changeByRange((range) => {
      const selected = view.state.sliceDoc(range.from, range.to)
      const insert = `${prefix}${selected}${suffix}`
      return {
        changes: { from: range.from, to: range.to, insert },
        range: selected
          ? EditorSelection.range(range.from + prefix.length, range.to + prefix.length)
          : EditorSelection.cursor(range.from + prefix.length),
      }
    })
    view.dispatch(tr)
    return true
  }
}

/** 切换所选行（或当前行）的 LaTeX `% ` 行注释（Mod-/）。 */
export function toggleLatexComment(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const doc = view.state.doc
  const lineNums = new Set<number>()
  for (const range of view.state.selection.ranges) {
    const startLine = doc.lineAt(range.from).number
    const endPos = range.to > range.from && doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to
    const endLine = doc.lineAt(endPos).number
    for (let ln = startLine; ln <= endLine; ln++) lineNums.add(ln)
  }
  const ordered = [...lineNums].sort((a, b) => a - b)
  const nonBlank = ordered.map((ln) => doc.line(ln)).filter((l) => l.text.trim().length > 0)
  if (nonBlank.length === 0) return false
  const allCommented = nonBlank.every((l) => /^\s*%/.test(l.text))
  const changes: ChangeSpec[] = []
  if (allCommented) {
    for (const l of nonBlank) {
      const m = /^(\s*)%\s?/.exec(l.text)
      if (m) {
        const delFrom = l.from + m[1].length
        changes.push({ from: delFrom, to: l.from + m[0].length, insert: '' })
      }
    }
  } else {
    for (const l of ordered.map((ln) => doc.line(ln))) {
      const indent = /^\s*/.exec(l.text)?.[0] ?? ''
      if (l.text.trim().length === 0 && nonBlank.length > 1) continue
      changes.push({ from: l.from + indent.length, to: l.from + indent.length, insert: '% ' })
    }
  }
  if (!changes.length) return false
  view.dispatch({ changes })
  return true
}
