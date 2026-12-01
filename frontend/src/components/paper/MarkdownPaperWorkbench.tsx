import { ArrowLeft, Share2 } from 'lucide-react'
import { LanguageToggle } from '@/components/shell/LanguageToggle'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'

/** Legacy Markdown workbench retirement shell in pure Paper Studio. */
export function MarkdownPaperWorkbench({ pid }: { pid: string }) {
  const { tr } = useI18n()
  const title = useStudio((s) => s.project?.title)
  const share = useStudio((s) => s.openCollabCenter)
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-app" data-testid="markdown-paper-workbench">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-2">
        <a href="#/" aria-label={tr('返回项目列表', 'Back to paper list')}><ArrowLeft className="size-4" /></a>
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{title || pid}</h1>
        <span className="text-xs text-fg-muted">{tr('Markdown 论文', 'Markdown Paper')}</span>
        <LanguageToggle />
        <Button size="sm" variant="outline" onClick={() => share('members')}><Share2 aria-hidden />{tr('协作', 'Collaborate')}</Button>
      </header>
      <main className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="max-w-md space-y-3 rounded-lg border border-border bg-panel p-6 text-center">
          <h2 className="text-base font-semibold text-fg-strong">{tr('旧版 Markdown 工作台已下线', 'Legacy Markdown Workbench Retired')}</h2>
          <p className="text-sm text-fg-muted">{tr('Paper Studio 已聚焦 Word 与 LaTeX 论文工作流，当前项目不再提供在线 Markdown 编辑与预览。', 'Paper Studio focuses on Word and LaTeX workflows; online Markdown editing and preview are no longer available for this project.')}</p>
          <Button asChild size="sm">
            <a href="#/">{tr('返回项目列表', 'Back to Paper List')}</a>
          </Button>
        </div>
      </main>
    </div>
  )
}
