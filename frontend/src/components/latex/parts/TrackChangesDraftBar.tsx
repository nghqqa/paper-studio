import { type FormEvent, useEffect, useRef, useState } from 'react'
import { FilePenLine, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import type { SuggestionDraft } from '../latexTrackChanges'

/**
 * 建议模式（Track Changes）键盘输入草稿条：
 * - 完整支持中文 IME 组合输入（isComposing 期间按 Enter 绝不误提交）；
 * - 按 Enter（或在输入建议后点「提交建议」）一次性创建 1 条完整的 origin='human' 结构化提案；
 * - 按 Esc 或点「取消」直接丢弃，不发送任何请求。
 */
export function TrackChangesDraftBar({
  draft,
  busy = false,
  onSubmit,
  onCancel,
}: {
  draft: SuggestionDraft
  busy?: boolean
  onSubmit: (suggestedText: string, rationale: string) => void
  onCancel: () => void
}) {
  const { tr } = useI18n()
  const [text, setText] = useState(draft.initialText)
  const [rationale, setRationale] = useState('')
  const [composing, setComposing] = useState(false)
  const composingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setText(draft.initialText)
    setRationale('')
    const el = inputRef.current
    if (el) {
      el.focus()
      const end = el.value.length
      try {
        el.setSelectionRange(end, end)
      } catch {
        /* ignore */
      }
    }
  }, [draft])

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    if (busy || composingRef.current || composing) return
    if (!draft.originalText && !text) return
    if (draft.originalText === text) {
      onCancel()
      return
    }
    onSubmit(text, rationale.trim())
  }

  return (
    <form
      onSubmit={submit}
      role="region"
      aria-label={tr('建议模式草稿输入', 'Suggesting mode draft input')}
      data-testid="track-changes-draft-bar"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-primary/30 bg-info-bg px-2.5 py-1.5 text-xs text-fg"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !composingRef.current && !composing) {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-info-fg">
        <FilePenLine aria-hidden className="size-3.5" />
        {draft.originalText
          ? tr('修订建议（替换选中内容）', 'Suggest replacement')
          : tr('插入建议', 'Suggest insertion')}
      </span>
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => {
          composingRef.current = true
          setComposing(true)
        }}
        onCompositionEnd={() => {
          composingRef.current = false
          setComposing(false)
        }}
        placeholder={
          draft.originalText
            ? tr('输入建议替换文本（留空表示建议删除，支持中文输入法）', 'Replacement text (empty to suggest deletion)')
            : tr('输入建议插入文本（支持中文输入法）', 'Text to suggest inserting')
        }
        data-testid="track-changes-draft-input"
        className="h-xs min-w-0 flex-1 basis-48 rounded border border-border-strong bg-app px-2 text-xs text-fg outline-none focus:border-primary"
      />
      <input
        type="text"
        value={rationale}
        onChange={(e) => setRationale(e.target.value)}
        onCompositionStart={() => {
          composingRef.current = true
          setComposing(true)
        }}
        onCompositionEnd={() => {
          composingRef.current = false
          setComposing(false)
        }}
        placeholder={tr('可选：批注理由', 'Optional rationale')}
        data-testid="track-changes-draft-rationale"
        className="h-xs w-44 max-w-full rounded border border-border bg-app px-2 text-xs text-fg outline-none focus:border-primary"
      />
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button
          type="submit"
          size="xs"
          disabled={busy || composing || (!draft.originalText && !text)}
          data-testid="track-changes-draft-submit"
        >
          {tr('提交建议', 'Submit')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onCancel}
          data-testid="track-changes-draft-cancel"
        >
          <X aria-hidden className="size-3.5" />
          {tr('取消', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}
