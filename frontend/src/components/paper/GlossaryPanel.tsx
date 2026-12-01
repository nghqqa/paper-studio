import { useCallback, useEffect, useMemo, useState } from 'react'
import { BookA, Check, CornerDownLeft, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  glossaryApi,
  type GlossaryCandidate,
  type GlossaryCategory,
  type GlossaryEntry,
} from '@/lib/api/glossary'
import { useI18n, type Locale } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const CAT_LABELS: Record<GlossaryCategory, string> = {
  term: '术语',
  notation: '符号',
  acronym: '缩略语',
}

const CAT_LABELS_EN: Record<GlossaryCategory, string> = {
  term: 'Term',
  notation: 'Notation',
  acronym: 'Acronym',
}

function catLabel(cat: GlossaryCategory, locale: Locale): string {
  return locale === 'en' ? CAT_LABELS_EN[cat] : CAT_LABELS[cat]
}

function errMsg(e: unknown): string {
  const obj = e as { detail?: { message?: string }; message?: string }
  return obj?.detail?.message || obj?.message || String(e)
}

export function GlossaryPanel({
  pid,
  canEdit,
  onInsertText,
  onChanged,
}: {
  pid: string
  canEdit: boolean
  onInsertText?: (text: string) => void
  onChanged?: () => void
}) {
  const { tr, locale } = useI18n()
  const [entries, setEntries] = useState<GlossaryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  const [filterCat, setFilterCat] = useState<'all' | GlossaryCategory>('all')
  const [search, setSearch] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [term, setTerm] = useState('')
  const [category, setCategory] = useState<GlossaryCategory>('term')
  const [symbol, setSymbol] = useState('')
  const [aliasesRaw, setAliasesRaw] = useState('')
  const [definition, setDefinition] = useState('')
  const [enforce, setEnforce] = useState(true)
  const [candidates, setCandidates] = useState<GlossaryCandidate[] | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const r = await glossaryApi.list(pid)
      setEntries(r.entries)
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setLoading(false)
    }
  }, [pid])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const resetForm = () => {
    setEditingId(null)
    setTerm('')
    setCategory('term')
    setSymbol('')
    setAliasesRaw('')
    setDefinition('')
    setEnforce(true)
    setFormOpen(false)
  }

  const startEdit = (e: GlossaryEntry) => {
    setEditingId(e.id)
    setTerm(e.term)
    setCategory(e.category)
    setSymbol(e.symbol)
    setAliasesRaw(e.aliases.join(', '))
    setDefinition(e.definition)
    setEnforce(e.enforce)
    setFormOpen(true)
  }

  const handleSave = async () => {
    if (!term.trim() || busy) return
    setBusy(true)
    setErr('')
    setNotice('')
    const aliases = aliasesRaw
      .split(/[,，;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    try {
      const reply = await glossaryApi.upsert(pid, {
        ...(editingId ? { id: editingId } : {}),
        term: term.trim(),
        category,
        symbol: symbol.trim(),
        aliases,
        definition: definition.trim(),
        enforce,
      })
      setEntries(reply.entries)
      onChanged?.()
      setNotice(editingId ? tr('已更新术语条目', 'Updated glossary entry') : tr('已添加术语条目', 'Added glossary entry'))
      resetForm()
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleEnforce = async (e: GlossaryEntry) => {
    if (!canEdit || busy) return
    setBusy(true)
    setErr('')
    try {
      const r = await glossaryApi.update(pid, e.id, { enforce: !e.enforce })
      setEntries(r.entries)
      onChanged?.()
    } catch (ex) {
      setErr(errMsg(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (e: GlossaryEntry) => {
    if (!canEdit || busy) return
    setBusy(true)
    setErr('')
    try {
      const r = await glossaryApi.remove(pid, e.id)
      setEntries(r.entries)
      if (editingId === e.id) resetForm()
      setCandidates((prev) =>
        prev
          ? prev.map((it) =>
              it.category === e.category && it.term === e.term ? { ...it, exists: false } : it,
            )
          : null,
      )
      onChanged?.()
      setNotice(tr(`已移除「${e.term}」`, `Removed "${e.term}"`))
    } catch (ex) {
      setErr(errMsg(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleAddCandidate = async (c: NonNullable<typeof candidates>[number]) => {
    if (!canEdit || busy) return
    setBusy(true)
    setErr('')
    setNotice('')
    try {
      const r = await glossaryApi.upsert(pid, {
        term: c.term,
        category: c.category,
        symbol: c.symbol,
        definition: c.definition,
        aliases: c.aliases,
        enforce: true,
      })
      setEntries(r.entries)
      onChanged?.()
      setCandidates((prev) =>
        prev
          ? prev.map((it) =>
              it.category === c.category && it.term === c.term ? { ...it, exists: true } : it,
            )
          : null,
      )
      setNotice(tr(`已收入「${c.term}」`, `Added "${c.term}"`))
    } catch (ex) {
      setErr(errMsg(ex))
    } finally {
      setBusy(false)
    }
  }

  const handleExtract = async (commit = false) => {
    if (!canEdit || busy) return
    setBusy(true)
    setErr('')
    setNotice('')
    try {
      const r = await glossaryApi.extract(pid, commit)
      setEntries(r.entries)
      if (commit) {
        onChanged?.()
        setNotice(tr(`已自动导入 ${r.added} 条源码术语/符号`, `Auto-imported ${r.added} source term(s)/notation(s)`))
        setCandidates(null)
      } else {
        setCandidates(r.candidates)
      }
    } catch (ex) {
      setErr(errMsg(ex))
    } finally {
      setBusy(false)
    }
  }

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter((e) => {
      if (filterCat !== 'all' && e.category !== filterCat) return false
      if (!q) return true
      return (
        e.term.toLowerCase().includes(q) ||
        e.symbol.toLowerCase().includes(q) ||
        e.definition.toLowerCase().includes(q) ||
        e.aliases.some((a) => a.toLowerCase().includes(q))
      )
    })
  }, [entries, filterCat, search])

  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs" data-testid="glossary-panel">
      <div className="shrink-0 space-y-1.5 border-b border-line p-2">
        <div className="flex flex-wrap items-center gap-1">
          <span className="inline-flex items-center gap-1 font-medium text-fg-strong">
            <BookA aria-hidden className="size-3.5" /> {tr('术语与符号表', 'Glossary & Notations')}
          </span>
          <span className="text-2xs text-fg-muted">({entries.length})</span>
          <div className="ml-auto flex items-center gap-1">
            {canEdit && (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleExtract(false)}
                  data-testid="glossary-extract-btn"
                  title={tr('扫描 .tex 源码中的缩略语与自定义数学宏', 'Scan .tex source files for acronyms and custom math macros')}
                >
                  <Sparkles aria-hidden className="size-3" /> {tr('扫描提取', 'Extract')}
                </Button>
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    if (formOpen && !editingId) resetForm()
                    else {
                      resetForm()
                      setFormOpen(true)
                    }
                  }}
                  data-testid="glossary-new-btn"
                >
                  <Plus aria-hidden className="size-3" /> {tr('新增', 'Add')}
                </Button>
              </>
            )}
            <Button size="icon-xs" variant="ghost" disabled={loading} onClick={() => void refresh()} aria-label={tr('刷新术语表', 'Refresh glossary')}>
              <RefreshCw aria-hidden className={cn('size-3', loading && 'animate-spin')} />
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {(['all', 'term', 'notation', 'acronym'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilterCat(cat)}
              className={cn(
                'rounded px-1.5 py-0.5 text-2xs transition-colors',
                filterCat === cat ? 'bg-primary-soft font-medium text-primary' : 'text-fg-muted hover:bg-hover',
              )}
            >
              {cat === 'all' ? tr('全部', 'All') : catLabel(cat, locale)}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tr('搜索术语、符号或别名…', 'Search terms, symbols, or aliases…')}
          aria-label={tr('搜索术语表', 'Search glossary')}
          className="w-full rounded border border-line bg-app px-2 py-1 text-xs"
          data-testid="glossary-search"
        />
      </div>

      {err && <div role="alert" className="shrink-0 border-b border-line px-2 py-1 text-danger">{err}</div>}
      {notice && <div role="status" className="shrink-0 border-b border-line px-2 py-1 text-fg-muted">{notice}</div>}

      {candidates !== null && (
        <div className="shrink-0 space-y-1 border-b border-line bg-sunken p-2" data-testid="glossary-candidates">
          <div className="flex items-center justify-between gap-1">
            <span className="font-medium text-fg-strong">{tr(`源码发现候选 (${candidates.length})`, `Candidates from source (${candidates.length})`)}</span>
            <div className="flex items-center gap-1">
              {candidates.some((c) => !c.exists) && (
                <Button size="xs" disabled={busy} onClick={() => void handleExtract(true)} data-testid="glossary-commit-candidates">
                  {tr('全部入库', 'Import All')}
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => setCandidates(null)}>{tr('收起', 'Collapse')}</Button>
            </div>
          </div>
          {candidates.length === 0 ? (
            <p className="text-fg-muted">{tr('未从可编辑 .tex 源码中扫描到新的缩略语或宏定义。', 'No new acronyms or macros detected in editable .tex files.')}</p>
          ) : (
            <ul className="max-h-36 space-y-1 overflow-auto">
              {candidates.map((c, idx) => (
                <li key={`${c.category}:${c.term}:${idx}`} className="flex items-center justify-between gap-1 rounded border border-line bg-panel px-1.5 py-1">
                  <div className="min-w-0">
                    <span className="font-medium text-fg-strong">{c.term}</span>
                    <span className="ml-1 text-2xs text-fg-muted">[{catLabel(c.category, locale)}] {c.definition}</span>
                  </div>
                  {c.exists ? (
                    <span className="shrink-0 text-2xs text-fg-muted">{tr('已在库', 'In glossary')}</span>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleAddCandidate(c)}
                    >
                      {tr('收入', 'Add')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {formOpen && canEdit && (
        <div className="shrink-0 space-y-1.5 border-b border-line bg-sunken p-2" data-testid="glossary-form">
          <div className="flex items-center gap-1">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as GlossaryCategory)}
              aria-label={tr('条目类别', 'Entry category')}
              className="rounded border border-line bg-app px-1.5 py-1 text-xs"
            >
              <option value="term">{tr('术语', 'Term')}</option>
              <option value="notation">{tr('符号', 'Notation')}</option>
              <option value="acronym">{tr('缩略语', 'Acronym')}</option>
            </select>
            <input
              type="text"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={tr('规范术语 / 缩写', 'Canonical term / acronym')}
              className="min-w-0 flex-1 rounded border border-line bg-app px-2 py-1 text-xs"
              data-testid="glossary-input-term"
            />
          </div>
          <input
            type="text"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            placeholder={tr('LaTeX 符号（可选，如 \\mathcal{L}）', 'LaTeX symbol (optional, e.g. \\mathcal{L})')}
            className="w-full rounded border border-line bg-app px-2 py-1 text-xs"
            data-testid="glossary-input-symbol"
          />
          <input
            type="text"
            value={aliasesRaw}
            onChange={(e) => setAliasesRaw(e.target.value)}
            placeholder={tr('弃用别名（逗号分隔，投稿检查将标黄警告）', 'Deprecated aliases (comma-separated; flagged in preflight)')}
            className="w-full rounded border border-line bg-app px-2 py-1 text-xs"
            data-testid="glossary-input-aliases"
          />
          <input
            type="text"
            value={definition}
            onChange={(e) => setDefinition(e.target.value)}
            placeholder={tr('含义与用法说明', 'Definition and usage notes')}
            className="w-full rounded border border-line bg-app px-2 py-1 text-xs"
            data-testid="glossary-input-definition"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-1 text-xs text-fg-muted">
              <input type="checkbox" checked={enforce} onChange={(e) => setEnforce(e.target.checked)} className="accent-primary" />
              {tr('投稿体检拦截弃用别名', 'Flag deprecated aliases in preflight')}
            </label>
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={resetForm}>{tr('取消', 'Cancel')}</Button>
              <Button size="xs" disabled={busy || !term.trim()} onClick={() => void handleSave()} data-testid="glossary-save-btn">
                <Check aria-hidden className="size-3" /> {tr('保存', 'Save')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-2">
        {loading && entries.length === 0 ? (
          <p className="text-fg-muted">{tr('正在读取术语表…', 'Loading glossary…')}</p>
        ) : visible.length === 0 ? (
          <p className="text-fg-muted">{tr('暂无术语或符号条目。可点击上方「扫描提取」从源码收集，或手动「新增」。', 'No glossary entries yet. Click Extract to scan source files, or Add manually.')}</p>
        ) : (
          <ul className="space-y-1.5">
            {visible.map((e) => (
              <li key={e.id} className="space-y-1 rounded border border-line bg-panel p-2" data-testid={`glossary-item-${e.id}`}>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-sunken px-1.5 py-0.5 text-2xs text-fg-muted">{catLabel(e.category, locale)}</span>
                  <strong className="min-w-0 truncate text-fg-strong">{e.term}</strong>
                  {e.symbol && <code className="rounded bg-app px-1 py-0.5 font-mono text-2xs text-primary">{e.symbol}</code>}
                </div>
                {e.definition && <p className="text-fg-muted">{e.definition}</p>}
                {e.aliases.length > 0 && (
                  <p className="text-2xs text-warning">{tr('禁止别名：', 'Forbidden aliases: ')}{e.aliases.join(tr('、', ', '))}</p>
                )}
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {onInsertText && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onInsertText(e.symbol || e.term)}
                      title={tr('插入到编辑器光标位置', 'Insert at editor cursor')}
                    >
                      <CornerDownLeft aria-hidden className="size-3" /> {tr('插入', 'Insert')}
                    </Button>
                  )}
                  {canEdit && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleToggleEnforce(e)}
                        className={cn(
                          'rounded border px-1.5 py-0.5 text-2xs',
                          e.enforce ? 'border-primary/40 bg-primary-soft text-primary' : 'border-line text-fg-muted',
                        )}
                      >
                        {e.enforce ? tr('体检启用', 'Enforced') : tr('体检关闭', 'Ignored')}
                      </button>
                      <Button size="xs" variant="ghost" onClick={() => startEdit(e)}>{tr('编辑', 'Edit')}</Button>
                      <Button size="xs" variant="ghost" className="text-danger" onClick={() => void handleDelete(e)} aria-label={tr(`删除 ${e.term}`, `Delete ${e.term}`)}>
                        <Trash2 aria-hidden className="size-3" />
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
