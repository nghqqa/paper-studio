import type { MutableRefObject } from 'react'
import { StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, hoverTooltip, type DecorationSet } from '@codemirror/view'
import katex from 'katex'
import type { GlossaryEntry } from '@/lib/api/glossary'
import type { LatexDiagnostic, LatexFileInfo } from '@/lib/api/latex'
import { tr } from '@/lib/i18n'
import type { CiteCandidate } from './citeCompletions'
import type { ProjectContentIndex } from './editorSearch'
import { normalizeEnvMath } from './latexMathAndActions'

export const setDiagnosticsEffect = StateEffect.define<LatexDiagnostic[]>()

interface DiagnosticsState {
  items: LatexDiagnostic[]
  decos: DecorationSet
}

function buildDiagDecorations(items: LatexDiagnostic[], doc: EditorView['state']['doc']): DecorationSet {
  const byLine = new Set<number>()
  for (const d of items) {
    if (d.line == null) continue
    byLine.add(Math.min(Math.max(1, d.line), doc.lines))
  }
  const sorted = [...byLine].sort((a, b) => a - b)
  const ranges: Range<Decoration>[] = []
  for (const ln of sorted) {
    const lineObj = doc.line(ln)
    if (lineObj.to > lineObj.from) {
      ranges.push(Decoration.mark({ class: 'cm-latex-diag-line' }).range(lineObj.from, lineObj.to))
    } else {
      ranges.push(Decoration.line({ attributes: { class: 'cm-latex-diag-line-empty' } }).range(lineObj.from))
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
    const hits = diagState.items.filter((d) => d.line === lineObj.number)
    if (!hits.length) return null
    return {
      pos: lineObj.from,
      end: Math.max(lineObj.to, lineObj.from),
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-latex-tooltip cm-latex-tooltip-diag'
        const title = document.createElement('div')
        title.className = 'cm-latex-tooltip-title'
        title.textContent = tr(`编译诊断 · 第 ${lineObj.number} 行`, `Build Diagnostic · Line ${lineObj.number}`)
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
