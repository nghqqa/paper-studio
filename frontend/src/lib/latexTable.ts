import { tr } from './i18n'

export type ColumnHighlightMode = 'none' | 'max' | 'min'

export interface ParsedDelimitedTable {
  headers: string[]
  rows: string[][]
}

export const SAMPLE_ABLATION_TSV = [
  'Method\tAcc (%)\tF1 (%)\tLatency (ms)',
  'Baseline\t84.2 ± 0.4\t82.9 ± 0.5\t42.5',
  'Method-A\t88.7 ± 0.3\t87.4 ± 0.2\t31.2',
  'Ours (Full)\t91.4 ± 0.2\t90.8 ± 0.3\t24.8',
].join('\n')

function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

/**
 * 解析 Excel/Sheets 粘贴的 TSV（制表符分隔）或标准 CSV 文本为表头与数据行。
 */
export function parseDelimitedTable(raw: string): ParsedDelimitedTable {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  if (lines.length === 0) return { headers: [], rows: [] }

  const useTab = lines[0]!.includes('\t')
  const parsed = lines.map((line) => (useTab ? line.split('\t').map((c) => c.trim()) : splitCsvLine(line)))
  const width = Math.max(...parsed.map((r) => r.length), 0)
  const pad = (r: string[]) => [...r, ...Array<string>(Math.max(0, width - r.length)).fill('')]

  const headers = pad(parsed[0]!)
  const rows = parsed.slice(1).map(pad)
  return { headers, rows }
}

/**
 * 从实验表格单元格提取主数值，支持 "91.4 ± 0.2"、"85.2%"、"1,234.5"、"91.4 (+1.2)" 等写法。
 */
export function extractNumericValue(cell: string): number | null {
  const s = cell.trim()
  if (!s) return null
  const m = /^([+-]?\d[\d,]*(?:\.\d+)?)(?:\s*(?:±|\+\/-|\(|\s|%|$))/.exec(s)
  if (!m) return null
  const num = Number(m[1]!.replace(/,/g, ''))
  return Number.isFinite(num) ? num : null
}

/**
 * 转义 LaTeX 表格单元格特殊字符；若单元格本身完整由 `$...$` 包裹则保留行内公式。
 */
export function escapeLatexCell(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('$') && trimmed.endsWith('$')) {
    return trimmed
  }
  return trimmed.replace(/[\\{}%&#_$~^]/g, (ch) => {
    switch (ch) {
      case '\\':
        return '\\textbackslash{}'
      case '~':
        return '\\textasciitilde{}'
      case '^':
        return '\\textasciicircum{}'
      default:
        return `\\${ch}`
    }
  })
}

export interface ColumnRanks {
  best: Set<number>
  second: Set<number>
}

export function computeColumnRanks(rows: string[][], modes: ColumnHighlightMode[]): ColumnRanks[] {
  return modes.map((mode, colIdx) => {
    const best = new Set<number>()
    const second = new Set<number>()
    if (mode === 'none') return { best, second }

    const entries: { row: number; val: number }[] = []
    rows.forEach((r, rowIdx) => {
      const v = extractNumericValue(r[colIdx] ?? '')
      if (v !== null) entries.push({ row: rowIdx, val: v })
    })
    if (entries.length === 0) return { best, second }

    const sortedVals = Array.from(new Set(entries.map((e) => e.val))).sort((a, b) => (mode === 'max' ? b - a : a - b))
    const topVal = sortedVals[0]!
    const secondVal = sortedVals[1]
    for (const e of entries) {
      if (e.val === topVal) best.add(e.row)
      else if (secondVal !== undefined && e.val === secondVal) second.add(e.row)
    }
    return { best, second }
  })
}

export interface BooktabsOptions {
  headers: string[]
  rows: string[][]
  modes?: ColumnHighlightMode[]
  caption?: string
  label?: string
  boldBest?: boolean
  underlineSecond?: boolean
  twoColumn?: boolean
  resizeToWidth?: boolean
}

/**
 * 生成符合顶会/期刊排版规范的 LaTeX booktabs 三线表代码（需在导言区引入 \usepackage{booktabs}）。
 */
export function generateBooktabsLatex(opts: BooktabsOptions): string {
  const {
    headers,
    rows,
    modes = headers.map(() => 'none' as ColumnHighlightMode),
    caption = tr('实验结果对比（最优加粗，次优下划线）。', 'Experimental results comparison (best in bold, second best underlined).'),
    label = 'tab:results',
    boldBest = true,
    underlineSecond = true,
    twoColumn = false,
    resizeToWidth = false,
  } = opts

  if (headers.length === 0) return ''

  const env = twoColumn ? 'table*' : 'table'
  const ranks = computeColumnRanks(rows, modes)
  const colSpec = headers.map((_, idx) => (idx === 0 ? 'l' : 'c')).join('')

  const formatCell = (raw: string, rowIdx: number, colIdx: number): string => {
    const escaped = escapeLatexCell(raw)
    if (!escaped) return '--'
    const rank = ranks[colIdx]
    if (boldBest && rank?.best.has(rowIdx)) return `\\textbf{${escaped}}`
    if (underlineSecond && rank?.second.has(rowIdx)) return `\\underline{${escaped}}`
    return escaped
  }

  const headerLine = `  ${headers.map((h) => escapeLatexCell(h) || ' ').join(' & ')} \\\\`
  const bodyLines = rows.map(
    (r, rIdx) => `  ${headers.map((_, cIdx) => formatCell(r[cIdx] ?? '', rIdx, cIdx)).join(' & ')} \\\\`,
  )

  const tabular = [
    `\\begin{tabular}{${colSpec}}`,
    '  \\toprule',
    headerLine,
    '  \\midrule',
    ...bodyLines,
    '  \\bottomrule',
    '\\end{tabular}',
  ]

  const wrappedTabular = resizeToWidth
    ? [`\\resizebox{\\linewidth}{!}{%`, ...tabular.map((l) => `  ${l}`), '}']
    : tabular

  const lines = [
    `\\begin{${env}}[htbp]`,
    '  \\centering',
    ...(caption.trim() ? [`  \\caption{${escapeLatexCell(caption)}}`] : []),
    ...(label.trim() ? [`  \\label{${label.trim()}}`] : []),
    ...wrappedTabular.map((l) => `  ${l}`),
    `\\end{${env}}`,
  ]
  return lines.join('\n')
}

export interface ConvertedTableResult {
  source: 'html' | 'tsv'
  rows: number
  cols: number
  latex: string
  packages: string[]
}

interface GridCell {
  text: string
  colspan: number
  rowspan: number
  isHeader: boolean
  isOrigin: boolean
  originRow: number
  originCol: number
}

const LIKELY_LATEX_RE =
  /\\(?:begin|end|toprule|midrule|bottomrule|multicolumn|multirow|caption|label|section|subsection|cite|ref|includegraphics|usepackage|documentclass)\b/

function clampSpan(raw: string | null): number {
  const n = Number.parseInt(raw ?? '1', 10)
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : 1
}

function isNumericColumn(grid: (GridCell | undefined)[][], colIdx: number, headerRowCount: number): boolean {
  let seen = 0
  let numeric = 0
  for (let r = headerRowCount; r < grid.length; r += 1) {
    const cell = grid[r]?.[colIdx]
    if (!cell || !cell.isOrigin || cell.colspan > 1) continue
    const t = cell.text.trim()
    if (!t || t === '-' || t === '—' || t === '--' || t === 'N/A' || t === 'n/a') continue
    seen += 1
    if (extractNumericValue(t) !== null) numeric += 1
  }
  return seen > 0 && numeric / seen >= 0.7
}

function buildBooktabsFromGrid(
  grid: (GridCell | undefined)[][],
  headerRowCount: number,
  opts?: { caption?: string; label?: string },
): { latex: string; rows: number; cols: number; packages: string[] } | null {
  const numRows = grid.length
  const numCols = grid.reduce((m, r) => Math.max(m, r.length), 0)
  if (numRows < 2 || numCols < 2) return null

  const colAligns = Array.from({ length: numCols }, (_, c) => (isNumericColumn(grid, c, headerRowCount) ? 'r' : 'l'))
  const colSpec = colAligns.join('')
  let usesMultirow = false

  const rowLines: string[] = []
  for (let r = 0; r < numRows; r += 1) {
    const parts: string[] = []
    const cmidrules: string[] = []
    let c = 0
    while (c < numCols) {
      const cell = grid[r]?.[c]
      if (!cell) {
        parts.push('')
        c += 1
        continue
      }
      if (!cell.isOrigin) {
        // 被同行 colspan 覆盖的槽位已在起始单元格中跳过；仅保留被上方 rowspan 覆盖的空位
        if (cell.originRow < r) {
          parts.push('')
        }
        c += 1
        continue
      }
      const escaped = escapeLatexCell(cell.text)
      let content = escaped
      if (cell.rowspan > 1) {
        usesMultirow = true
        content = `\\multirow{${cell.rowspan}}{*}{${escaped}}`
      }
      if (cell.colspan > 1) {
        const span = Math.min(cell.colspan, numCols - c)
        const mcAlign = cell.isHeader ? 'c' : colAligns[c] ?? 'l'
        content = `\\multicolumn{${span}}{${mcAlign}}{${content}}`
        if (r < headerRowCount && r < headerRowCount - 1) {
          cmidrules.push(`\\cmidrule(lr){${c + 1}-${c + span}}`)
        }
        parts.push(content)
        c += span
      } else {
        parts.push(content)
        c += 1
      }
    }
    rowLines.push(`    ${parts.join(' & ')} \\\\`)
    if (cmidrules.length > 0) {
      rowLines.push(`    ${cmidrules.join(' ')}`)
    }
    if (r === headerRowCount - 1 && r < numRows - 1) {
      rowLines.push('    \\midrule')
    }
  }

  const caption = (opts?.caption ?? '').trim()
  const label = (opts?.label ?? 'tab:pasted').trim()
  const lines = [
    '\\begin{table}[htbp]',
    '  \\centering',
    ...(caption ? [`  \\caption{${escapeLatexCell(caption)}}`] : []),
    ...(label ? [`  \\label{${label}}`] : []),
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    ...rowLines,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ]
  const packages = usesMultirow ? ['booktabs', 'multirow'] : ['booktabs']
  return { latex: lines.join('\n'), rows: numRows, cols: numCols, packages }
}

function collectDirectRows(table: Element): { tr: Element; inThead: boolean }[] {
  const out: { tr: Element; inThead: boolean }[] = []
  for (const child of Array.from(table.children)) {
    const tag = child.tagName.toLowerCase()
    if (tag === 'tr') {
      out.push({ tr: child, inThead: false })
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const tr of Array.from(child.children)) {
        if (tr.tagName.toLowerCase() === 'tr') {
          out.push({ tr, inThead: tag === 'thead' })
        }
      }
    }
  }
  return out
}

/**
 * 将 HTML `<table>`（来自 Excel / Word / 网页剪贴板）纯本地转换为 LaTeX booktabs 三线表。
 * 支持 colspan → \multicolumn、rowspan → \multirow、数字列右对齐 / 文本列左对齐及特殊字符转义。
 */
export function parseHtmlTableToBooktabs(
  html: string,
  opts?: { caption?: string; label?: string },
): ConvertedTableResult | null {
  if (!html || !/<table[\s>]/i.test(html) || typeof DOMParser === 'undefined') return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const table = doc.querySelector('table')
  if (!table) return null
  const rowEntries = collectDirectRows(table)
  if (rowEntries.length < 2) return null

  const grid: (GridCell | undefined)[][] = []
  let headerRowCount = 0

  for (let r = 0; r < rowEntries.length; r += 1) {
    const { tr, inThead } = rowEntries[r]!
    if (!grid[r]) grid[r] = []
    const cells = Array.from(tr.children).filter((el) => {
      const t = el.tagName.toLowerCase()
      return t === 'td' || t === 'th'
    })
    const allTh = cells.length > 0 && cells.every((c) => c.tagName.toLowerCase() === 'th')
    const isHeaderRow = inThead || (r === headerRowCount && allTh)
    if (isHeaderRow) headerRowCount = r + 1

    let c = 0
    for (const el of cells) {
      while (grid[r]![c]) c += 1
      const colspan = clampSpan(el.getAttribute('colspan'))
      const rowspan = clampSpan(el.getAttribute('rowspan'))
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
      for (let dr = 0; dr < rowspan; dr += 1) {
        const rr = r + dr
        if (!grid[rr]) grid[rr] = []
        for (let dc = 0; dc < colspan; dc += 1) {
          const cc = c + dc
          grid[rr]![cc] = {
            text,
            colspan,
            rowspan,
            isHeader: isHeaderRow || el.tagName.toLowerCase() === 'th',
            isOrigin: dr === 0 && dc === 0,
            originRow: r,
            originCol: c,
          }
        }
      }
      c += colspan
    }
  }

  if (headerRowCount === 0) headerRowCount = 1
  const built = buildBooktabsFromGrid(grid, headerRowCount, opts)
  if (!built) return null
  return { source: 'html', ...built }
}

/**
 * 将剪贴板 TSV 文本（Excel / Sheets 纯文本多行制表符分隔）纯本地转换为 LaTeX booktabs 三线表。
 * 自动忽略已有 LaTeX 源码或不足 2 行 × 2 列的片段。
 */
export function parseTsvToBooktabs(
  plain: string,
  opts?: { caption?: string; label?: string },
): ConvertedTableResult | null {
  if (!plain || !plain.includes('\t')) return null
  if (LIKELY_LATEX_RE.test(plain)) return null
  const lines = plain
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  if (lines.length < 2) return null
  if (lines.some((l) => l.includes(' & ') && l.includes('\\\\'))) return null

  const tabLines = lines.filter((l) => l.includes('\t'))
  if (tabLines.length < 2) return null
  const parsed = lines.map((line) => line.split('\t').map((cell) => cell.trim()))
  const numCols = Math.max(...parsed.map((r) => r.length), 0)
  if (numCols < 2) return null

  const grid: GridCell[][] = parsed.map((row, r) =>
    Array.from({ length: numCols }, (_, c) => ({
      text: row[c] ?? '',
      colspan: 1,
      rowspan: 1,
      isHeader: r === 0,
      isOrigin: true,
      originRow: r,
      originCol: c,
    })),
  )
  const built = buildBooktabsFromGrid(grid, 1, opts)
  if (!built) return null
  return { source: 'tsv', ...built }
}

/**
 * 检测剪贴板中是否包含可直粘转 booktabs 的富表格（优先 HTML `<table>`，其次多行 TSV）。
 */
export function detectClipboardTable(html: string, plain: string): ConvertedTableResult | null {
  const fromHtml = parseHtmlTableToBooktabs(html)
  if (fromHtml) return fromHtml
  return parseTsvToBooktabs(plain)
}

/**
 * 在给定的 LaTeX 源码（通常为主文件 + 当前文件）中检测缺失的 `\usepackage{...}` 宏包。
 */
export function detectMissingLatexPackages(sources: string[], required: string[]): string[] {
  if (required.length === 0) return []
  const loaded = new Set<string>()
  const pkgRe = /\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g
  for (const src of sources) {
    if (!src) continue
    const lines = src.split('\n')
    for (const line of lines) {
      if (/^\s*%/.test(line)) continue
      const noComment = line.replace(/(^|[^\\])%.*/, '$1')
      pkgRe.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = pkgRe.exec(noComment)) !== null) {
        for (const item of m[1]!.split(',')) {
          const name = item.trim()
          if (name) loaded.add(name)
        }
      }
    }
  }
  return Array.from(new Set(required.map((p) => p.trim()).filter((p) => p && !loaded.has(p))))
}
