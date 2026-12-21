import { Suspense, lazy } from 'react'
import { CollabDrawer } from '@/components/collab-center'
import { useI18n } from '@/lib/i18n'
import { useStudio } from '@/store'
import { Toasts } from './Toasts'

const LatexWorkbench = lazy(() => import('@/components/latex/LatexWorkbench').then((m) => ({ default: m.LatexWorkbench })))
const WordWorkbench = lazy(() => import('@/components/word/WordWorkbench').then((m) => ({ default: m.WordWorkbench })))
const MarkdownPaperWorkbench = lazy(() => import('@/components/paper/MarkdownPaperWorkbench').then((m) => ({ default: m.MarkdownPaperWorkbench })))

function PaperLoading({ text }: { text?: string }) {
  const { tr } = useI18n()
  return <div role="status" className="grid h-dvh place-items-center bg-app text-sm text-fg-muted">{text ?? tr('正在加载工作台…', 'Loading workbench…')}</div>
}

/**
 * 论文产品专属工作台外壳（PRODUCT=paper）：
 * 按 source_format 按需懒加载 LaTeX / Word / Markdown 工作台，
 * 不静态引入专利桌面/移动壳（Dockview / ProseMirror / Yjs / 槽位扩展）。
 */
export function PaperShell() {
  const { tr } = useI18n()
  const pid = useStudio((s) => s.pid)
  const project = useStudio((s) => s.project)
  const projectError = useStudio((s) => s.projectError)
  const projectLoading = useStudio((s) => s.projectLoading)
  const sourceFormat = useStudio((s) => s.project?.settings?.source_format)
  const docType = useStudio((s) => s.project?.settings?.document_type)

  if (pid && (projectLoading || (project != null && project.id !== pid)) && !projectError) {
    return (
      <>
        <PaperLoading text={tr('正在加载项目…', 'Loading paper…')} />
        <Toasts />
      </>
    )
  }
  if (pid && projectError && !projectLoading) {
    return (
      <>
        <div role="alert" className="grid min-h-dvh place-items-center bg-app px-4" data-testid="paper-project-error">
          <div className="max-w-md text-center">
            <p className="text-base font-semibold text-fg-strong">{tr('无法打开论文项目', 'Unable to open paper project')}</p>
            <p className="mt-2 text-sm text-fg-muted">{projectError}</p>
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                className="rounded-md bg-brand px-3 py-1.5 text-sm text-fg-on-brand hover:opacity-90"
                onClick={() => void useStudio.getState().openProject(pid)}
              >
                {tr('重试', 'Retry')}
              </button>
              <a href="#/" className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-hover">
                {tr('返回项目列表', 'Back to Papers')}
              </a>
            </div>
          </div>
        </div>
        <Toasts />
      </>
    )
  }
  if (!pid || projectLoading || !docType) {
    return (
      <>
        <PaperLoading text={tr('正在加载论文项目…', 'Loading paper project…')} />
        <Toasts />
      </>
    )
  }
  if (pid && sourceFormat !== 'latex' && docType === 'patent') {
    return (
      <>
        <div role="alert" className="grid min-h-dvh place-items-center bg-app px-4" data-testid="patent-project-unavailable">
          <div className="max-w-md text-center">
            <p className="text-base font-semibold text-fg-strong">{tr('此项目暂不支持在论文工作区打开', 'This project cannot be opened in Paper Studio')}</p>
            <p className="mt-2 text-sm text-fg-muted">
              {tr('请返回项目列表选择 Word 或 LaTeX 论文。需要迁移其他格式时，请联系管理员。', 'Please return to the paper list to open a Word or LaTeX paper. Contact your administrator to migrate other formats.')}
            </p>
            <a href="#/" className="mt-4 inline-block rounded-md border border-border px-3 py-1.5 text-sm hover:bg-hover">
              {tr('返回项目列表', 'Back to Papers')}
            </a>
          </div>
        </div>
        <Toasts />
      </>
    )
  }

  const workbench =
    sourceFormat === 'latex' ? (
      <LatexWorkbench key={pid} pid={pid} />
    ) : sourceFormat === 'docx' ? (
      <WordWorkbench key={pid} pid={pid} />
    ) : (
      <MarkdownPaperWorkbench key={pid} pid={pid} />
    )

  return (
    <Suspense fallback={<PaperLoading />}>
      {workbench}
      <CollabDrawer />
      <Toasts />
    </Suspense>
  )
}
