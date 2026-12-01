import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { hotkeyLabel, type HotkeyAction } from '@/lib/hotkeys'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'

interface Row {
  action: HotkeyAction
  zh: string
  en: string
}

const GENERAL: Row[] = [
  { action: 'palette', zh: '命令面板（跳项目 / 页面 / 动作）', en: 'Command palette (jump to papers / pages / actions)' },
  { action: 'save', zh: '保存', en: 'Save' },
  { action: 'find', zh: '查找', en: 'Find' },
  { action: 'escape', zh: '关闭菜单 / 对话框', en: 'Close menu / dialog' },
  { action: 'help', zh: '本快捷键列表', en: 'Show shortcuts' },
]

function Rows({ rows }: { rows: Row[] }) {
  const { tr } = useI18n()
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(({ action, zh, en }) => (
        <div key={action} className="contents">
          <dt>
            <kbd className="inline-block min-w-[4.5rem] rounded-sm border bg-sunken px-1.5 py-0.5 text-center font-mono text-xs text-fg">
              {hotkeyLabel(action)}
            </kbd>
          </dt>
          <dd className="self-center text-fg-muted">{tr(zh, en)}</dd>
        </div>
      ))}
    </dl>
  )
}

export function ShortcutsDialog() {
  const { tr } = useI18n()
  const open = useStudio((s) => s.dialog === 'shortcuts')
  const closeDialog = useStudio((s) => s.closeDialog)
  const openDialog = useStudio((s) => s.openDialog)
  return (
    <Dialog open={open} onOpenChange={(v) => (v ? openDialog('shortcuts') : closeDialog())}>
      <DialogContent data-slot="ShortcutsDialog" data-testid="shortcuts-dialog" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{tr('快捷键', 'Keyboard Shortcuts')}</DialogTitle>
          <DialogDescription>
            {tr('全局生效（编辑器内外一致）。macOS 上 Ctrl 读作 ⌘。', 'Global across the workspace. On macOS, Ctrl maps to ⌘.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 text-sm text-fg-muted" data-testid="paper-shortcuts">
          <Rows rows={GENERAL} />
          <p>
            {tr(
              'Word 公式：在文档中按 Alt+=；输入公式并在末尾添加 #(2)，回车后生成居中公式与右侧编号。',
              'Word Equations: Press Alt+= in the document; enter an equation ending with #(2) and press Enter for a centered numbered equation.',
            )}
          </p>
          <p>
            {tr(
              'LaTeX：在源码中编辑公式，保存后通过「编译」查看 PDF。编辑器内的快捷键以当前写作模式为准。',
              'LaTeX: Edit equations in source and click Compile after saving to preview the PDF. Editor shortcuts follow the active writing mode.',
            )}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
