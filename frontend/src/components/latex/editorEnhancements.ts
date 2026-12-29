import type { MutableRefObject } from 'react'
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { defaultHighlightStyle, foldService, HighlightStyle } from '@codemirror/language'
import { EditorSelection } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { GlossaryEntry } from '@/lib/api/glossary'
import { tr } from '@/lib/i18n'
import type { ProjectContentIndex } from './editorSearch'
import { stripCommentInLine } from './latexMathAndActions'

export {
  extractMathAtCursor,
  toggleLatexComment,
  wrapSelectionCommand,
  type MathPreview,
} from './latexMathAndActions'
export {
  diagnosticsField,
  diagnosticsHoverExtension,
  extractRefContext,
  latexGoToDefinitionExtension,
  latexHoverTooltipExtension,
  resolveLatexDefinitionAtPos,
  setDiagnosticsEffect,
} from './latexHoverAndDiagnostics'

const FOLD_HEADING_RANK: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
}

/** LaTeX 结构折叠：\begin{env}...\end{env} 与 \chapter/\section/\subsection 区块折叠。 */
export const latexFoldService = foldService.of((state, lineStart) => {
  const doc = state.doc
  const startLine = doc.lineAt(lineStart)
  const text = stripCommentInLine(startLine.text)

  const beginMatch = /^\s*\\begin\{([A-Za-z0-9_*]+)\}/.exec(text)
  if (beginMatch && beginMatch[1] !== 'document') {
    const env = beginMatch[1]
    const esc = env.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const bRe = new RegExp(`\\\\begin\\{${esc}\\}`, 'g')
    const eRe = new RegExp(`\\\\end\\{${esc}\\}`, 'g')
    let depth = 0
    for (let ln = startLine.number; ln <= doc.lines; ln++) {
      const clean = stripCommentInLine(doc.line(ln).text)
      depth += (clean.match(bRe) ?? []).length
      depth -= (clean.match(eRe) ?? []).length
      if (depth <= 0 && ln > startLine.number) {
        return { from: startLine.to, to: doc.line(ln).to }
      }
    }
    return null
  }

  const secMatch = /^\s*\\(part|chapter|section|subsection|subsubsection)\*?[\[{]/.exec(text)
  if (secMatch) {
    const rank = FOLD_HEADING_RANK[secMatch[1]] ?? 2
    let lastLine = doc.lines
    for (let ln = startLine.number + 1; ln <= doc.lines; ln++) {
      const clean = stripCommentInLine(doc.line(ln).text)
      if (/^\s*\\end\{document\}/.test(clean)) {
        lastLine = ln - 1
        break
      }
      const nextSec = /^\s*\\(part|chapter|section|subsection|subsubsection)\*?[\[{]/.exec(clean)
      if (nextSec && (FOLD_HEADING_RANK[nextSec[1]] ?? 2) <= rank) {
        lastLine = ln - 1
        break
      }
    }
    while (lastLine > startLine.number && !doc.line(lastLine).text.trim()) lastLine--
    if (lastLine > startLine.number) {
      return { from: startLine.to, to: doc.line(lastLine).to }
    }
  }
  return null
})

interface TexCmdSpec {
  label: string
  detail: string
  detailEn: string
  insert: string
  cursorOffset: number
}

const TEX_COMMANDS: TexCmdSpec[] = [
  { label: '\\section', detail: '一级节标题', detailEn: 'Section heading', insert: '\\section{}', cursorOffset: 9 },
  { label: '\\subsection', detail: '二级小节', detailEn: 'Subsection', insert: '\\subsection{}', cursorOffset: 12 },
  { label: '\\subsubsection', detail: '三级小节', detailEn: 'Subsubsection', insert: '\\subsubsection{}', cursorOffset: 15 },
  { label: '\\textbf', detail: '粗体', detailEn: 'Bold text', insert: '\\textbf{}', cursorOffset: 8 },
  { label: '\\textit', detail: '斜体', detailEn: 'Italic text', insert: '\\textit{}', cursorOffset: 8 },
  { label: '\\emph', detail: '强调', detailEn: 'Emphasized text', insert: '\\emph{}', cursorOffset: 6 },
  { label: '\\cite', detail: '文献引用', detailEn: 'Citation', insert: '\\cite{}', cursorOffset: 6 },
  { label: '\\citep', detail: '括号引用', detailEn: 'Parenthetical citation', insert: '\\citep{}', cursorOffset: 7 },
  { label: '\\citet', detail: '作者主语引用', detailEn: 'Textual citation', insert: '\\citet{}', cursorOffset: 7 },
  { label: '\\ref', detail: '交叉引用', detailEn: 'Cross-reference', insert: '\\ref{}', cursorOffset: 5 },
  { label: '\\eqref', detail: '公式编号引用', detailEn: 'Equation reference', insert: '\\eqref{}', cursorOffset: 7 },
  { label: '\\label', detail: '定义锚点标签', detailEn: 'Define label', insert: '\\label{}', cursorOffset: 7 },
  { label: '\\footnote', detail: '脚注', detailEn: 'Footnote', insert: '\\footnote{}', cursorOffset: 10 },
  { label: '\\includegraphics', detail: '插入图片', detailEn: 'Insert image', insert: '\\includegraphics[width=0.8\\linewidth]{}', cursorOffset: 38 },
  { label: '\\frac', detail: '分式', detailEn: 'Fraction', insert: '\\frac{}{}', cursorOffset: 6 },
  { label: '\\sum', detail: '求和', detailEn: 'Summation', insert: '\\sum_{i=1}^{n} ', cursorOffset: 15 },
  { label: '\\begin{equation}', detail: '编号公式环境', detailEn: 'Numbered equation', insert: '\\begin{equation}\n  \n\\end{equation}', cursorOffset: 19 },
  { label: '\\begin{align}', detail: '多行对齐公式', detailEn: 'Aligned equations', insert: '\\begin{align}\n  \n\\end{align}', cursorOffset: 16 },
  { label: '\\begin{figure}', detail: '浮动图环境', detailEn: 'Figure float', insert: '\\begin{figure}[htbp]\n  \\centering\n  \n  \\caption{}\n  \\label{fig:}\n\\end{figure}', cursorOffset: 36 },
  { label: '\\begin{table}', detail: '浮动表环境', detailEn: 'Table float', insert: '\\begin{table}[htbp]\n  \\centering\n  \\caption{}\n  \\label{tab:}\n  \n\\end{table}', cursorOffset: 63 },
  { label: '\\begin{itemize}', detail: '无序列表', detailEn: 'Bulleted list', insert: '\\begin{itemize}\n  \\item \n\\end{itemize}', cursorOffset: 24 },
  { label: '\\begin{enumerate}', detail: '有序列表', detailEn: 'Numbered list', insert: '\\begin{enumerate}\n  \\item \n\\end{enumerate}', cursorOffset: 26 },
]

/** 通用 LaTeX 命令与常用环境补全源（\begin{...} 自动闭合 \end{...}）。 */
export function makeLatexCommandSource() {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\\[A-Za-z{}]*$/)
    if (!m || m.text.startsWith('\\cite') && m.text.includes('{')) return null
    if (m.text.includes('{') && !m.text.startsWith('\\begin{')) return null
    const typed = m.text.toLowerCase()
    if (typed.length < 2 && !ctx.explicit) return null
    const opts = TEX_COMMANDS.filter((c) => c.label.toLowerCase().startsWith(typed)).map((c) => ({
      label: c.label,
      detail: tr(c.detail, c.detailEn),
      type: 'keyword',
      apply: (view: EditorView, _comp: unknown, from: number, to: number) => {
        view.dispatch({
          changes: { from, to, insert: c.insert },
          selection: EditorSelection.cursor(from + c.cursorOffset),
        })
      },
    }))
    if (!opts.length) return null
    return { from: m.from, options: opts, validFor: /^\\[A-Za-z{}]*$/ }
  }
}

/** 项目术语表与自定义符号补全源（匹配 term / symbol / 别名提示规范写法）。 */
export function makeGlossarySource(glossaryRef: MutableRefObject<GlossaryEntry[]>) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const entries = glossaryRef.current
    if (!entries.length) return null
    const m = ctx.matchBefore(/(?:\\[A-Za-z@]+(?:\{[A-Za-z0-9_]*\}?)?|[\u4e00-\u9fff]{1,}|[A-Za-z0-9_-]{2,})$/)
    if (!m) return null
    const typed = m.text.toLowerCase()
    const opts = entries
      .filter(
        (e) =>
          e.term.toLowerCase().includes(typed) ||
          e.symbol.toLowerCase().includes(typed) ||
          e.aliases.some((a) => a.toLowerCase().includes(typed)),
      )
      .slice(0, 20)
      .map((e) => {
        const insert = e.symbol || e.term
        return {
          label: insert,
          detail: e.symbol && e.symbol !== e.term ? tr(`${e.term}（术语表）`, `${e.term} (Glossary)`) : tr('术语表规范', 'Glossary term'),
          info: e.definition || undefined,
          type: 'variable',
          apply: insert,
        }
      })
    if (!opts.length) return null
    return { from: m.from, options: opts }
  }
}

const HL_CLASSES: Record<number, string> = {
  0: 'cm-tok-meta',
  6: 'cm-tok-keyword',
  7: 'cm-tok-atom',
  8: 'cm-tok-literal',
  9: 'cm-tok-string',
  10: 'cm-tok-escape',
  11: 'cm-tok-var',
  12: 'cm-tok-var',
  13: 'cm-tok-type',
  14: 'cm-tok-type',
  15: 'cm-tok-macro',
  16: 'cm-tok-var',
  17: 'cm-tok-comment',
  18: 'cm-tok-invalid',
}

/** 适配亮/暗源码主题的 CodeMirror 语法高亮（颜色由 CSS 变量控制）。 */
export const latexHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec, idx) =>
    HL_CLASSES[idx] ? { tag: spec.tag, class: HL_CLASSES[idx] } : spec,
  ),
)

const NON_PROSE_CMD_RE =
  /\\(?:label|ref|eqref|autoref|cref|Cref|vref|Vref|pageref|nameref|[a-zA-Z]*cite[a-zA-Z]*|nocite|includegraphics|includesvg|includepdf|pgfimage|usepackage|documentclass|bibliographystyle|bibliography|addbibresource|input|include|begin|end|url|hspace|vspace|graphicspath)\*?(?:\s*\[[^\]]*\])*(?:\s*\{[^{}]*\})+/g

/** 剥离 LaTeX 导言区、% 注释、comment 环境、非正文命令参数及控制序列名，输出用于净字数统计的纯正文。 */
export function stripTexForWordCount(raw: string): string {
  const noComments = raw
    .split('\n')
    .map((ln) => stripCommentInLine(ln))
    .join('\n')
    .replace(/\\begin\{comment\}[\s\S]*?\\end\{comment\}/g, ' ')
  const beginIdx = noComments.indexOf('\\begin{document}')
  let body = beginIdx >= 0 ? noComments.slice(beginIdx + '\\begin{document}'.length) : noComments
  const endIdx = body.indexOf('\\end{document}')
  if (endIdx >= 0) body = body.slice(0, endIdx)
  return body
    .replace(NON_PROSE_CMD_RE, ' ')
    .replace(/\\[A-Za-z@]+\*?/g, ' ')
    .replace(/[{}]/g, ' ')
}

/** 沿主文件 \input / \include 递归统计整篇论文的净字数与文件数（去重防环，自动剥离导言区/注释/命令）。 */
export function computeWholeDocStats(
  mainPath: string,
  contentIndex: ProjectContentIndex,
  activePath: string | null,
  activeContent: string,
): { cjk: number; words: number; fileCount: number } | null {
  if (!mainPath || !contentIndex.ready) return null
  const getText = (p: string): string | undefined => {
    if (activePath && p === activePath) return activeContent
    return contentIndex.getFileContent(p)
  }
  const resolveInclude = (fromPath: string, rawTarget: string): string | null => {
    const clean = rawTarget.trim().replace(/^\.\//, '')
    if (!clean) return null
    const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : ''
    for (const c of [clean, clean.endsWith('.tex') ? clean : `${clean}.tex`, `${dir}${clean}`, `${dir}${clean.endsWith('.tex') ? clean : `${clean}.tex`}`]) {
      if (getText(c) !== undefined) return c
    }
    return null
  }
  const visited = new Set<string>()
  const incRe = /\\(?:input|include)\{([^}]+)\}/g
  let cjk = 0
  let words = 0
  const walk = (p: string) => {
    if (visited.has(p)) return
    const text = getText(p)
    if (text === undefined) return
    visited.add(p)
    const cleanProse = stripTexForWordCount(text)
    cjk += (cleanProse.match(/[\u4e00-\u9fff]/g) ?? []).length
    words += (cleanProse.match(/[A-Za-z0-9]+/g) ?? []).length
    for (const line of text.split('\n')) {
      const noComment = stripCommentInLine(line)
      incRe.lastIndex = 0
      let im: RegExpExecArray | null
      while ((im = incRe.exec(noComment)) !== null) {
        const tgt = resolveInclude(p, im[1])
        if (tgt) walk(tgt)
      }
    }
  }
  walk(mainPath)
  if (visited.size === 0) return null
  return { cjk, words, fileCount: visited.size }
}

export interface WholeDocSectionStat {
  title: string
  file: string
  line: number
  cjk: number
  words: number
}

export interface WholeDocBreakdown {
  totalCjk: number
  totalWords: number
  fileCount: number
  hasAbstract: boolean
  abstractCjk: number
  abstractWords: number
  sections: WholeDocSectionStat[]
  counts: {
    equations: number
    figures: number
    tables: number
  }
}

function countProseUnits(raw: string): { cjk: number; words: number } {
  const clean = stripTexForWordCount(raw)
  return {
    cjk: (clean.match(/[\u4e00-\u9fff]/g) ?? []).length,
    words: (clean.match(/[A-Za-z0-9]+/g) ?? []).length,
  }
}

function extractBracedTitle(src: string, openIdx: number): string {
  let depth = 0
  let out = ''
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length) {
      if (depth >= 1) out += src.slice(i, i + 2)
      i += 1
      continue
    }
    if (ch === '{') {
      depth += 1
      if (depth > 1) out += ch
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return out.trim()
      out += ch
    } else if (depth >= 1) {
      out += ch
    }
  }
  return out.trim()
}

/** 沿主文件 \input/\include（或当前单文件）汇总净字数、Abstract、分节词数及公式/图/表计数。 */
export function computeWholeDocBreakdown(
  mainPath: string,
  contentIndex: ProjectContentIndex,
  activePath: string | null,
  activeContent: string,
): WholeDocBreakdown | null {
  const entryPath = mainPath || activePath || ''
  if (!entryPath) return null
  const getText = (p: string): string | undefined => {
    if (activePath && p === activePath) return activeContent
    return contentIndex.ready ? contentIndex.getFileContent(p) : undefined
  }
  const resolveInclude = (fromPath: string, rawTarget: string): string | null => {
    const clean = rawTarget.trim().replace(/^\.\//, '')
    if (!clean) return null
    const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : ''
    for (const c of [clean, clean.endsWith('.tex') ? clean : `${clean}.tex`, `${dir}${clean}`, `${dir}${clean.endsWith('.tex') ? clean : `${clean}.tex`}`]) {
      if (getText(c) !== undefined) return c
    }
    return null
  }

  const visited = new Set<string>()
  const incRe = /\\(?:input|include)\{([^}]+)\}/g
  const secHeadRe = /\\(chapter|section)\*?(?:\s*\[[^\]]*\])?\s*\{/

  let totalCjk = 0
  let totalWords = 0
  let hasAbstract = false
  let abstractCjk = 0
  let abstractWords = 0
  let equations = 0
  let figures = 0
  let tables = 0

  const sections: WholeDocSectionStat[] = []
  let currentSec: WholeDocSectionStat | null = null
  let inAbstract = false
  let abstractBuf: string[] = []
  let inCommentEnv = false
  let seenBeginDoc = false
  let inDocBody = true

  const flushAbstract = () => {
    if (!abstractBuf.length) return
    const stat = countProseUnits(abstractBuf.join('\n'))
    abstractCjk += stat.cjk
    abstractWords += stat.words
    abstractBuf = []
  }

  const walk = (p: string, isRoot: boolean) => {
    if (visited.has(p)) return
    const text = getText(p)
    if (text === undefined) return
    visited.add(p)

    const rawLines = text.split('\n')
    const hasBeginInFile = isRoot && text.includes('\\begin{document}')
    if (hasBeginInFile) {
      seenBeginDoc = false
      inDocBody = false
    }

    for (let i = 0; i < rawLines.length; i++) {
      const cleanLine = stripCommentInLine(rawLines[i])
      if (inCommentEnv) {
        if (/\\end\{comment\}/.test(cleanLine)) inCommentEnv = false
        continue
      }
      if (/\\begin\{comment\}/.test(cleanLine)) {
        if (!/\\end\{comment\}/.test(cleanLine)) inCommentEnv = true
        continue
      }
      if (hasBeginInFile && !seenBeginDoc) {
        const idx = cleanLine.indexOf('\\begin{document}')
        if (idx === -1) continue
        seenBeginDoc = true
        inDocBody = true
      }
      if (isRoot && cleanLine.includes('\\end{document}')) {
        inDocBody = false
        break
      }
      if (!inDocBody) continue

      // Abstract 检测
      if (/\\begin\{abstract\}/.test(cleanLine)) {
        hasAbstract = true
        inAbstract = true
        const after = cleanLine.replace(/^[\s\S]*?\\begin\{abstract\}/, '')
        if (/\\end\{abstract\}/.test(after)) {
          abstractBuf.push(after.replace(/\\end\{abstract\}[\s\S]*$/, ''))
          flushAbstract()
          inAbstract = false
        } else {
          abstractBuf.push(after)
        }
      } else if (inAbstract) {
        if (/\\end\{abstract\}/.test(cleanLine)) {
          abstractBuf.push(cleanLine.replace(/\\end\{abstract\}[\s\S]*$/, ''))
          flushAbstract()
          inAbstract = false
        } else {
          abstractBuf.push(cleanLine)
        }
      }

      // 图 / 表 / 公式统计
      figures += (cleanLine.match(/\\begin\{figure\*?\}/g) ?? []).length
      tables += (cleanLine.match(/\\begin\{table\*?\}/g) ?? []).length
      equations += (cleanLine.match(/\\begin\{(?:equation|align|gather|multline|eqnarray)\*?\}/g) ?? []).length
      equations += (cleanLine.match(/\\\[/g) ?? []).length

      // 一级章节切分
      const sm = secHeadRe.exec(cleanLine)
      if (sm) {
        const title = extractBracedTitle(cleanLine, sm.index + sm[0].length - 1) || sm[1]
        currentSec = { title, file: p, line: i + 1, cjk: 0, words: 0 }
        sections.push(currentSec)
      }

      // 净词数累加
      const lineStat = countProseUnits(cleanLine)
      totalCjk += lineStat.cjk
      totalWords += lineStat.words
      if (currentSec && !sm) {
        currentSec.cjk += lineStat.cjk
        currentSec.words += lineStat.words
      }

      // 递归 \input / \include
      incRe.lastIndex = 0
      let im: RegExpExecArray | null
      while ((im = incRe.exec(cleanLine)) !== null) {
        const tgt = resolveInclude(p, im[1])
        if (tgt) walk(tgt, false)
      }
    }
  }

  walk(entryPath, true)
  if (visited.size === 0 && activePath && activePath !== entryPath) {
    walk(activePath, true)
  }
  if (visited.size === 0) return null
  flushAbstract()
  return {
    totalCjk,
    totalWords,
    fileCount: visited.size,
    hasAbstract,
    abstractCjk,
    abstractWords,
    sections,
    counts: { equations, figures, tables },
  }
}

// 诊断高亮与悬停提示已拆分至 ./latexHoverAndDiagnostics（上方重导出）
