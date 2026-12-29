/**
 * 工程内容索引（编辑器三件套的地基）：全工程可编辑文本的内存快照，
 * 供跨文件搜索与 \ref/\label 补全共用。
 *
 * 设计约束：
 * - CM 是整体重建语义（换文件/冲突重载都 destroy 重建 EditorView）——索引必须活在
 *   workbench 层（useRef），不随视图重建丢缓存；
 * - 后端 read 无单文件大小上限 ⇒ 前端按 files 清单的 size 自限（单文件 1MB / 总量 8MB），
 *   超限标记 partial（搜索结果条上提示「大文件已跳过」），绝不静默装作全量；
 * - 失效是显式的（invalidate）：保存完成、文件树增删改、文献导入后由 workbench 调用；
 *   ensure() 并发去重——进行中的加载不会被重复触发。
 * deps 注入（照 saveBuild 模式）：list/read 可打桩，纯逻辑测试不碰网络。
 */

import { stripCommentInLine } from './latexMathAndActions'

export interface EditorSearchDeps {
  list: () => Promise<{ files: { path: string; size: number; editable: boolean }[] }>
  read: (path: string) => Promise<{ path: string; content: string }>
}

export interface SearchHit {
  path: string
  line: number // 1-based
  col: number // 1-based
  length?: number
  text: string // 该行内容（过长截断）
}

export interface SearchOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
  ignoreComments?: boolean
  liveOverrides?: Record<string, string>
}

const ASCII_WORD_RE = /[A-Za-z0-9_]/

function isAsciiWordBoundary(line: string, start: number, end: number, query: string): boolean {
  const first = query[0]
  const last = query[query.length - 1]
  if (first && ASCII_WORD_RE.test(first) && start > 0 && ASCII_WORD_RE.test(line[start - 1])) {
    return false
  }
  if (last && ASCII_WORD_RE.test(last) && end < line.length && ASCII_WORD_RE.test(line[end])) {
    return false
  }
  return true
}

function findLineMatches(
  rawLine: string,
  query: string,
  opts?: { caseSensitive?: boolean; wholeWord?: boolean; ignoreComments?: boolean },
): Array<{ start: number; end: number }> {
  if (!query) return []
  const searchArea = opts?.ignoreComments ? stripCommentInLine(rawLine) : rawLine
  const hay = opts?.caseSensitive ? searchArea : searchArea.toLowerCase()
  const needle = opts?.caseSensitive ? query : query.toLowerCase()
  const out: Array<{ start: number; end: number }> = []
  let idx = 0
  while (idx <= hay.length - needle.length) {
    const pos = hay.indexOf(needle, idx)
    if (pos === -1) break
    const end = pos + needle.length
    if (!opts?.wholeWord || isAsciiWordBoundary(searchArea, pos, end, query)) {
      out.push({ start: pos, end })
      idx = Math.max(end, pos + 1)
    } else {
      idx = pos + 1
    }
  }
  return out
}

/** 在纯文本中按查找选项执行单条或整文件安全替换，返回新文本与实际替换次数。 */
export function replaceMatchesInText(
  content: string,
  query: string,
  replacement: string,
  opts?: {
    caseSensitive?: boolean
    wholeWord?: boolean
    ignoreComments?: boolean
    onlyHit?: { line: number; col: number }
  },
): { next: string; count: number } {
  const q = query
  if (!q) return { next: content, count: 0 }
  const lines = content.split('\n')
  let count = 0
  const nextLines = lines.map((line, i) => {
    const lineNo = i + 1
    if (opts?.onlyHit && opts.onlyHit.line !== lineNo) return line
    const matches = findLineMatches(line, q, opts)
    if (!matches.length) return line
    const targetMatches = opts?.onlyHit
      ? matches.filter((m) => m.start + 1 === opts.onlyHit!.col)
      : matches
    if (!targetMatches.length) return line
    let out = ''
    let cursor = 0
    for (const m of targetMatches) {
      out += line.slice(cursor, m.start) + replacement
      cursor = m.end
      count += 1
    }
    out += line.slice(cursor)
    return out
  })
  return { next: count > 0 ? nextLines.join('\n') : content, count }
}

export interface LabelHit {
  name: string
  file: string
  line: number // 1-based
}

export interface OutlineHit {
  file: string
  line: number // 1-based
  level: number
  title: string
}

export const MAX_FILE_BYTES = 1 * 1024 * 1024
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024
export const MAX_HITS = 200
export const MAX_LINE_CHARS = 240
const READ_CONCURRENCY = 6

export class ProjectContentIndex {
  private contents = new Map<string, string>()
  private order: string[] = []
  private partial = false
  private loading: Promise<void> | null = null
  private deps: EditorSearchDeps

  constructor(deps: EditorSearchDeps) {
    this.deps = deps
  }

  get isPartial(): boolean {
    return this.partial
  }

  get fileCount(): number {
    return this.contents.size
  }

  /** 有缓存且未在进行中的加载 ⇒ true（搜索入口可即开即用）。 */
  get ready(): boolean {
    return this.contents.size > 0 && this.loading === null
  }

  invalidate(): void {
    this.contents.clear()
    this.order = []
    this.partial = false
    this.loading = null
  }

  /** 保存后按路径增量更新内存快照（0 HTTP 请求，避免重拉整库文件）。 */
  updateFile(path: string, content: string): boolean {
    if (this.contents.size === 0) return false
    if (!this.contents.has(path)) this.order.push(path)
    this.contents.set(path, content)
    return true
  }

  /** 确保有快照（并发去重）。失败向上抛——调用方决定是否提示重试。 */
  async ensure(): Promise<void> {
    if (this.contents.size > 0) return
    if (this.loading) return this.loading
    this.loading = this.load().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private async load(): Promise<void> {
    const { files } = await this.deps.list()
    const chosen = files.filter((f) => f.editable && f.size <= MAX_FILE_BYTES)
    this.partial = files.some((f) => f.editable && f.size > MAX_FILE_BYTES)
    let total = 0
    let cursor = 0
    const worker = async () => {
      while (cursor < chosen.length && total < MAX_TOTAL_BYTES) {
        const info = chosen[cursor++]
        // 并发下 total 可能尚未计入其他 worker 的已读量，用 >= 保守拦截（宁可 partial 不超预算）
        if (total + info.size >= MAX_TOTAL_BYTES) {
          this.partial = true
          continue
        }
        try {
          const r = await this.deps.read(info.path)
          this.contents.set(info.path, r.content)
          this.order.push(info.path)
          total += info.size
        } catch {
          // 单文件读取失败不炸整体（可能已被删除）——标记 partial 以示不完整
          this.partial = true
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, chosen.length) }, worker))
  }

  /** 全工程逐行搜索：支持单行多命中、大小写、整词、忽略注释与合并当前编辑器实时内容。 */
  searchAll(query: string, opts?: SearchOptions): SearchHit[] {
    const q = opts?.caseSensitive ? query.trim() : query.trim()
    const hits: SearchHit[] = []
    if (!q) return hits
    const overrides = opts?.liveOverrides
    const paths = [...this.order]
    if (overrides) {
      for (const p of Object.keys(overrides)) {
        if (!this.contents.has(p)) paths.push(p)
      }
    }
    for (const path of paths) {
      const content = overrides && path in overrides ? overrides[path] : (this.contents.get(path) ?? '')
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i]
        const matches = findLineMatches(raw, q, opts)
        for (const m of matches) {
          hits.push({
            path,
            line: i + 1,
            col: m.start + 1,
            length: m.end - m.start,
            text: raw.length > MAX_LINE_CHARS ? raw.slice(0, MAX_LINE_CHARS) + '…' : raw,
          })
          if (hits.length >= MAX_HITS) return hits
        }
      }
    }
    return hits
  }

  getFileContent(path: string): string | undefined {
    return this.contents.get(path)
  }

  /** 全工程 .tex/.ltx 的 \label{...} 收集（\ref 补全数据源，忽略注释行）。 */
  collectLabels(): LabelHit[] {
    const out: LabelHit[] = []
    const re = /\\label\{([^}]+)\}/g
    for (const path of this.order) {
      if (!/\.(?:tex|ltx)$/i.test(path)) continue
      const content = this.contents.get(path) ?? ''
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const clean = stripCommentInLine(lines[i])
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(clean)) !== null) {
          out.push({ name: m[1].trim(), file: path, line: i + 1 })
          if (out.length >= MAX_HITS * 10) return out
        }
      }
    }
    return out
  }

  /**
   * 跨文件整篇大纲：从主文件出发，按真实阅读顺序递归展开 \input / \include，
   * 收集全书 \part / \chapter / \section / \subsection / \subsubsection / \paragraph。
   * liveOverrides 用于合并编辑器当前未落盘的实时文本。
   */
  collectOutline(mainPath: string, liveOverrides?: Record<string, string>): OutlineHit[] {
    const levels: Record<string, number> = {
      part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4,
    }
    const secHeadRe = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{/
    const incRe = /\\(?:input|include)\{([^}]+)\}/g
    const extractBraced = (src: string, openBraceIdx: number): string => {
      let depth = 0
      let outText = ''
      for (let idx = openBraceIdx; idx < src.length; idx++) {
        const ch = src[idx]
        if (ch === '\\' && idx + 1 < src.length) {
          if (depth >= 1) outText += src.slice(idx, idx + 2)
          idx += 1
          continue
        }
        if (ch === '{') {
          depth += 1
          if (depth > 1) outText += ch
        } else if (ch === '}') {
          depth -= 1
          if (depth === 0) return outText.trim()
          outText += ch
        } else if (depth >= 1) {
          outText += ch
        }
      }
      return outText.trim()
    }
    const getText = (p: string): string | undefined => {
      if (liveOverrides && p in liveOverrides) return liveOverrides[p]
      return this.contents.get(p)
    }
    const resolveInclude = (fromPath: string, rawTarget: string): string | null => {
      const clean = rawTarget.trim().replace(/^\.\//, '')
      if (!clean) return null
      const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : ''
      const cands = [
        clean,
        clean.endsWith('.tex') ? clean : `${clean}.tex`,
        `${dir}${clean}`,
        `${dir}${clean.endsWith('.tex') ? clean : `${clean}.tex`}`,
      ]
      for (const c of cands) {
        if (getText(c) !== undefined) return c
      }
      return null
    }

    const out: OutlineHit[] = []
    const visited = new Set<string>()
    const walk = (path: string) => {
      if (visited.has(path) || out.length >= MAX_HITS * 4) return
      const content = getText(path)
      if (content === undefined) return
      visited.add(path)
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const noComment = stripCommentInLine(lines[i])
        if (!noComment.trim()) continue
        const sm = secHeadRe.exec(noComment)
        if (sm) {
          const openIdx = sm.index + sm[0].length - 1
          const title = extractBraced(noComment, openIdx)
          if (title) {
            out.push({ file: path, line: i + 1, level: levels[sm[1]] ?? 1, title })
          }
        }
        incRe.lastIndex = 0
        let im: RegExpExecArray | null
        while ((im = incRe.exec(noComment)) !== null) {
          const target = resolveInclude(path, im[1])
          if (target) walk(target)
        }
      }
    }
    walk(mainPath)
    return out
  }
}
