import type { MutableRefObject } from 'react'
import { StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, hoverTooltip, type DecorationSet } from '@codemirror/view'
import katex from 'katex'
import type { GlossaryEntry } from '@/lib/api/glossary'
import type { LatexDiagnostic, LatexDiagnosticSeverity, LatexFileInfo } from '@/lib/api/latex'
import { tr } from '@/lib/i18n'
import type { CiteCandidate } from './citeCompletions'
import type { ProjectContentIndex } from './editorSearch'
import { normalizeEnvMath } from './latexMathAndActions'

export const setDiagnosticsEffect = StateEffect.define<LatexDiagnostic[]>()

const SEVERITY_RANK: Record<LatexDiagnosticSeverity, number> = {
  error: 3,
  warning: 2,
  badbox: 1,
}

export function diagSeverity(d: LatexDiagnostic): LatexDiagnosticSeverity {
  return d.severity === 'warning' || d.severity === 'badbox' ? d.severity : 'error'
}

interface DiagnosticsState {
  items: LatexDiagnostic[]
  decos: DecorationSet
}

function buildDiagDecorations(items: LatexDiagnostic[], doc: EditorView['state']['doc']): DecorationSet {
  const byLine = new Map<number, LatexDiagnosticSeverity>()
  for (const d of items) {
    if (d.line == null) continue
    const ln = Math.min(Math.max(1, d.line), doc.lines)
    const sev = diagSeverity(d)
    const prev = byLine.get(ln)
    if (!prev || SEVERITY_RANK[sev] > SEVERITY_RANK[prev]) {
      byLine.set(ln, sev)
    }
  }
  const sorted = [...byLine.entries()].sort((a, b) => a[0] - b[0])
  const ranges: Range<Decoration>[] = []
  for (const [ln, sev] of sorted) {
    const lineObj = doc.line(ln)
    if (lineObj.to > lineObj.from) {
      ranges.push(Decoration.mark({ class: `cm-latex-diag-line cm-latex-diag-line-${sev}` }).range(lineObj.from, lineObj.to))
    } else {
      ranges.push(
        Decoration.line({ attributes: { class: `cm-latex-diag-line-empty cm-latex-diag-line-empty-${sev}` } }).range(lineObj.from),
      )
    }
  }
  return Decoration.set(ranges, true)
}

export const diagnosticsField = StateField.define<DiagnosticsState>({
  create() {
    return { items: [], decos: Decoration.none }
  },
  update(val, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setDiagnosticsEffect)) {
        return { items: eff.value, decos: buildDiagDecorations(eff.value, tr.state.doc) }
      }
    }
    if (tr.docChanged && val.items.length > 0) {
      return { items: val.items, decos: val.decos.map(tr.changes) }
    }
    return val
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
})

export function diagnosticsHoverExtension(
  canEdit: boolean,
  onProposeFixRef: MutableRefObject<((diag: LatexDiagnostic) => void) | undefined>,
) {
  return hoverTooltip((view, pos) => {
    const diagState = view.state.field(diagnosticsField, false)
    if (!diagState || !diagState.items.length) return null
    const lineObj = view.state.doc.lineAt(pos)
    const hits = diagState.items
      .filter((d) => d.line === lineObj.number)
      .sort((a, b) => SEVERITY_RANK[diagSeverity(b)] - SEVERITY_RANK[diagSeverity(a)])
    if (!hits.length) return null
    const topSev = diagSeverity(hits[0])
    const sevLabel =
      topSev === 'error'
        ? tr('编译错误', 'Build Error')
        : topSev === 'warning'
          ? tr('编译警告', 'Build Warning')
          : tr('版心溢出', 'Badbox')
    return {
      pos: lineObj.from,
      end: Math.max(lineObj.to, lineObj.from),
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = `cm-latex-tooltip cm-latex-tooltip-diag cm-latex-tooltip-diag-${topSev}`
        const title = document.createElement('div')
        title.className = 'cm-latex-tooltip-title'
        title.textContent = tr(`${sevLabel} · 第 ${lineObj.number} 行`, `${sevLabel} · Line ${lineObj.number}`)
        dom.appendChild(title)
        for (const h of hits.slice(0, 3)) {
          const p = document.createElement('p')
          p.className = 'cm-latex-tooltip-meta'
          p.textContent = h.message
          dom.appendChild(p)
        }
        if (canEdit && onProposeFixRef.current) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'cm-latex-tooltip-btn'
          btn.textContent = tr('AI 修复提案', 'AI Fix Proposal')
          btn.onclick = () => onProposeFixRef.current?.(hits[0])
          dom.appendChild(btn)
        }
        return { dom }
      },
    }
  })
}

function findCommaTokenAt(body: string, relCol: number): string | null {
  let cursor = 0
  for (const part of body.split(',')) {
    const start = cursor
    const end = cursor + part.length
    if (relCol >= start && relCol <= end) {
      const k = part.trim()
      return k || null
    }
    cursor = end + 1
  }
  return null
}

function lineNumberAt(src: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < src.length; i++) {
    if (src[i] === '\n') line++
  }
  return line
}

function extractBalancedBraced(src: string, openBraceIdx: number): string | null {
  if (src[openBraceIdx] !== '{') return null
  let depth = 0
  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(openBraceIdx + 1, i)
    }
  }
  return null
}

function findCaptionText(src: string): string | null {
  const m = /\\caption(?:\s*\[[^\]]*\])?\s*\{/.exec(src)
  if (!m) return null
  const inner = extractBalancedBraced(src, m.index + m[0].length - 1)
  return inner ? inner.replace(/\s+/g, ' ').trim() : null
}

export function extractRefContext(content: string, hitLine: number): { kind: 'caption' | 'math' | 'snippet'; text: string } {
  const lines = content.split('\n')
  if (hitLine < 1 || hitLine > lines.length) return { kind: 'snippet', text: '' }

  // 1) 仅当 \label 真正位于公式环境内部时，才按公式渲染预览
  const mathEnvRe = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?)\}([\s\S]*?)\\end\{\1\}/g
  let mm: RegExpExecArray | null
  while ((mm = mathEnvRe.exec(content)) !== null) {
    const startLine = lineNumberAt(content, mm.index)
    const endLine = lineNumberAt(content, mm.index + mm[0].length)
    if (hitLine >= startLine && hitLine <= endLine) {
      const tex = normalizeEnvMath(mm[1], mm[2])
      if (tex) return { kind: 'math', text: tex }
    }
  }

  // 2) 当 \label 位于 figure / table 浮动体内时，仅从该浮动体提取 \caption
  const floatRe = /\\begin\{((?:figure|table)\*?)\}([\s\S]*?)\\end\{\1\}/g
  let fm: RegExpExecArray | null
  while ((fm = floatRe.exec(content)) !== null) {
    const startLine = lineNumberAt(content, fm.index)
    const endLine = lineNumberAt(content, fm.index + fm[0].length)
    if (hitLine >= startLine && hitLine <= endLine) {
      const cap = findCaptionText(fm[2])
      if (cap) return { kind: 'caption', text: cap }
    }
  }

  // 3) 兜底：同/前一行若为章节标题或裸 caption 则提取之，否则返回目标行源码
  const nearLines = lines.slice(Math.max(0, hitLine - 2), Math.min(lines.length, hitLine + 1)).join('\n')
  const capNear = findCaptionText(nearLines)
  if (capNear) return { kind: 'caption', text: capNear }

  return { kind: 'snippet', text: (lines[hitLine - 1] ?? '').trim() }
}

function resolveGraphicsFile(target: string, activePath: string | null, files: LatexFileInfo[]): string | null {
  const clean = target.trim().replace(/^\.\//, '')
  if (!clean) return null
  const all = new Set(files.map((f) => f.path))
  const dir = activePath && activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/') + 1) : ''
  const bases = [clean, `figures/${clean}`, dir ? `${dir}${clean}` : ''].filter(Boolean)
  const exts = ['', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.pdf']
  for (const base of bases) {
    for (const ext of exts) {
      const cand = `${base}${ext}`
      if (all.has(cand)) return cand
    }
  }
  return null
}

export function latexHoverTooltipExtension({
  pid,
  activeRef,
  citeDataRef,
  contentIndex,
  filesRef,
  glossaryRef,
}: {
  pid: string
  activeRef: MutableRefObject<string | null>
  citeDataRef: MutableRefObject<{ cites: CiteCandidate[] }>
  contentIndex: ProjectContentIndex
  filesRef: MutableRefObject<LatexFileInfo[]>
  glossaryRef?: MutableRefObject<GlossaryEntry[]>
}) {
  return hoverTooltip((view, pos) => {
    const lineObj = view.state.doc.lineAt(pos)
    const text = lineObj.text
    const col = pos - lineObj.from

    // 1) \cite...{...}
    const citeRe = /\\([a-zA-Z]*[cC]ite[a-zA-Z]*)\*?(?:\[[^\]]*\])*\{([^}]*)\}/g
    let m: RegExpExecArray | null
    while ((m = citeRe.exec(text)) !== null) {
      const braceStart = m.index + m[0].indexOf('{') + 1
      const braceEnd = braceStart + m[2].length
      if (col >= braceStart && col <= braceEnd) {
        const key = findCommaTokenAt(m[2], col - braceStart)
        if (!key) return null
        const hit = citeDataRef.current.cites.find((c) => c.citation_key === key)
        return {
          pos: lineObj.from + m.index,
          end: lineObj.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'cm-latex-tooltip'
            const title = document.createElement('div')
            title.className = 'cm-latex-tooltip-title'
            title.textContent = hit ? hit.title || key : tr(`未找到文献：${key}`, `Citation not found: ${key}`)
            dom.appendChild(title)
            const meta = document.createElement('p')
            meta.className = 'cm-latex-tooltip-meta'
            if (hit) {
              const authors = (hit.authors || []).slice(0, 3).join(', ')
              meta.textContent = `${key}${authors ? ` · ${authors}` : ''}${hit.year ? ` (${hit.year})` : ''}`
            } else {
              meta.textContent = tr('请检查 .bib 键名拼写或导入对应文献', 'Check .bib key spelling or import this reference')
            }
            dom.appendChild(meta)
            return { dom }
          },
        }
      }
    }

    // 2) \ref / \eqref / \autoref / \cref / \Cref
    const refRe = /\\(?:[Cc]?ref|eqref|autoref|pageref)\{([^}]*)\}/g
    while ((m = refRe.exec(text)) !== null) {
      const braceStart = m.index + m[0].indexOf('{') + 1
      const braceEnd = braceStart + m[1].length
      if (col >= braceStart && col <= braceEnd) {
        const key = findCommaTokenAt(m[1], col - braceStart)
        if (!key) return null
        const hit = contentIndex.collectLabels().find((l) => l.name === key)
        const ctx = hit ? extractRefContext(contentIndex.getFileContent(hit.file) ?? '', hit.line) : null
        return {
          pos: lineObj.from + m.index,
          end: lineObj.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'cm-latex-tooltip'
            const title = document.createElement('div')
            title.className = 'cm-latex-tooltip-title'
            title.textContent = hit ? `${key} · ${hit.file}:${hit.line}` : tr(`未定义标签：${key}`, `Undefined label: ${key}`)
            dom.appendChild(title)
            if (ctx) {
              if (ctx.kind === 'math') {
                const mathBox = document.createElement('div')
                mathBox.className = 'cm-latex-tooltip-math'
                katex.render(ctx.text, mathBox, { throwOnError: false, displayMode: true })
                dom.appendChild(mathBox)
              } else {
                const p = document.createElement('p')
                p.className = 'cm-latex-tooltip-meta'
                p.textContent = ctx.kind === 'caption' ? tr(`图注/表注：${ctx.text}`, `Caption: ${ctx.text}`) : ctx.text
                dom.appendChild(p)
              }
            }
            return { dom }
          },
        }
      }
    }

    // 3) \includegraphics / \includesvg
    const gfxRe = /\\(?:includegraphics|includesvg)(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/g
    while ((m = gfxRe.exec(text)) !== null) {
      const braceStart = m.index + m[0].indexOf('{') + 1
      const braceEnd = braceStart + m[1].length
      if (col >= m.index && col <= braceEnd) {
        const target = m[1].trim()
        const resolved = resolveGraphicsFile(target, activeRef.current, filesRef.current)
        return {
          pos: lineObj.from + m.index,
          end: lineObj.from + m.index + m[0].length,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'cm-latex-tooltip'
            const title = document.createElement('div')
            title.className = 'cm-latex-tooltip-title'
            title.textContent = resolved ? tr(`图片：${resolved}`, `Image: ${resolved}`) : tr(`未找到图片：${target}`, `Image not found: ${target}`)
            dom.appendChild(title)
            if (resolved && /\.(png|jpe?g|webp|svg|gif)$/i.test(resolved)) {
              const img = document.createElement('img')
              img.className = 'cm-latex-tooltip-img'
              img.alt = resolved
              img.src = `/api/projects/${encodeURIComponent(pid)}/latex/raw/${resolved.split('/').map(encodeURIComponent).join('/')}`
              dom.appendChild(img)
            } else if (resolved) {
              const meta = document.createElement('p')
              meta.className = 'cm-latex-tooltip-meta'
              meta.textContent = tr('矢量图文件已存在于工程内（PDF 预览暂不渲染缩略图）', 'Vector graphic exists in project (thumbnail preview unavailable)')
              dom.appendChild(meta)
            }
            return { dom }
          },
        }
      }
    }

    // 4) 项目术语表 / 符号 / 弃用别名悬停提示（支持中文、多词短语与带花括号 LaTeX 命令）
    const gEntries = glossaryRef?.current ?? []
    if (gEntries.length > 0) {
      const textLow = text.toLowerCase()
      const isAsciiWord = (ch: string | undefined) => Boolean(ch && /[A-Za-z0-9_]/.test(ch))
      let best: {
        entry: GlossaryEntry
        tok: string
        isDeprecated: boolean
        start: number
        end: number
      } | null = null
      for (const e of gEntries) {
        const candidates: Array<{ needle: string; isDeprecated: boolean }> = []
        for (const a of e.aliases) {
          const s = a.trim()
          if (s) candidates.push({ needle: s, isDeprecated: true })
        }
        for (const raw of [e.term, e.symbol]) {
          const s = raw.trim()
          if (s) candidates.push({ needle: s, isDeprecated: false })
        }
        for (const cand of candidates) {
          const { needle, isDeprecated } = cand
          const caseSensitive = e.category === 'notation' || needle.startsWith('\\')
          const hay = caseSensitive ? text : textLow
          const sub = caseSensitive ? needle : needle.toLowerCase()
          const checkLeft = isAsciiWord(needle[0])
          const checkRight = isAsciiWord(needle[needle.length - 1])
          let idx = 0
          while ((idx = hay.indexOf(sub, idx)) !== -1) {
            const end = idx + needle.length
            const leftOk = !checkLeft || (idx === 0 || (!isAsciiWord(text[idx - 1]) && text[idx - 1] !== '\\'))
            const rightOk = !checkRight || !isAsciiWord(text[end])
            if (leftOk && rightOk && col >= idx && col <= end) {
              if (
                !best ||
                needle.length > best.tok.length ||
                (needle.length === best.tok.length && isDeprecated && !best.isDeprecated)
              ) {
                best = { entry: e, tok: text.slice(idx, end), isDeprecated, start: idx, end }
              }
            }
            idx += 1
          }
        }
      }
      if (best) {
        const { entry: hit, tok, isDeprecated, start, end } = best
        const spanStart = lineObj.from + start
        const spanEnd = lineObj.from + end
        return {
          pos: spanStart,
          end: spanEnd,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'cm-latex-tooltip'
            const title = document.createElement('div')
            title.className = 'cm-latex-tooltip-title'
            title.textContent = isDeprecated
              ? tr(`弃用别名「${tok}」→ 建议「${hit.term}」`, `Deprecated alias "${tok}" → use "${hit.term}"`)
              : `${hit.term}${hit.symbol && hit.symbol !== hit.term ? ` (${hit.symbol})` : ''}`
            dom.appendChild(title)
            if (hit.definition) {
              const p = document.createElement('p')
              p.className = 'cm-latex-tooltip-meta'
              p.textContent = hit.definition
              dom.appendChild(p)
            }
            return { dom }
          },
        }
      }
    }

    return null
  })
}

export interface DefinitionTarget {
  kind: 'label' | 'include' | 'cite'
  file: string
  line: number
  key: string
}

function resolveIncludeFile(target: string, activePath: string | null, files: LatexFileInfo[], contentIndex: ProjectContentIndex): string | null {
  const clean = target.trim().replace(/^\.\//, '')
  if (!clean) return null
  const all = new Set(files.map((f) => f.path))
  const dir = activePath && activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/') + 1) : ''
  const cands = [
    clean,
    clean.endsWith('.tex') ? clean : `${clean}.tex`,
    dir ? `${dir}${clean}` : '',
    dir ? (clean.endsWith('.tex') ? `${dir}${clean}` : `${dir}${clean}.tex`) : '',
  ].filter(Boolean)
  for (const c of cands) {
    if (all.has(c) || contentIndex.getFileContent(c) !== undefined) return c
  }
  return null
}

function findBibEntryLocation(key: string, files: LatexFileInfo[], contentIndex: ProjectContentIndex): { file: string; line: number } | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const entryRe = new RegExp(`^\\s*@[A-Za-z]+\\s*[{(]\\s*${esc}\\s*,`, 'i')
  const bibFiles = files.filter((f) => /\.bib$/i.test(f.path)).map((f) => f.path)
  for (const bf of bibFiles) {
    const content = contentIndex.getFileContent(bf)
    if (!content) continue
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (entryRe.test(lines[i])) return { file: bf, line: i + 1 }
    }
  }
  return null
}

/** 解析光标/点击所在列是否位于可跳转定义目标（\ref/\label、\input/\include、\cite -> .bib）。 */
export function resolveLatexDefinitionAtPos(
  lineText: string,
  col: number,
  ctx: {
    activePath: string | null
    contentIndex: ProjectContentIndex
    files: LatexFileInfo[]
  },
): DefinitionTarget | null {
  // 1) \ref / \eqref / \autoref / \cref / \Cref / \vref / \Vref / \pageref / \nameref -> \label
  const refRe = /\\(?:[CcVv]?ref|eqref|autoref|pageref|nameref)\*?\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = refRe.exec(lineText)) !== null) {
    const braceStart = m.index + m[0].indexOf('{') + 1
    const braceEnd = braceStart + m[1].length
    if (col >= braceStart && col <= braceEnd) {
      const key = findCommaTokenAt(m[1], col - braceStart)
      if (!key) return null
      const hit = ctx.contentIndex.collectLabels().find((l) => l.name === key)
      if (hit) return { kind: 'label', file: hit.file, line: hit.line, key }
      return null
    }
  }

  // 2) \input / \include / \subfile -> 目标 .tex 文件
  const incRe = /\\(?:input|include|subfile)\{([^}]+)\}/g
  while ((m = incRe.exec(lineText)) !== null) {
    const braceStart = m.index + m[0].indexOf('{') + 1
    const braceEnd = braceStart + m[1].length
    if (col >= m.index && col <= braceEnd) {
      const resolved = resolveIncludeFile(m[1], ctx.activePath, ctx.files, ctx.contentIndex)
      if (resolved) return { kind: 'include', file: resolved, line: 1, key: m[1].trim() }
      return null
    }
  }

  // 3) \cite* -> .bib 条目行
  const citeRe = /\\([a-zA-Z]*[cC]ite[a-zA-Z]*)\*?(?:\[[^\]]*\])*\{([^}]*)\}/g
  while ((m = citeRe.exec(lineText)) !== null) {
    const braceStart = m.index + m[0].indexOf('{') + 1
    const braceEnd = braceStart + m[2].length
    if (col >= braceStart && col <= braceEnd) {
      const key = findCommaTokenAt(m[2], col - braceStart)
      if (!key) return null
      const loc = findBibEntryLocation(key, ctx.files, ctx.contentIndex)
      if (loc) return { kind: 'cite', file: loc.file, line: loc.line, key }
      return null
    }
  }

  return null
}

/** Ctrl/Cmd+Click 跳转至 \label 定义行、\input 目标文件或 .bib 对应文献条目。 */
export function latexGoToDefinitionExtension({
  activeRef,
  contentIndex,
  filesRef,
  onJumpRef,
}: {
  activeRef: MutableRefObject<string | null>
  contentIndex: ProjectContentIndex
  filesRef: MutableRefObject<LatexFileInfo[]>
  onJumpRef: MutableRefObject<(file: string, line: number) => void>
}) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return false
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos == null) return false
      const lineObj = view.state.doc.lineAt(pos)
      const col = pos - lineObj.from
      const target = resolveLatexDefinitionAtPos(lineObj.text, col, {
        activePath: activeRef.current,
        contentIndex,
        files: filesRef.current,
      })
      if (!target) return false
      event.preventDefault()
      onJumpRef.current(target.file, target.line)
      return true
    },
  })
}
