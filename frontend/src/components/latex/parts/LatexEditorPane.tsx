import { useEffect, useMemo, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react'
import { openSearchPanel } from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import katex from 'katex'
import { AlertTriangle, Code2, Crosshair, FileCode2, ImagePlus, Moon, ScanText, Search, Sigma, Sun, Table2, X } from 'lucide-react'
import type { LatexFileInfo } from '@/lib/api/latex'
import { sharedAssetsApi, type LatexSnippetItem } from '@/lib/api/sharedAssets'
import { useI18n } from '@/lib/i18n'
import { type ConvertedTableResult, detectClipboardTable, detectMissingLatexPackages } from '@/lib/latexTable'
import { cn } from '@/lib/utils'
import { useStudio } from '@/store'
import type { MathPreview } from '../editorEnhancements'
import type { SuggestionDraft } from '../latexTrackChanges'
import { PasteImageDialog, type PasteImageMode } from '../PasteImageDialog'
import { SymbolPanel } from '../SymbolPanel'
import { TableGeneratorDialog } from '../TableGeneratorDialog'
import { CodeMirrorHost } from './CodeMirrorHost'
import { TrackChangesDraftBar } from './TrackChangesDraftBar'

function readSysDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function readDomDark(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.classList.contains('dark')
}

function useGlobalDark(): boolean {
  const theme = useStudio((s) => s.theme)
  const [sysDark, setSysDark] = useState(readSysDark)
  const [domDark, setDomDark] = useState(readDomDark)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSysDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return
    const obs = new MutationObserver(() => setDomDark(document.documentElement.classList.contains('dark')))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])

  if (theme === 'dark') return true
  if (theme === 'light') return false
  return sysDark || domDark
}

export function LatexEditorPane({
  pid,
  active,
  fileLoading = false,
  openTabs = [],
  files,
  mainContent = '',
  docStats,
  wholeDocStats,
  canEdit,
  saving,
  dirty,
  draftRestored,
  permLost,
  autoBuild,
  building,
  storageOk,
  symbolsOpen,
  hasPreviewBuild,
  st,
  viewRef,
  mathPreview,
  tableOpenSignal = 0,
  onSwitchTab,
  onCloseTab,
  onOpenQuickSwitch,
  onOpenCrossFileSearch,
  onToggleSymbols,
  onInsertSymbol,
  onUploadedFile,
  onLocateInPdf,
  suggestionDraft = null,
  suggestionDraftBusy = false,
  onSubmitSuggestionDraft,
  onCancelSuggestionDraft,
}: {
  pid: string
  active: string | null
  fileLoading?: boolean
  openTabs?: string[]
  files: LatexFileInfo[]
  mainContent?: string
  docStats: { cjk: number; words: number; lines: number } | null
  wholeDocStats?: { cjk: number; words: number; fileCount: number } | null
  canEdit: boolean
  saving: boolean
  dirty: boolean
  draftRestored: boolean
  permLost: boolean
  autoBuild: boolean
  building: boolean
  storageOk: boolean
  symbolsOpen: boolean
  hasPreviewBuild: boolean
  st: EditorState
  viewRef: RefObject<EditorView | null>
  mathPreview: MathPreview | null
  tableOpenSignal?: number
  onSwitchTab?: (path: string) => void
  onCloseTab?: (path: string) => void
  onOpenQuickSwitch?: () => void
  onOpenCrossFileSearch: () => void
  onToggleSymbols: () => void
  onInsertSymbol: (text: string) => void
  onUploadedFile: () => void
  onLocateInPdf: () => void
  suggestionDraft?: SuggestionDraft | null
  suggestionDraftBusy?: boolean
  onSubmitSuggestionDraft?: (suggestedText: string, rationale: string) => void
  onCancelSuggestionDraft?: () => void
}) {
  const { tr } = useI18n()
  const [tableOpen, setTableOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [snippets, setSnippets] = useState<LatexSnippetItem[] | null>(null)
  const [pasteOpen, setPasteOpen] = useState(false)

  const toggleSnippets = () => {
    const next = !snippetsOpen
    setSnippetsOpen(next)
    if (next && snippets === null) {
      void sharedAssetsApi
        .listSnippets()
        .then((r) => setSnippets(r.items))
        .catch(() => setSnippets([]))
    }
  }
  const [pasteFile, setPasteFile] = useState<File | null>(null)
  const [pasteMode, setPasteMode] = useState<PasteImageMode>('figure')
  const [pendingTable, setPendingTable] = useState<{
    result: ConvertedTableResult
    plain: string
    missingPackages: string[]
  } | null>(null)
  const globalDark = useGlobalDark()
  const [prevGlobalDark, setPrevGlobalDark] = useState(globalDark)
  const [manualDark, setManualDark] = useState<boolean | null>(null)
  if (prevGlobalDark !== globalDark) {
    setPrevGlobalDark(globalDark)
    if (manualDark !== null) setManualDark(null)
  }
  const editorDark = manualDark ?? globalDark
  const toggleEditorDark = () => {
    const next = !editorDark
    setManualDark(next === globalDark ? null : next)
  }
  const existingPaths = useMemo(() => new Set(files.map((f) => f.path)), [files])
  const getPreambleSources = () => {
    const activeDoc = viewRef.current?.state.doc.toString() ?? st.doc.toString()
    return mainContent && mainContent !== activeDoc ? [mainContent, activeDoc] : [activeDoc]
  }
  const [dialogPreambleSources, setDialogPreambleSources] = useState<string[]>([])

  useEffect(() => {
    setPendingTable(null)
  }, [active])

  useEffect(() => {
    if (tableOpenSignal > 0 && canEdit && active && !fileLoading) {
      setTableOpen(true)
    }
  }, [tableOpenSignal, canEdit, active, fileLoading])

  const openImageModalWith = (img: File | null, initialMode: PasteImageMode = 'figure') => {
    if (!canEdit || !active || fileLoading) return
    setDialogPreambleSources(getPreambleSources())
    setPasteFile(img)
    setPasteMode(initialMode)
    setPasteOpen(true)
  }

  const onEditorPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    if (!canEdit || !active || fileLoading) return
    const items = Array.from(e.clipboardData?.files ?? [])
    const img = items.find((f) => f.type.startsWith('image/'))
    if (img) {
      e.preventDefault()
      setPendingTable(null)
      openImageModalWith(img, 'figure')
      return
    }
    const html = e.clipboardData?.getData('text/html') ?? ''
    const plain = e.clipboardData?.getData('text/plain') ?? ''
    const detected = detectClipboardTable(html, plain)
    if (detected) {
      e.preventDefault()
      setPendingTable({
        result: detected,
        plain,
        missingPackages: detectMissingLatexPackages(getPreambleSources(), detected.packages),
      })
    }
  }

  const onEditorDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!canEdit || !active || fileLoading) return
    const items = Array.from(e.dataTransfer?.files ?? [])
    const img = items.find((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|svg|pdf)$/i.test(f.name))
    if (img) {
      e.preventDefault()
      openImageModalWith(img)
    }
  }

  return (
    <section aria-label={tr('源码编辑', 'Source Editor')} className="flex h-full min-h-0 min-w-0 flex-col" data-testid="latex-editor">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 border-b border-line px-2 py-1 text-xs text-fg-muted">
        <span className="min-w-0 truncate">{active ?? (fileLoading ? tr('正在加载文件…', 'Loading file…') : tr('未打开文件', 'No file open'))}</span>
        {docStats && (
          <span className="shrink-0 tabular-nums text-2xs text-fg-muted" title={tr('当前文件中文字符 / 英文词数 / 行数', 'CJK chars / English words / Lines in current file')} data-testid="latex-doc-stats">
            {tr(`${docStats.cjk} 字 · ${docStats.words} 词 · ${docStats.lines} 行`, `${docStats.cjk} CJK · ${docStats.words} words · ${docStats.lines} lines`)}
          </span>
        )}
        {wholeDocStats && wholeDocStats.fileCount > 1 && (
          <span
            className="shrink-0 rounded bg-sunken px-1.5 py-0.5 tabular-nums text-2xs text-fg-muted"
            title={tr(`沿 \\input/\\include 汇总共 ${wholeDocStats.fileCount} 个源文件`, `Aggregated across ${wholeDocStats.fileCount} source files via \\input/\\include`)}
            data-testid="latex-whole-stats"
          >
            {tr(`全文 ${wholeDocStats.cjk} 字 · ${wholeDocStats.words} 词`, `Total ${wholeDocStats.cjk} CJK · ${wholeDocStats.words} words`)}
          </span>
        )}
        <span className="ml-auto min-w-0 max-w-full truncate" data-testid="latex-edit-state">
          {fileLoading
            ? tr('加载中…', 'Loading…')
            : !active
              ? tr('未打开文件', 'No file open')
              : canEdit
                ? saving
                  ? tr('保存中…', 'Saving…')
                  : dirty
                    ? draftRestored
                      ? tr('草稿已恢复（自动保存暂停）', 'Draft restored (auto-save paused)')
                      : permLost
                        ? tr('未保存（无写入权限，已暂停自动保存）', 'Unsaved (read-only, auto-save paused)')
                        : tr('未保存（停顿后自动保存）', 'Unsaved (auto-saves on pause)')
                    : tr('已保存', 'Saved')
                : tr('只读访问（可批注）', 'Read-only (comments enabled)')}
          {!fileLoading && active && !autoBuild && canEdit && !building && tr(' · 编译需手动', ' · Manual build')}
          {!storageOk && tr(' · 本地恢复不可用', ' · Local draft unavailable')}
        </span>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          title={tr('跨文件搜索（Ctrl+Shift+F）', 'Search across files (Ctrl+Shift+F)')}
          onClick={onOpenCrossFileSearch}
          data-testid="latex-crossfile-toggle"
        >
          <Search aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('搜索', 'Search')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={!active || fileLoading}
          title={tr('当前文件查找与替换（Ctrl+F / Ctrl+H）', 'Find & replace in file (Ctrl+F / Ctrl+H)')}
          onClick={() => {
            if (viewRef.current) openSearchPanel(viewRef.current)
          }}
          data-testid="latex-find-replace"
        >
          {tr('查找替换', 'Find')}
        </button>
        <button
          type="button"
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-xs transition-colors disabled:opacity-50',
            symbolsOpen ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-hover hover:text-fg',
          )}
          disabled={!canEdit || !active || fileLoading}
          title={tr('符号面板（点击插入到光标处）', 'Symbol palette (click to insert)')}
          onClick={onToggleSymbols}
          data-testid="latex-symbols-toggle"
        >
          <Sigma aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('符号', 'Symbols')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={!canEdit || !active || fileLoading}
          title={tr('上传或粘贴截图至 figures/ 并插入 figure 环境（亦支持 Ctrl+V / 拖放图片）', 'Upload or paste screenshot to figures/ and insert figure (also Ctrl+V / drag & drop)')}
          onClick={() => openImageModalWith(null, 'figure')}
          data-testid="latex-insert-image-btn"
        >
          <ImagePlus aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('插图', 'Figure')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={!canEdit || !active || fileLoading}
          title={tr('截图转公式或三线表（亦支持 Ctrl+V 粘贴截图后切换模式）', 'Screenshot to formula or booktabs table (also Ctrl+V paste)')}
          onClick={() => openImageModalWith(null, 'formula')}
          data-testid="latex-vision-ocr-btn"
        >
          <ScanText aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('截图转TeX', 'OCR TeX')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={!canEdit || !active || fileLoading}
          title={tr('CSV / Excel 转 LaTeX booktabs 三线表', 'CSV / Excel to LaTeX booktabs table')}
          onClick={() => setTableOpen(true)}
          data-testid="latex-table-gen-toggle"
        >
          <Table2 aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('三线表', 'Table')}
        </button>
        <button
          type="button"
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-xs transition-colors disabled:opacity-50',
            snippetsOpen ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-hover hover:text-fg',
          )}
          disabled={!canEdit || !active || fileLoading}
          title={tr('从个人片段库快速插入 LaTeX 模板代码', 'Insert reusable LaTeX snippets')}
          onClick={toggleSnippets}
          data-testid="latex-snippets-toggle"
        >
          <Code2 aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('片段', 'Snippets')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
          disabled={!hasPreviewBuild || building || !active || fileLoading}
          title={tr('在 PDF 中定位当前行（SyncTeX 正向）', 'Locate current line in PDF (SyncTeX)')}
          onClick={onLocateInPdf}
          data-testid="latex-locate-pdf"
        >
          <Crosshair aria-hidden className="mr-0.5 inline size-3.5" />
          {tr('在 PDF 定位', 'SyncTeX')}
        </button>
        <button
          type="button"
          className="shrink-0 rounded p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          title={editorDark ? tr('切换纸白源码主题', 'Switch to light editor theme') : tr('切换夜间源码主题', 'Switch to dark editor theme')}
          onClick={toggleEditorDark}
          data-testid="latex-editor-theme-toggle"
          aria-label={tr('切换源码主题', 'Toggle editor theme')}
        >
          {editorDark ? <Sun aria-hidden className="size-3.5" /> : <Moon aria-hidden className="size-3.5" />}
        </button>
      </div>
      {openTabs.length > 0 && (
        <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line bg-sunken px-1.5 py-1 text-xs" data-testid="latex-open-tabs">
          {openTabs.map((tabPath) => {
            const name = tabPath.includes('/') ? tabPath.slice(tabPath.lastIndexOf('/') + 1) : tabPath
            const isCur = tabPath === active
            return (
              <div
                key={tabPath}
                className={cn(
                  'group inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-2xs transition-colors',
                  isCur ? 'bg-panel font-medium text-fg-strong shadow-sm' : 'text-fg-muted hover:bg-hover hover:text-fg',
                )}
              >
                <button
                  type="button"
                  className="inline-flex items-center gap-1"
                  onClick={() => onSwitchTab?.(tabPath)}
                  title={tabPath}
                  data-testid={`latex-open-tab-${tabPath}`}
                >
                  <FileCode2 aria-hidden className="size-3 shrink-0" />
                  <span>{name}</span>
                  {isCur && dirty && <span className="text-warning">*</span>}
                </button>
                {openTabs.length > 1 && onCloseTab && (
                  <button
                    type="button"
                    className="rounded p-0.5 text-fg-muted opacity-70 hover:bg-hover hover:text-fg group-hover:opacity-100"
                    onClick={() => onCloseTab(tabPath)}
                    aria-label={tr(`关闭 ${name}`, `Close ${name}`)}
                    data-testid={`latex-close-tab-${tabPath}`}
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                )}
              </div>
            )
          })}
          {onOpenQuickSwitch && (
            <button
              type="button"
              className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-hover hover:text-fg"
              onClick={onOpenQuickSwitch}
              title={tr('快速切换文件（Ctrl+P）', 'Quick open file (Ctrl+P)')}
              data-testid="latex-quick-open-btn"
            >
              Ctrl+P
            </button>
          )}
        </div>
      )}
      {tableOpen && (
        <TableGeneratorDialog
          open={tableOpen}
          onOpenChange={setTableOpen}
          onInsert={onInsertSymbol}
        />
      )}
      {pasteOpen && (
        <PasteImageDialog
          pid={pid}
          open={pasteOpen}
          initialFile={pasteFile}
          initialMode={pasteMode}
          existingPaths={existingPaths}
          preambleSources={dialogPreambleSources}
          onOpenChange={setPasteOpen}
          onUploaded={onUploadedFile}
          onInsert={onInsertSymbol}
        />
      )}
      {pendingTable && (
        <div
          role="region"
          aria-label={tr('剪贴板表格转换提示', 'Clipboard table conversion prompt')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPendingTable(null)
          }}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-primary/30 bg-primary-soft/50 px-2.5 py-1.5 text-xs text-fg"
          data-testid="paste-table-banner"
        >
          <Table2 aria-hidden className="size-3.5 shrink-0 text-primary" />
          <span className="font-medium">
            {tr(
              `检测到 ${pendingTable.result.source === 'html' ? 'HTML' : 'TSV'} 表格（${pendingTable.result.rows} 行 × ${pendingTable.result.cols} 列）：`,
              `Detected ${pendingTable.result.source.toUpperCase()} table (${pendingTable.result.rows}×${pendingTable.result.cols}):`,
            )}
          </span>
          {pendingTable.missingPackages.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-2xs text-fg">
              <AlertTriangle aria-hidden className="size-3 text-warning" />
              {tr(
                `导言区可能缺 \\usepackage{${pendingTable.missingPackages.join(',')}}`,
                `Missing \\usepackage{${pendingTable.missingPackages.join(',')}}`,
              )}
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="rounded border border-border bg-panel px-2 py-0.5 text-xs text-fg hover:bg-hover"
              onClick={() => {
                onInsertSymbol(pendingTable.plain)
                setPendingTable(null)
              }}
              data-testid="paste-table-plain-btn"
            >
              {tr('按纯文本粘贴', 'Paste as plain text')}
            </button>
            <button
              type="button"
              className="rounded bg-primary px-2 py-0.5 text-xs font-medium text-primary-fg hover:opacity-90"
              onClick={() => {
                onInsertSymbol(`\n${pendingTable.result.latex}\n`)
                setPendingTable(null)
              }}
              data-testid="paste-table-booktabs-btn"
            >
              {tr('转为 booktabs 三线表插入', 'Insert as booktabs table')}
            </button>
            <button
              type="button"
              aria-label={tr('关闭表格粘贴提示', 'Dismiss table paste prompt')}
              className="rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"
              onClick={() => setPendingTable(null)}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        </div>
      )}
      {symbolsOpen && (
        <div className="shrink-0 border-b border-line bg-panel">
          <SymbolPanel
            onInsert={onInsertSymbol}
            onClose={onToggleSymbols}
            onOpenVisionOcr={() => openImageModalWith(null, 'formula')}
          />
        </div>
      )}
      {snippetsOpen && (
        <div className="max-h-40 shrink-0 overflow-auto border-b border-line bg-sunken p-2 text-xs" data-testid="latex-snippets-drawer">
          <div className="mb-1 flex items-center justify-between text-2xs text-fg-muted">
            <span>{tr('点击插入常用 LaTeX 片段（可在首页「跨项目资产」管理）', 'Click to insert a snippet (manage in Home → Shared Assets)')}</span>
            <button type="button" onClick={() => setSnippetsOpen(false)} className="hover:text-fg">{tr('收起', 'Collapse')}</button>
          </div>
          {snippets === null ? (
            <span className="text-2xs text-fg-muted">{tr('正在加载片段库…', 'Loading snippets…')}</span>
          ) : snippets.length === 0 ? (
            <span className="text-2xs text-fg-muted">{tr('暂无可用片段。', 'No snippets available.')}</span>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {snippets.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    onInsertSymbol(`\n${s.code}\n`)
                    setSnippetsOpen(false)
                  }}
                  title={s.description || s.code}
                  className="rounded border border-line bg-panel px-2 py-1 text-2xs text-fg hover:border-primary/40 hover:text-primary"
                >
                  {s.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {suggestionDraft && onSubmitSuggestionDraft && onCancelSuggestionDraft && (
        <TrackChangesDraftBar
          draft={suggestionDraft}
          busy={suggestionDraftBusy}
          onSubmit={onSubmitSuggestionDraft}
          onCancel={onCancelSuggestionDraft}
        />
      )}
      <div
        className={cn('min-h-0 flex-1', editorDark ? 'latex-editor-dark' : 'latex-editor-light', fileLoading && 'opacity-70')}
        onPaste={onEditorPaste}
        onDragOver={(e) => {
          if (canEdit && active && !fileLoading && e.dataTransfer?.types?.includes('Files')) e.preventDefault()
        }}
        onDrop={onEditorDrop}
        aria-busy={fileLoading || undefined}
        data-loading={fileLoading ? 'true' : 'false'}
        data-testid="latex-cm-host"
      >
        <CodeMirrorHost
          state={st}
          viewRef={viewRef}
          ariaLabel={active ? tr(`LaTeX 源码编辑器：${active}`, `LaTeX source editor: ${active}`) : tr('LaTeX 源码编辑器', 'LaTeX source editor')}
        />
      </div>
      {mathPreview && (
        <div className="shrink-0 overflow-auto border-t border-line bg-panel px-2 py-1.5" data-testid="latex-math-preview">
          <span className="mr-1.5 text-2xs text-fg-muted">{tr('公式实时预览', 'Math Preview')}</span>
          <span
            className="text-fg-strong"
            dangerouslySetInnerHTML={{
              __html: katex.renderToString(mathPreview.tex, {
                throwOnError: false,
                displayMode: mathPreview.displayMode,
              }),
            }}
          />
        </div>
      )}
    </section>
  )
}
