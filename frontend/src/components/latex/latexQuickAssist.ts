import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { EditorSelection, StateEffect, StateField } from '@codemirror/state'
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view'
import type { ProposalAction } from '@/lib/api/paperProposals'
import { getLocale, tr } from '@/lib/i18n'

export const SELECTION_TOOLBAR_MIN_CHARS = 4

/** 根据选区是否包含中文自动推断默认互译方向。 */
export function inferTranslateAction(text: string): 'translate_en' | 'translate_zh' {
  return /[\u4e00-\u9fff]/.test(text) ? 'translate_en' : 'translate_zh'
}

export interface SelectionToolbarTriggerPayload {
  action: ProposalAction
  instruction?: string
  from: number
  to: number
  text: string
}

export interface SelectionToolbarOptions {
  getCanEdit: () => boolean
  isBusy?: () => boolean
  onTrigger: (payload: SelectionToolbarTriggerPayload) => void
  /** 仅测试无聚焦环境时可选覆盖 */
  requireFocus?: boolean
}

const setToolbarUiEffect = StateEffect.define<{ dismissed?: boolean; customOpen?: boolean }>()

interface ToolbarFieldState {
  from: number
  to: number
  dismissed: boolean
  customOpen: boolean
}

function makeBarBtn(
  label: string,
  testId: string,
  onClick: () => void,
  opts?: { className?: string; disabled?: boolean; title?: string },
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = opts?.className ?? 'cm-sel-toolbar-btn'
  btn.textContent = label
  btn.setAttribute('data-testid', testId)
  if (opts?.disabled) btn.disabled = true
  if (opts?.title) btn.title = opts.title
  btn.addEventListener('mousedown', (e) => e.preventDefault())
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClick()
  })
  return btn
}

/**
 * 基于 CodeMirror 6 `showTooltip` 的选中文本悬浮微条：
 * - 拖选 ≥ 4 字符且处于可编辑状态时自动在选区上方浮出单行工具条；
 * - 含润色、学术化、中英自动互译、精简、自定义指令…（回车直发 SSE 生成）；
 * - 失焦或清空选区自动收起。
 */
export function createSelectionToolbarExtension(opts: SelectionToolbarOptions) {
  const requireFocus = opts.requireFocus ?? true

  function buildTooltips(state: ToolbarFieldState, editorState: EditorView['state']): readonly Tooltip[] {
    if (!opts.getCanEdit() || editorState.readOnly || state.dismissed) return []
    const sel = editorState.selection.main
    if (sel.from === sel.to) return []
    const raw = editorState.doc.sliceString(sel.from, sel.to)
    if (raw.trim().length < SELECTION_TOOLBAR_MIN_CHARS) return []
    const locale = getLocale()
    const translateAction = inferTranslateAction(raw)
    const translateLabel =
      translateAction === 'translate_en' ? tr('中译英', 'ZH→EN', locale) : tr('英译中', 'EN→ZH', locale)

    return [
      {
        pos: sel.from,
        end: sel.to,
        above: true,
        strictSide: false,
        create(view) {
          const dom = document.createElement('div')
          dom.className = 'cm-sel-toolbar'
          dom.setAttribute('role', 'toolbar')
          dom.setAttribute('aria-label', tr('AI 选区快捷操作', 'AI selection quick actions', locale))
          dom.setAttribute('data-testid', 'selection-floating-toolbar')

          const busy = Boolean(opts.isBusy?.())
          const fire = (action: ProposalAction, instruction?: string) => {
            if (busy || !opts.getCanEdit() || view.state.readOnly) return
            const cur = view.state.selection.main
            const text = view.state.doc.sliceString(cur.from, cur.to)
            if (text.trim().length < SELECTION_TOOLBAR_MIN_CHARS) return
            view.dispatch({ effects: setToolbarUiEffect.of({ dismissed: true, customOpen: false }) })
            opts.onTrigger({ action, instruction, from: cur.from, to: cur.to, text })
          }

          const row = document.createElement('div')
          row.className = 'cm-sel-toolbar-row'
          row.appendChild(makeBarBtn(tr('润色', 'Polish', locale), 'sel-tb-polish', () => fire('polish'), { disabled: busy }))
          row.appendChild(
            makeBarBtn(tr('学术化', 'Academic', locale), 'sel-tb-academic', () => fire('academic'), { disabled: busy }),
          )
          row.appendChild(
            makeBarBtn(translateLabel, 'sel-tb-translate', () => fire(translateAction), {
              disabled: busy,
              title: tr('根据选区是否含中文自动切换翻译方向', 'Auto-detects translation direction from selection'),
            }),
          )
          row.appendChild(
            makeBarBtn(tr('精简', 'Condense', locale), 'sel-tb-condense', () => fire('condense'), { disabled: busy }),
          )
          row.appendChild(
            makeBarBtn(
              tr('自定义指令…', 'Custom…', locale),
              'sel-tb-custom-toggle',
              () => {
                view.dispatch({ effects: setToolbarUiEffect.of({ customOpen: !state.customOpen }) })
              },
              { className: `cm-sel-toolbar-btn${state.customOpen ? ' is-active' : ''}`, disabled: busy },
            ),
          )
          dom.appendChild(row)

          if (state.customOpen) {
            const form = document.createElement('form')
            form.className = 'cm-sel-toolbar-custom'
            form.setAttribute('data-testid', 'sel-tb-custom-form')
            const input = document.createElement('input')
            input.type = 'text'
            input.className = 'cm-sel-toolbar-input'
            input.placeholder = tr('输入指令回车生成（Esc 收起）', 'Instruction + Enter (Esc to close)', locale)
            input.setAttribute('data-testid', 'sel-tb-custom-input')
            input.addEventListener('keydown', (e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                view.dispatch({ effects: setToolbarUiEffect.of({ customOpen: false }) })
                view.focus()
              }
            })
            form.addEventListener('submit', (e) => {
              e.preventDefault()
              const inst = input.value.trim()
              if (!inst) return
              fire('custom', inst)
              view.focus()
            })
            form.appendChild(input)
            dom.appendChild(form)
            queueMicrotask(() => input.focus())
          }

          return {
            dom,
            mount() {
              if (!requireFocus) return
              // 如果焦点既不在编辑器也不在工具条内，保持由 CM 的 focus state 决定；这里确保失焦收起
              const onFocusOut = () => {
                queueMicrotask(() => {
                  if (!dom.isConnected) return
                  const active = document.activeElement
                  if (!active || (!dom.contains(active) && !view.dom.contains(active))) {
                    view.dispatch({ effects: setToolbarUiEffect.of({ dismissed: true, customOpen: false }) })
                  }
                })
              }
              dom.addEventListener('focusout', onFocusOut)
            },
          }
        },
      },
    ]
  }

  const field = StateField.define<ToolbarFieldState>({
    create(s) {
      const sel = s.selection.main
      return { from: sel.from, to: sel.to, dismissed: false, customOpen: false }
    },
    update(val, trObj) {
      const sel = trObj.state.selection.main
      let next = val
      if (sel.from !== val.from || sel.to !== val.to || trObj.docChanged) {
        next = { from: sel.from, to: sel.to, dismissed: false, customOpen: false }
      }
      for (const eff of trObj.effects) {
        if (eff.is(setToolbarUiEffect)) {
          next = {
            ...next,
            ...(eff.value.dismissed !== undefined ? { dismissed: eff.value.dismissed } : {}),
            ...(eff.value.customOpen !== undefined ? { customOpen: eff.value.customOpen } : {}),
          }
        }
      }
      return next
    },
    provide: (f) => showTooltip.computeN([f], (s) => buildTooltips(s.field(f), s)),
  })

  // 当编辑器本身失焦且焦点没有移入工具条内部时自动收起工具条
  const blurWatcher = EditorView.domEventHandlers({
    blur(_event, view) {
      if (!requireFocus) return false
      queueMicrotask(() => {
        const active = document.activeElement
        if (!active || (!view.dom.contains(active) && !active.closest('.cm-sel-toolbar'))) {
          const cur = view.state.field(field, false)
          if (cur && !cur.dismissed) {
            view.dispatch({ effects: setToolbarUiEffect.of({ dismissed: true, customOpen: false }) })
          }
        }
      })
      return false
    },
  })

  return [field, blurWatcher]
}

/** 判断某行指定列是否处于 LaTeX `%` 注释内部（正确跳过 `\%` 转义）。 */
export function isInLatexComment(lineText: string, col: number): boolean {
  const limit = Math.min(col, lineText.length)
  for (let i = 0; i < limit; i += 1) {
    if (lineText[i] === '%') {
      let bs = 0
      for (let j = i - 1; j >= 0 && lineText[j] === '\\'; j -= 1) bs += 1
      if (bs % 2 === 0) return true
    }
  }
  return false
}

/** 查找光标所在段落的字符起止范围（以空行分隔）。 */
export function currentParagraphRange(doc: string, pos: number): { from: number; to: number } {
  const safePos = Math.max(0, Math.min(doc.length, pos))
  let start = safePos
  while (start > 0) {
    const prevNl = doc.lastIndexOf('\n', start - 1)
    if (prevNl === -1) {
      start = 0
      break
    }
    const lineStart = doc.lastIndexOf('\n', prevNl - 1) + 1
    if (!doc.slice(lineStart, prevNl).trim()) {
      start = prevNl + 1
      break
    }
    start = lineStart
  }
  let end = safePos
  while (end < doc.length) {
    const nextNl = doc.indexOf('\n', end)
    if (nextNl === -1) {
      end = doc.length
      break
    }
    const afterStart = nextNl + 1
    const afterEnd = doc.indexOf('\n', afterStart)
    const nextLine = doc.slice(afterStart, afterEnd === -1 ? doc.length : afterEnd)
    if (!nextLine.trim()) {
      end = nextNl
      break
    }
    end = afterStart
  }
  return { from: start, to: end }
}

export interface SlashCommandHandlers {
  onRewriteParagraph: (range: { from: number; to: number; text: string }) => void
  onWriteDraft: (pos: number) => void
  onCite: () => void
  onTable: () => void
  onFixLatestError: () => void
}

const MATH_TEMPLATE = '\\begin{equation}\n  \n\\end{equation}'
const MATH_CURSOR_OFFSET = '\\begin{equation}\n  '.length

/**
 * `/` Slash Command 补全源（接入 `@codemirror/autocomplete`）：
 * - 仅在行首或空白字符后输入 `/` 时触发；
 * - 排除 `\/`（LaTeX 命令）及 `%` 注释行内部。
 */
export function makeSlashCommandSource(handlers: SlashCommandHandlers) {
  return (ctx: CompletionContext): CompletionResult | null => {
    if (ctx.state.readOnly) return null
    const line = ctx.state.doc.lineAt(ctx.pos)
    const col = ctx.pos - line.from
    if (isInLatexComment(line.text, col)) return null

    const m = ctx.matchBefore(/(?:^|\s)\/[a-zA-Z]*$/)
    if (!m) return null
    const slashRel = m.text.lastIndexOf('/')
    if (slashRel === -1) return null
    const slashFrom = m.from + slashRel
    if (slashFrom > line.from && line.text[slashFrom - line.from - 1] === '\\') return null

    const locale = getLocale()
    const typed = m.text.slice(slashRel).toLowerCase()

    const defs: Array<{ label: string; detail: string; run: (view: EditorView, from: number) => void }> = [
      {
        label: '/rewrite',
        detail: tr('改写当前段（AI 提案）', 'Rewrite current paragraph (AI proposal)', locale),
        run(view, from) {
          const doc = view.state.doc.toString()
          const range = currentParagraphRange(doc, from)
          const text = doc.slice(range.from, range.to).trim()
          if (!text) return
          handlers.onRewriteParagraph({ from: range.from, to: range.to, text: doc.slice(range.from, range.to) })
        },
      },
      {
        label: '/write',
        detail: tr('续写/起草正文（AI 写作提案）', 'Continue / draft prose (AI writing proposal)', locale),
        run(_view, from) {
          handlers.onWriteDraft(from)
        },
      },
      {
        label: '/cite',
        detail: tr('打开项目文献库插入引用', 'Open project library to cite', locale),
        run() {
          handlers.onCite()
        },
      },
      {
        label: '/table',
        detail: tr('打开三线表生成器', 'Open booktabs table generator', locale),
        run() {
          handlers.onTable()
        },
      },
      {
        label: '/math',
        detail: tr('插入常用公式环境模板', 'Insert equation environment template', locale),
        run(view, from) {
          view.dispatch({
            changes: { from, to: from, insert: MATH_TEMPLATE },
            selection: EditorSelection.cursor(from + MATH_CURSOR_OFFSET),
            scrollIntoView: true,
          })
        },
      },
      {
        label: '/fix',
        detail: tr('定位最近编译报错并生成修复提案', 'Locate latest build error & propose fix', locale),
        run() {
          handlers.onFixLatestError()
        },
      },
    ]

    const options: Completion[] = defs
      .filter((d) => d.label.startsWith(typed))
      .map((d) => ({
        label: d.label,
        detail: d.detail,
        type: 'keyword',
        boost: 99,
        apply(view: EditorView, _completion: Completion, from: number, to: number) {
          view.dispatch({ changes: { from, to, insert: '' }, selection: EditorSelection.cursor(from) })
          d.run(view, from)
        },
      }))

    if (!options.length) return null
    return {
      from: slashFrom,
      options,
      validFor: /^\/[a-zA-Z]*$/,
    }
  }
}
