import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Replace } from 'lucide-react'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { latexApi } from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  ProjectContentIndex,
  replaceMatchesInText,
  type SearchHit,
  type SearchOptions,
  MAX_HITS,
} from './editorSearch'

/**
 * 跨文件搜索与安全替换弹层：
 * - 检索由 ProjectContentIndex.searchAll 完成，合并当前活跃编辑器实时文本；
 * - 支持区分大小写、全词匹配、忽略注释开关与单行多命中；
 * - 替换对活跃文件走编辑器视图写入（协同安全），对非活跃文件走 read + base_sha 原子 save。
 */
const PER_FILE_LIMIT = 10

interface Props {
  index: ProjectContentIndex
  /** 递增以打开弹层（顶栏按钮 / Ctrl+Shift+F）。 */
  openSignal: number
  onPick: (path: string, line: number) => void
  pid?: string
  canEdit?: boolean
  activePath?: string | null
  getActiveContent?: () => string | null
  onReplaceInActive?: (nextContent: string) => boolean | void
  onFilesReplaced?: () => void
}

export function CrossFileSearch({
  index,
  openSignal,
  onPick,
  pid,
  canEdit = false,
  activePath = null,
  getActiveContent,
  onReplaceInActive,
  onFilesReplaced,
}: Props) {
  const { tr } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [partial, setPartial] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [ignoreComments, setIgnoreComments] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replaceValue, setReplaceValue] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [replaceMsg, setReplaceMsg] = useState<string | null>(null)
  const debounceRef = useRef<number | null>(null)

  const runSearch = useCallback(
    (q: string) => {
      const liveText = activePath && getActiveContent ? getActiveContent() : null
      const hasOpts = caseSensitive || wholeWord || ignoreComments || (liveText !== null && activePath != null)
      if (!hasOpts) {
        setHits(index.searchAll(q))
        return
      }
      const opts: SearchOptions = {
        caseSensitive,
        wholeWord,
        ignoreComments,
        ...(liveText !== null && activePath ? { liveOverrides: { [activePath]: liveText } } : {}),
      }
      setHits(index.searchAll(q, opts))
    },
    [index, caseSensitive, wholeWord, ignoreComments, activePath, getActiveContent],
  )

  useEffect(() => {
    if (openSignal <= 0) return
    setOpen(true)
    setReplaceMsg(null)
    if (index.ready) {
      setPartial(index.isPartial)
      return
    }
    setLoading(true)
    void index
      .ensure()
      .then(() => setPartial(index.isPartial))
      .catch(() => setPartial(false))
      .finally(() => setLoading(false))
  }, [openSignal, index])

  useEffect(() => {
    if (!open) return
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      runSearch(query)
    }, 120)
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current)
    }
  }, [query, open, runSearch])

  const groups = useMemo(() => {
    const byFile = new Map<string, SearchHit[]>()
    for (const h of hits) {
      const arr = byFile.get(h.path)
      if (arr) {
        if (arr.length < PER_FILE_LIMIT) arr.push(h)
      } else {
        byFile.set(h.path, [h])
      }
    }
    return [...byFile.entries()]
  }, [hits])

  const pick = (h: SearchHit) => {
    setOpen(false)
    onPick(h.path, h.line)
  }

  const applyReplaceForFile = async (filePath: string, onlyHit?: { line: number; col: number }): Promise<number> => {
    const q = query.trim()
    if (!q || !pid || !canEdit) return 0
    if (activePath && filePath === activePath && getActiveContent && onReplaceInActive) {
      const cur = getActiveContent()
      if (cur == null) return 0
      const res = replaceMatchesInText(cur, q, replaceValue, {
        caseSensitive,
        wholeWord,
        ignoreComments,
        onlyHit,
      })
      if (res.count > 0) {
        onReplaceInActive(res.next)
        index.updateFile(filePath, res.next)
      }
      return res.count
    }
    const read = await latexApi.read(pid, filePath)
    const res = replaceMatchesInText(read.content, q, replaceValue, {
      caseSensitive,
      wholeWord,
      ignoreComments,
      onlyHit,
    })
    if (res.count > 0) {
      await latexApi.save(pid, filePath, res.next, read.sha)
      index.updateFile(filePath, res.next)
    }
    return res.count
  }

  const handleReplaceSingle = async (h: SearchHit) => {
    if (!pid || !canEdit || replacing) return
    setReplacing(true)
    setReplaceMsg(null)
    try {
      const count = await applyReplaceForFile(h.path, { line: h.line, col: h.col })
      if (count > 0) {
        setReplaceMsg(tr(`已在 ${h.path}:${h.line} 替换 1 处`, `Replaced 1 match in ${h.path}:${h.line}`))
        onFilesReplaced?.()
        runSearch(query)
      }
    } catch (e) {
      setReplaceMsg(e instanceof Error ? e.message : tr('替换失败（文件可能已被他人修改）', 'Replace failed (file may have changed)'))
    } finally {
      setReplacing(false)
    }
  }

  const handleReplaceAll = async () => {
    if (!pid || !canEdit || replacing || hits.length === 0) return
    setReplacing(true)
    setReplaceMsg(null)
    try {
      const uniqueFiles = [...new Set(hits.map((h) => h.path))]
      let total = 0
      let changedFiles = 0
      let errors = 0
      for (const fp of uniqueFiles) {
        try {
          const c = await applyReplaceForFile(fp)
          if (c > 0) {
            total += c
            changedFiles += 1
          }
        } catch {
          errors += 1
        }
      }
      if (total > 0) onFilesReplaced?.()
      runSearch(query)
      setReplaceMsg(
        errors > 0
          ? tr(`已替换 ${total} 处（${changedFiles} 个文件），另有 ${errors} 个文件冲突跳过`, `Replaced ${total} (${changedFiles} files); ${errors} skipped due to conflict`)
          : tr(`已跨 ${changedFiles} 个文件替换 ${total} 处`, `Replaced ${total} matches across ${changedFiles} files`),
      )
    } finally {
      setReplacing(false)
    }
  }

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title={tr('跨文件搜索', 'Search Across Files')}>
      <Command shouldFilter={false}>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder={tr('搜索整个工程（全部源文件内容）…', 'Search across all project source files…')}
          data-testid="crossfile-input"
        />
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-1.5 text-2xs">
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            className={cn(
              'rounded border px-1.5 py-0.5 font-mono transition-colors',
              caseSensitive ? 'border-primary bg-primary-soft text-primary' : 'border-line text-fg-muted hover:text-fg',
            )}
            title={tr('区分大小写', 'Match case')}
            data-testid="crossfile-opt-case"
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setWholeWord((v) => !v)}
            className={cn(
              'rounded border px-1.5 py-0.5 font-mono transition-colors',
              wholeWord ? 'border-primary bg-primary-soft text-primary' : 'border-line text-fg-muted hover:text-fg',
            )}
            title={tr('全词匹配', 'Match whole word')}
            data-testid="crossfile-opt-word"
          >
            \b
          </button>
          <button
            type="button"
            onClick={() => setIgnoreComments((v) => !v)}
            className={cn(
              'rounded border px-1.5 py-0.5 transition-colors',
              ignoreComments ? 'border-primary bg-primary-soft text-primary' : 'border-line text-fg-muted hover:text-fg',
            )}
            title={tr('排除 % 注释内容', 'Ignore % comments')}
            data-testid="crossfile-opt-comments"
          >
            {tr('排除注释', 'No %')}
          </button>
          {canEdit && pid && (
            <button
              type="button"
              onClick={() => setReplaceOpen((v) => !v)}
              className={cn(
                'ml-auto inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors',
                replaceOpen ? 'border-primary bg-primary-soft text-primary' : 'border-line text-fg-muted hover:text-fg',
              )}
              data-testid="crossfile-replace-toggle"
            >
              <Replace aria-hidden className="size-3" />
              {tr('替换', 'Replace')}
            </button>
          )}
        </div>
        {replaceOpen && canEdit && pid && (
          <div className="flex items-center gap-2 border-b border-line bg-sunken px-3 py-1.5 text-xs">
            <input
              type="text"
              value={replaceValue}
              onChange={(e) => setReplaceValue(e.target.value)}
              placeholder={tr('替换为…', 'Replace with…')}
              className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2 text-xs text-fg outline-none focus:border-primary"
              data-testid="crossfile-replace-input"
            />
            <button
              type="button"
              disabled={replacing || !query.trim() || hits.length === 0}
              onClick={() => void handleReplaceAll()}
              className="shrink-0 rounded bg-primary px-2.5 py-1 text-2xs font-medium text-primary-fg disabled:opacity-50"
              data-testid="crossfile-replace-all"
            >
              {replacing ? tr('替换中…', 'Replacing…') : tr('全部替换', 'Replace All')}
            </button>
          </div>
        )}
        {replaceMsg && (
          <div className="border-b border-line bg-primary-soft/50 px-3 py-1 text-2xs text-fg" data-testid="crossfile-replace-msg">
            {replaceMsg}
          </div>
        )}
        <CommandList data-testid="crossfile-list">
          {loading && (
            <div className="py-6 text-center text-sm text-muted-foreground" data-testid="crossfile-loading">
              {tr('正在索引工程文件…', 'Indexing project files…')}
            </div>
          )}
          {!loading && query.trim() !== '' && hits.length === 0 && (
            <CommandEmpty data-testid="crossfile-empty">{tr('没有匹配结果', 'No matching results')}</CommandEmpty>
          )}
          {!loading && query.trim() === '' && (
            <div className="py-6 text-center text-sm text-muted-foreground" data-testid="crossfile-hint">
              {tr('输入关键词搜索全部源文件；Enter 跳到命中行', 'Type keywords to search all source files; press Enter to jump to line')}
            </div>
          )}
          {groups.map(([path, list]) => (
            <CommandGroup key={path} heading={path}>
              {list.map((h) => (
                <CommandItem
                  key={`${h.line}:${h.col}`}
                  value={`${h.path}:${h.line}:${h.col}`}
                  onSelect={() => pick(h)}
                  data-testid={`crossfile-hit-${h.line}`}
                >
                  <FileText aria-hidden className="size-3.5 shrink-0 opacity-50" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    <span className="opacity-50">{h.line}:{h.col} </span>
                    {h.text.trim()}
                  </span>
                  {replaceOpen && canEdit && pid && (
                    <button
                      type="button"
                      disabled={replacing}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleReplaceSingle(h)
                      }}
                      className="shrink-0 rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-fg hover:border-primary hover:text-primary disabled:opacity-50"
                      data-testid={`crossfile-replace-hit-${h.line}-${h.col}`}
                    >
                      {tr('替换', 'Replace')}
                    </button>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
        <div
          className="border-t px-3 py-1.5 text-2xs text-muted-foreground"
          data-testid="crossfile-footer"
        >
          {tr(
            `${partial ? '大文件已跳过（>1MB）· ' : ''}命中 ${hits.length}${hits.length >= MAX_HITS ? '+' : ''} 条 · Enter 跳转 · Esc 关闭`,
            `${partial ? 'Large files skipped (>1MB) · ' : ''}${hits.length}${hits.length >= MAX_HITS ? '+' : ''} ${hits.length === 1 ? 'match' : 'matches'} · Enter to jump · Esc to close`,
          )}
        </div>
      </Command>
    </CommandDialog>
  )
}
