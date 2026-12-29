import { EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { ySyncAnnotation } from 'y-codemirror.next'
import type { CreateHumanProposalInput } from '@/lib/api/paperProposals'

export interface SuggestionDraft {
  file: string
  from: number
  to: number
  originalText: string
  initialText: string
  contextBefore: string
  contextAfter: string
  insert: boolean
}

/**
 * 将一次 CodeMirror 文档变更提取为结构化人工建议提案负载（origin='human'）。
 * - 绝不直接改写正式正文；
 * - 保留前后 ≤400 字符语境与字符 offset，供行内 Inline Diff 精确锚定。
 */
export function buildHumanSuggestionPayload({
  docText,
  from,
  to,
  insertedText,
  file,
  baseSha = '',
  rationale,
}: {
  docText: string
  from: number
  to: number
  insertedText: string
  file: string
  baseSha?: string
  rationale?: string
}): CreateHumanProposalInput | null {
  const safeFrom = Math.max(0, Math.min(from, docText.length))
  const safeTo = Math.max(safeFrom, Math.min(to, docText.length))
  const originalText = docText.slice(safeFrom, safeTo)
  if (!originalText && !insertedText) return null
  if (originalText === insertedText) return null

  const contextBefore = docText.slice(Math.max(0, safeFrom - 400), safeFrom)
  const contextAfter = docText.slice(safeTo, Math.min(docText.length, safeTo + 400))
  const isInsert = originalText.length === 0 && insertedText.length > 0

  return {
    mode: 'latex',
    file,
    base_sha: baseSha,
    original_text: originalText,
    suggested_text: insertedText,
    offset: safeFrom,
    context_before: contextBefore,
    context_after: contextAfter,
    insert: isInsert,
    ...(rationale ? { rationale } : {}),
  }
}

/**
 * CodeMirror 6 「建议模式（Track Changes）」拦截扩展：
 * - 忽略未上屏的中文 IME 组合中间事务（`input.type.compose`），避免碎片化垃圾请求；
 * - 一步成单操作（粘贴 `input.paste`、非空选区 `delete`）直接调用 `onSuggest` 生成 1 条完整提案；
 * - 键盘键入 / 光标单字删除：拦截正文修改并回调 `onOpenDraft` 打开行内整句草稿输入框，
 *   支持完整中文 IME 连续输入，按 Enter 一次性提交 1 条完整建议，Esc 取消不发请求。
 */
export function createTrackChangesExtension({
  isActive,
  getFile,
  onSuggest,
  onOpenDraft,
}: {
  isActive: () => boolean
  getFile: () => string | null
  onSuggest: (payload: CreateHumanProposalInput) => void
  onOpenDraft?: (draft: SuggestionDraft) => void
}): Extension {
  return [
    Prec.highest(
      EditorState.transactionFilter.of((tr) => {
        if (!isActive() || !tr.docChanged) return tr
        // 放行 Yjs 远端协同同步事务
        if (tr.annotation(ySyncAnnotation) !== undefined) return tr

        const isUser =
          tr.isUserEvent('input') ||
          tr.isUserEvent('delete') ||
          tr.isUserEvent('undo') ||
          tr.isUserEvent('redo') ||
          tr.isUserEvent('move')
        if (!isUser) return tr

        // 忽略未上屏的中文 IME 组合中间事务
        if (tr.isUserEvent('input.type.compose')) {
          return []
        }

        const file = getFile()
        if (!file) return []

        const docText = tr.startState.doc.toString()
        const isPaste = tr.isUserEvent('input.paste')
        const isDelete = tr.isUserEvent('delete')
        const hadNonEmptySelection = tr.startState.selection.ranges.some((r) => !r.empty)

        // 一步成单：粘贴 或 选区非空时按退格/删除整段
        if (isPaste || (isDelete && hadNonEmptySelection)) {
          tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            const payload = buildHumanSuggestionPayload({
              docText,
              from: fromA,
              to: toA,
              insertedText: inserted.toString(),
              file,
            })
            if (payload) onSuggest(payload)
          })
          return []
        }

        // 键盘键入 / 光标单字删除：拦截并唤起整句草稿输入条（若未注入 onOpenDraft 则回退直发）
        if (onOpenDraft) {
          let captured: SuggestionDraft | null = null
          tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            if (captured) return
            const safeFrom = Math.max(0, Math.min(fromA, docText.length))
            const safeTo = Math.max(safeFrom, Math.min(toA, docText.length))
            const originalText = docText.slice(safeFrom, safeTo)
            const insertedText = inserted.toString()
            if (!originalText && !insertedText) return
            captured = {
              file,
              from: safeFrom,
              to: safeTo,
              originalText,
              // 删除为 ''，替换/插入为新键入内容 insertedText
              initialText: isDelete ? '' : insertedText,
              contextBefore: docText.slice(Math.max(0, safeFrom - 400), safeFrom),
              contextAfter: docText.slice(safeTo, Math.min(docText.length, safeTo + 400)),
              insert: originalText.length === 0 && insertedText.length > 0,
            }
          })
          if (captured) onOpenDraft(captured)
          return []
        }

        tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          const payload = buildHumanSuggestionPayload({
            docText,
            from: fromA,
            to: toA,
            insertedText: inserted.toString(),
            file,
          })
          if (payload) onSuggest(payload)
        })
        return []
      }),
    ),
    EditorView.domEventHandlers({
      compositionstart(event, view) {
        if (!isActive() || !onOpenDraft) return false
        const file = getFile()
        if (!file) return false
        const docText = view.state.doc.toString()
        const sel = view.state.selection.main
        const safeFrom = Math.max(0, Math.min(sel.from, docText.length))
        const safeTo = Math.max(safeFrom, Math.min(sel.to, docText.length))
        const originalText = docText.slice(safeFrom, safeTo)
        event.preventDefault()
        // 失焦正文以中止编辑器内 IME 组合态，交由独立草稿输入框承接中文输入
        view.contentDOM.blur()
        onOpenDraft({
          file,
          from: safeFrom,
          to: safeTo,
          originalText,
          initialText: '',
          contextBefore: docText.slice(Math.max(0, safeFrom - 400), safeFrom),
          contextAfter: docText.slice(safeTo, Math.min(docText.length, safeTo + 400)),
          insert: originalText.length === 0,
        })
        return true
      },
    }),
  ]
}
