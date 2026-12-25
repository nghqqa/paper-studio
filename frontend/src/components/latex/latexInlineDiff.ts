import { Prec, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view'
import { type AnchorLike, isInsertAnchor, locateAnchor } from '@/components/paper/proposalApply'
import { computeDiff } from '@/components/paper/proposalDiff'
import { effectiveProtectionFlags } from '@/components/paper/proposal/protectionCheck'
import { type PaperProposal, proposalActionLabel, protectionLabel } from '@/lib/api/paperProposals'
import { getLocale, type Locale, tr } from '@/lib/i18n'

export interface InlineDiffCallbacks {
  onAccept: (proposal: PaperProposal, opts?: { confirmedProtection?: boolean }) => void
  onReject: (proposal: PaperProposal) => void
  onRefine: (proposal: PaperProposal, instruction: string) => void
  onFocus?: (proposalId: string) => void
  onCancelStream?: () => void
}

export interface InlineStreamingPreview {
  from: number
  to: number
  label: string
  preview: string
}

export interface InlineDiffPayload {
  proposals: PaperProposal[]
  activePath: string | null
  canEdit: boolean
  busy?: boolean
  focusedId?: string | null
}

interface InlineDiffUiState {
  confirmOpen: boolean
  rationaleOpen: boolean
  refineOpen: boolean
}

export interface LocatedInlineDiff {
  proposal: PaperProposal
  from: number
  to: number
  isInsert: boolean
  isDelete: boolean
  flags: string[]
}

export const setInlineDiffEffect = StateEffect.define<InlineDiffPayload>()
export const setInlineStreamingEffect = StateEffect.define<InlineStreamingPreview | null>()
export const setInlineFocusedEffect = StateEffect.define<string | null>()
export const setInlineDiffUiEffect = StateEffect.define<{
  proposalId: string
  patch: Partial<InlineDiffUiState>
}>()

interface InlineDiffFieldState {
  proposals: PaperProposal[]
  activePath: string | null
  canEdit: boolean
  busy: boolean
  focusedId: string | null
  streaming: InlineStreamingPreview | null
  ui: Record<string, InlineDiffUiState>
  located: LocatedInlineDiff[]
  decos: DecorationSet
}

function normPath(p: string | null | undefined): string {
  return (p ?? '').replace(/^\.\//, '')
}

function proposalToAnchor(p: PaperProposal): AnchorLike {
  return {
    file: p.anchor.file,
    base_sha: p.anchor.base_sha,
    offset: p.anchor.offset,
    original_text: p.anchor.original_text,
    context_before: p.anchor.context_before,
    context_after: p.anchor.context_after,
    insert: p.anchor.insert ?? (p.action === 'writing' && p.anchor.original_text === ''),
    paragraph_index: p.anchor.paragraph_index,
    paragraph_text: p.anchor.paragraph_text,
    inline_offset: p.anchor.inline_offset,
    inline_before: p.anchor.inline_before,
    inline_after: p.anchor.inline_after,
    project_id: p.project_id,
  }
}

/**
 * 计算当前文档内可唯一锚定的 pending 提案。
 * - 原文漂移 / 多处歧义 / 缺锚点的提案一律跳过，优雅降级回右侧 ProposalPanel，绝不强行误替换。
 * - 重叠区段优先保留当前聚焦提案（否则保留先出现者），防止 Decoration 区间错乱。
 */
export function locateInlineDiffs(
  docText: string,
  proposals: PaperProposal[],
  activePath: string | null,
  focusedId: string | null,
): LocatedInlineDiff[] {
  const target = normPath(activePath)
  if (!target) return []
  const candidates: LocatedInlineDiff[] = []
  for (const p of proposals) {
    if (p.status !== 'pending') continue
    if (normPath(p.anchor.file) !== target) continue
    if (!p.suggested_text && !p.anchor.original_text) continue
    const anchor = proposalToAnchor(p)
    const loc = locateAnchor(docText, anchor)
    if (!loc.ok) continue
    const flags = effectiveProtectionFlags(p, p.suggested_text)
    const isInsert = isInsertAnchor(anchor) || (loc.start === loc.end && Boolean(p.suggested_text))
    const isDelete = !isInsert && p.suggested_text === ''
    candidates.push({
      proposal: p,
      from: loc.start,
      to: loc.end,
      isInsert,
      isDelete,
      flags,
    })
  }
  if (candidates.length <= 1) return candidates
  // 若有重叠，优先保留 focusedId，再按文档起点排序
  const prioritized = [...candidates].sort((a, b) => {
    const af = a.proposal.proposal_id === focusedId ? 0 : 1
    const bf = b.proposal.proposal_id === focusedId ? 0 : 1
    if (af !== bf) return af - bf
    return a.from - b.from || a.to - b.to
  })
  const accepted: LocatedInlineDiff[] = []
  for (const item of prioritized) {
    const overlaps = accepted.some((k) => {
      if (item.isInsert && k.isInsert) return item.from === k.from
      if (item.isInsert) return item.from > k.from && item.from < k.to
      if (k.isInsert) return k.from > item.from && k.from < item.to
      return item.from < k.to && item.to > k.from
    })
    if (!overlaps) accepted.push(item)
  }
  accepted.sort((a, b) => a.from - b.from || a.to - b.to)
  return accepted
}

function makeButton(
  label: string,
  className: string,
  testId: string,
  onClick: () => void,
  opts?: { disabled?: boolean; title?: string },
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = className
  btn.textContent = label
  btn.setAttribute('data-testid', testId)
  if (opts?.disabled) btn.disabled = true
  if (opts?.title) btn.title = opts.title
  btn.addEventListener('mousedown', (e) => {
    // 防止点击动作条抢走编辑区焦点或触发选区折叠
    if (!btn.classList.contains('cm-inline-diff-keep-focus')) e.preventDefault()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClick()
  })
  return btn
}

class InlineDiffWidget extends WidgetType {
  readonly item: LocatedInlineDiff
  readonly focused: boolean
  readonly canEdit: boolean
  readonly busy: boolean
  readonly ui: InlineDiffUiState
  readonly callbacks: InlineDiffCallbacks
  readonly locale: Locale

  constructor(
    item: LocatedInlineDiff,
    focused: boolean,
    canEdit: boolean,
    busy: boolean,
    ui: InlineDiffUiState,
    callbacks: InlineDiffCallbacks,
    locale: Locale,
  ) {
    super()
    this.item = item
    this.focused = focused
    this.canEdit = canEdit
    this.busy = busy
    this.ui = ui
    this.callbacks = callbacks
    this.locale = locale
  }

  eq(other: InlineDiffWidget): boolean {
    return (
      this.item.proposal.proposal_id === other.item.proposal.proposal_id &&
      this.item.proposal.suggested_text === other.item.proposal.suggested_text &&
      this.item.proposal.rationale === other.item.proposal.rationale &&
      this.item.flags.join(',') === other.item.flags.join(',') &&
      this.focused === other.focused &&
      this.canEdit === other.canEdit &&
      this.busy === other.busy &&
      this.ui.confirmOpen === other.ui.confirmOpen &&
      this.ui.rationaleOpen === other.ui.rationaleOpen &&
      this.ui.refineOpen === other.ui.refineOpen &&
      this.locale === other.locale
    )
  }

  ignoreEvent(): boolean {
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const p = this.item.proposal
    const id = p.proposal_id
    const loc = this.locale
    const hasFlags = this.item.flags.length > 0

    const root = document.createElement('div')
    root.className = `cm-inline-diff-widget${this.focused ? ' is-focused' : ''}`
    root.setAttribute('data-testid', `inline-diff-widget-${id}`)
    root.setAttribute('data-proposal-id', id)
    root.setAttribute('role', 'region')
    root.setAttribute('aria-label', tr('AI 修改提案行内对比', 'AI proposal inline diff', loc))
    root.addEventListener('click', () => this.callbacks.onFocus?.(id))

    // 1. 建议新增/删除文本区（浅绿底；纯删除显示柔和语义提示条）
    const insBox = document.createElement('div')
    if (this.item.isDelete) {
      insBox.className = 'cm-inline-diff-del-box'
      insBox.setAttribute('data-testid', `inline-diff-del-hint-${id}`)
      insBox.textContent = tr('建议删除选中内容', 'Suggested deletion', loc)
    } else {
      insBox.className = 'cm-inline-diff-ins-box'
      insBox.setAttribute('data-testid', `inline-diff-ins-${id}`)
      if (this.item.isInsert) {
        insBox.textContent = p.suggested_text
      } else {
        const parts = computeDiff(p.anchor.original_text, p.suggested_text)
        for (const part of parts) {
          if (part.type === 'del') continue
          const span = document.createElement('span')
          if (part.type === 'add') span.className = 'cm-inline-diff-ins-tok'
          span.textContent = part.text
          insBox.appendChild(span)
        }
      }
    }
    root.appendChild(insBox)

    // 2. 轻量动作条
    const bar = document.createElement('div')
    bar.className = 'cm-inline-diff-bar'
    bar.setAttribute('data-testid', `inline-diff-bar-${id}`)

    const isHuman = p.origin === 'human'
    const isMcp = p.origin === 'mcp'
    const tag = document.createElement('span')
    tag.className = `cm-inline-diff-tag${isHuman ? ' is-human' : ''}`
    if (isHuman) {
      tag.textContent = tr(
        `人工建议${p.created_by ? ` · ${p.created_by}` : ''}`,
        `Suggested${p.created_by ? ` · ${p.created_by}` : ''}`,
        loc,
      )
    } else if (isMcp) {
      tag.textContent = `MCP · ${proposalActionLabel(p.action, loc)}`
    } else {
      tag.textContent = proposalActionLabel(p.action, loc)
    }
    bar.appendChild(tag)

    if (hasFlags) {
      const flagText = this.item.flags.map((f) => protectionLabel(f, loc)).join(tr('、', ', ', loc))
      const warn = document.createElement('span')
      warn.className = 'cm-inline-diff-warn-badge'
      warn.setAttribute('data-testid', `inline-diff-warn-${id}`)
      warn.textContent = tr(`⚠ 保护提醒：${flagText}`, `⚠ Protected: ${flagText}`, loc)
      bar.appendChild(warn)
    }

    const actions = document.createElement('div')
    actions.className = 'cm-inline-diff-actions'

    if (this.canEdit) {
      actions.appendChild(
        makeButton(
          tr('✓ 采纳 (Tab / Alt+Y)', '✓ Accept (Tab / Alt+Y)', loc),
          'cm-inline-diff-btn cm-inline-diff-btn-accept',
          `inline-diff-accept-${id}`,
          () => {
            if (hasFlags) {
              view.dispatch({
                effects: [
                  setInlineFocusedEffect.of(id),
                  setInlineDiffUiEffect.of({ proposalId: id, patch: { confirmOpen: true } }),
                ],
              })
              return
            }
            this.callbacks.onAccept(p)
          },
          { disabled: this.busy, title: tr('采纳此提案并记录 AI 台账', 'Accept proposal and record in AI ledger', loc) },
        ),
      )

      actions.appendChild(
        makeButton(
          tr('✕ 拒绝 (Alt+N)', '✕ Reject (Alt+N)', loc),
          'cm-inline-diff-btn',
          `inline-diff-reject-${id}`,
          () => this.callbacks.onReject(p),
          { disabled: this.busy },
        ),
      )

      actions.appendChild(
        makeButton(
          tr('微调', 'Refine', loc),
          `cm-inline-diff-btn${this.ui.refineOpen ? ' is-active' : ''}`,
          `inline-diff-refine-${id}`,
          () => {
            view.dispatch({
              effects: [
                setInlineFocusedEffect.of(id),
                setInlineDiffUiEffect.of({ proposalId: id, patch: { refineOpen: !this.ui.refineOpen } }),
              ],
            })
          },
          { disabled: this.busy },
        ),
      )
    }

    if (p.rationale) {
      actions.appendChild(
        makeButton(
          tr('理由', 'Rationale', loc),
          `cm-inline-diff-btn${this.ui.rationaleOpen ? ' is-active' : ''}`,
          `inline-diff-rationale-btn-${id}`,
          () => {
            view.dispatch({
              effects: setInlineDiffUiEffect.of({ proposalId: id, patch: { rationaleOpen: !this.ui.rationaleOpen } }),
            })
          },
        ),
      )
    }

    bar.appendChild(actions)
    root.appendChild(bar)

    // 3. 保护标记二次确认条（绝不未经确认直接落盘）
    if (hasFlags && this.ui.confirmOpen && this.canEdit) {
      const flagText = this.item.flags.map((f) => protectionLabel(f, loc)).join(tr('、', ', ', loc))
      const confirm = document.createElement('div')
      confirm.className = 'cm-inline-diff-confirm'
      confirm.setAttribute('role', 'alert')
      confirm.setAttribute('data-testid', `inline-diff-confirm-${id}`)

      const msg = document.createElement('span')
      msg.className = 'cm-inline-diff-confirm-msg'
      msg.textContent = tr(
        `检测到「${flagText}」，请核对数值/公式/引用无误后确认采纳：`,
        `Detected ${flagText}. Verify numbers/equations/citations before confirming:`,
        loc,
      )
      confirm.appendChild(msg)

      confirm.appendChild(
        makeButton(
          tr('确认并采纳', 'Confirm & Apply', loc),
          'cm-inline-diff-btn cm-inline-diff-btn-warn-confirm',
          `inline-diff-confirm-apply-${id}`,
          () => {
            view.dispatch({
              effects: setInlineDiffUiEffect.of({ proposalId: id, patch: { confirmOpen: false } }),
            })
            this.callbacks.onAccept(p, { confirmedProtection: true })
          },
          { disabled: this.busy },
        ),
      )
      confirm.appendChild(
        makeButton(
          tr('取消', 'Cancel', loc),
          'cm-inline-diff-btn',
          `inline-diff-confirm-cancel-${id}`,
          () => {
            view.dispatch({
              effects: setInlineDiffUiEffect.of({ proposalId: id, patch: { confirmOpen: false } }),
            })
          },
        ),
      )
      root.appendChild(confirm)
    }

    // 4. 修改理由展开区
    if (this.ui.rationaleOpen && p.rationale) {
      const rat = document.createElement('div')
      rat.className = 'cm-inline-diff-rationale'
      rat.setAttribute('data-testid', `inline-diff-rationale-${id}`)
      rat.textContent = `${tr('理由：', 'Rationale: ', loc)}${p.rationale}`
      root.appendChild(rat)
    }

    // 5. 微调输入框
    if (this.ui.refineOpen && this.canEdit) {
      const wrap = document.createElement('form')
      wrap.className = 'cm-inline-diff-refine'
      wrap.setAttribute('data-testid', `inline-diff-refine-form-${id}`)

      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'cm-inline-diff-refine-input cm-inline-diff-keep-focus'
      input.placeholder = tr('输入微调要求后回车（如：再简洁 20%）', 'Refine instruction, press Enter (e.g. 20% shorter)', loc)
      input.setAttribute('data-testid', `inline-diff-refine-input-${id}`)
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          view.dispatch({
            effects: setInlineDiffUiEffect.of({ proposalId: id, patch: { refineOpen: false } }),
          })
          view.focus()
        }
      })

      const submitBtn = document.createElement('button')
      submitBtn.type = 'submit'
      submitBtn.className = 'cm-inline-diff-btn cm-inline-diff-btn-accept cm-inline-diff-keep-focus'
      submitBtn.textContent = tr('生成新版', 'Regenerate', loc)
      submitBtn.disabled = this.busy

      wrap.addEventListener('submit', (e) => {
        e.preventDefault()
        const inst = input.value.trim()
        if (!inst || this.busy) return
        view.dispatch({
          effects: setInlineDiffUiEffect.of({ proposalId: id, patch: { refineOpen: false } }),
        })
        this.callbacks.onRefine(p, inst)
        view.focus()
      })

      wrap.appendChild(input)
      wrap.appendChild(submitBtn)
      root.appendChild(wrap)
      queueMicrotask(() => input.focus())
    }

    return root
  }
}

class StreamingPreviewWidget extends WidgetType {
  readonly data: InlineStreamingPreview
  readonly onCancel: (() => void) | undefined
  readonly locale: Locale

  constructor(
    data: InlineStreamingPreview,
    onCancel: (() => void) | undefined,
    locale: Locale,
  ) {
    super()
    this.data = data
    this.onCancel = onCancel
    this.locale = locale
  }

  eq(other: StreamingPreviewWidget): boolean {
    return (
      this.data.label === other.data.label &&
      this.data.preview === other.data.preview &&
      this.data.from === other.data.from &&
      this.data.to === other.data.to &&
      this.locale === other.locale
    )
  }

  ignoreEvent(): boolean {
    return true
  }

  toDOM(): HTMLElement {
    const loc = this.locale
    const root = document.createElement('div')
    root.className = 'cm-inline-stream-widget'
    root.setAttribute('role', 'status')
    root.setAttribute('data-testid', 'inline-stream-widget')

    const head = document.createElement('div')
    head.className = 'cm-inline-stream-head'
    const label = document.createElement('span')
    label.className = 'cm-inline-stream-label'
    label.textContent = tr(`AI 正在流式生成（${this.data.label}）…`, `AI streaming (${this.data.label})…`, loc)
    head.appendChild(label)

    if (this.onCancel) {
      head.appendChild(
        makeButton(
          tr('停止', 'Stop', loc),
          'cm-inline-diff-btn',
          'inline-stream-stop',
          () => this.onCancel?.(),
        ),
      )
    }
    root.appendChild(head)

    const body = document.createElement('div')
    body.className = 'cm-inline-stream-body'
    body.textContent = this.data.preview || tr('正在组织学术表述…', 'Drafting academic phrasing…', loc)
    root.appendChild(body)

    return root
  }
}

function buildDecorations(
  docLen: number,
  located: LocatedInlineDiff[],
  focusedId: string | null,
  canEdit: boolean,
  busy: boolean,
  uiMap: Record<string, InlineDiffUiState>,
  streaming: InlineStreamingPreview | null,
  callbacks: InlineDiffCallbacks,
): DecorationSet {
  const locale = getLocale()
  const ranges: Range<Decoration>[] = []

  for (const item of located) {
    const id = item.proposal.proposal_id
    const focused = id === focusedId
    if (!item.isInsert && item.from < item.to && item.to <= docLen) {
      ranges.push(
        Decoration.mark({
          class: `cm-inline-diff-del${focused ? ' is-focused' : ''}`,
          attributes: { 'data-proposal-id': id, 'data-testid': `inline-diff-del-${id}` },
        }).range(item.from, item.to),
      )
    }
    const pos = Math.min(Math.max(0, item.to), docLen)
    const ui = uiMap[id] ?? { confirmOpen: false, rationaleOpen: false, refineOpen: false }
    ranges.push(
      Decoration.widget({
        widget: new InlineDiffWidget(item, focused, canEdit, busy, ui, callbacks, locale),
        side: 1,
        block: true,
      }).range(pos),
    )
  }

  if (streaming) {
    const pos = Math.min(Math.max(0, streaming.to), docLen)
    ranges.push(
      Decoration.widget({
        widget: new StreamingPreviewWidget(streaming, callbacks.onCancelStream, locale),
        side: 1,
        block: true,
      }).range(pos),
    )
  }

  return Decoration.set(ranges, true)
}

function pickTargetInlineDiff(view: EditorView, state: InlineDiffFieldState, requireInsideForTab: boolean): LocatedInlineDiff | null {
  if (!state.located.length) return null
  const sel = view.state.selection.main
  if (requireInsideForTab) {
    const inside = state.located.find((it) => sel.from >= it.from && sel.to <= it.to)
    if (inside) return inside
    if (state.focusedId) {
      const foc = state.located.find((it) => it.proposal.proposal_id === state.focusedId)
      if (foc && Math.abs(sel.head - foc.from) <= 4 && sel.from === sel.to) return foc
    }
    return null
  }
  if (state.focusedId) {
    const foc = state.located.find((it) => it.proposal.proposal_id === state.focusedId)
    if (foc) return foc
  }
  const inside = state.located.find((it) => sel.head >= it.from && sel.head <= it.to)
  return inside ?? state.located[0] ?? null
}

/** 创建行内 Inline Diff + 流式预览扩展（含 Tab / Alt+Y / Alt+N 快捷键）。 */
export function createInlineDiffExtension(callbacks: InlineDiffCallbacks) {
  const field = StateField.define<InlineDiffFieldState>({
    create() {
      return {
        proposals: [],
        activePath: null,
        canEdit: false,
        busy: false,
        focusedId: null,
        streaming: null,
        ui: {},
        located: [],
        decos: Decoration.none,
      }
    },
    update(val, trObj) {
      let dirty = false
      let { proposals, activePath, canEdit, busy, focusedId, streaming, ui } = val

      for (const eff of trObj.effects) {
        if (eff.is(setInlineDiffEffect)) {
          proposals = eff.value.proposals
          activePath = eff.value.activePath
          canEdit = eff.value.canEdit
          busy = Boolean(eff.value.busy)
          if (eff.value.focusedId !== undefined) focusedId = eff.value.focusedId
          dirty = true
        } else if (eff.is(setInlineStreamingEffect)) {
          streaming = eff.value
          dirty = true
        } else if (eff.is(setInlineFocusedEffect)) {
          focusedId = eff.value
          dirty = true
        } else if (eff.is(setInlineDiffUiEffect)) {
          const cur = ui[eff.value.proposalId] ?? { confirmOpen: false, rationaleOpen: false, refineOpen: false }
          ui = { ...ui, [eff.value.proposalId]: { ...cur, ...eff.value.patch } }
          dirty = true
        }
      }

      if (trObj.docChanged) {
        if (streaming) {
          streaming = {
            ...streaming,
            from: trObj.changes.mapPos(streaming.from, -1),
            to: trObj.changes.mapPos(streaming.to, 1),
          }
        }
        dirty = true
      }

      if (!dirty) return val

      const docText = trObj.state.doc.toString()
      const located = locateInlineDiffs(docText, proposals, activePath, focusedId)
      const decos = buildDecorations(docText.length, located, focusedId, canEdit, busy, ui, streaming, callbacks)
      return { proposals, activePath, canEdit, busy, focusedId, streaming, ui, located, decos }
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
  })

  const acceptHandler = (view: EditorView, requireInsideForTab: boolean): boolean => {
    const st = view.state.field(field, false)
    if (!st || !st.canEdit || st.busy) return false
    const target = pickTargetInlineDiff(view, st, requireInsideForTab)
    if (!target) return false
    if (target.flags.length > 0) {
      view.dispatch({
        effects: [
          setInlineFocusedEffect.of(target.proposal.proposal_id),
          setInlineDiffUiEffect.of({ proposalId: target.proposal.proposal_id, patch: { confirmOpen: true } }),
        ],
      })
      return true
    }
    callbacks.onAccept(target.proposal)
    return true
  }

  const rejectHandler = (view: EditorView): boolean => {
    const st = view.state.field(field, false)
    if (!st || !st.canEdit || st.busy) return false
    const target = pickTargetInlineDiff(view, st, false)
    if (!target) return false
    callbacks.onReject(target.proposal)
    return true
  }

  const keys = Prec.high(
    keymap.of([
      { key: 'Tab', run: (v) => acceptHandler(v, true) },
      { key: 'Alt-y', run: (v) => acceptHandler(v, false) },
      { key: 'Alt-n', run: (v) => rejectHandler(v) },
    ]),
  )

  return { field, extension: [field, keys] }
}

/** 滚动并高亮聚焦指定提案（供右侧 ProposalPanel 双向联动）。 */
export function focusInlineDiffInView(view: EditorView | null, proposal: PaperProposal): boolean {
  if (!view) return false
  const doc = view.state.doc.toString()
  const loc = locateAnchor(doc, proposalToAnchor(proposal))
  if (!loc.ok) return false
  view.dispatch({
    selection: { anchor: loc.start, head: loc.end },
    effects: setInlineFocusedEffect.of(proposal.proposal_id),
    scrollIntoView: true,
  })
  view.focus()
  return true
}
