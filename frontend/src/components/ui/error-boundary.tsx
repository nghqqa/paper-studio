import { Component, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'

interface State {
  error: Error | null
}

interface Props {
  children: ReactNode
}

interface PanelProps extends Props {
  /** 兜底区 aria-label / 测试锚（如「AI 面板」） */
  label: string
  /** 可选「关闭面板」出口（伴随栏 closeCompanion / 移动 Tab 回编辑等）；缺省只有重试 */
  onClose?: () => void
}

function AppErrorFallback({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { tr } = useI18n()
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-app px-6 text-center" role="alert" data-testid="app-error-boundary">
      <TriangleAlert className="size-12 text-fg-muted" aria-hidden data-testid="app-error-illustration" />
      <h1 className="text-base font-medium text-fg">{tr('界面出现异常', 'Something went wrong')}</h1>
      <p className="max-w-md text-sm leading-6 text-fg-muted">
        {error.message || tr('未知错误', 'Unknown error')}
        {tr('。可以重试，或返回项目列表重新打开。重新加载前，请保存仍可编辑的内容。', '. You can retry or return to the paper list. Save any editable content before reloading.')}
      </p>
      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={onRetry} data-testid="app-error-retry">
          {tr('重试', 'Retry')}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            window.location.hash = '#/'
            onRetry()
          }}
          data-testid="app-error-dashboard"
        >
          {tr('回面板', 'Back to Papers')}
        </Button>
        <Button variant="soft" onClick={() => window.location.reload()} data-testid="app-error-reload">
          {tr('刷新页面', 'Reload Page')}
        </Button>
      </div>
    </div>
  )
}

function PanelErrorFallback({ label, error, onRetry, onClose }: { label: string; error: Error; onRetry: () => void; onClose?: () => void }) {
  const { tr } = useI18n()
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 px-4 py-6 text-center" role="alert" data-testid="panel-error-boundary">
      <TriangleAlert className="size-6 text-danger-fg" strokeWidth={1.5} aria-hidden />
      <p className="text-sm text-fg-muted">{tr(`${label}出现异常`, `${label} encountered an error`)}</p>
      {error.message && <p className="max-w-xs truncate text-xs text-fg-subtle" title={error.message}>{error.message}</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="secondary" onClick={onRetry} data-testid="panel-error-retry">
          {tr('重试', 'Retry')}
        </Button>
        {onClose && (
          <Button size="sm" variant="soft" onClick={onClose} data-testid="panel-error-close">
            {tr('关闭面板', 'Close Panel')}
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * 应用级错误边界（R22）：子树渲染崩溃不再白屏——换成中文兜底页，可刷新重试 / 回面板。
 * 也接住 lazy chunk 加载失败（部署后旧 chunk 404 → `Failed to fetch dynamically imported module`）。
 * 挂在 App 壳层：边界本身不依赖 store/router，崩溃路径尽量薄。
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    // 边界自己就全量落 console——不引日志设施，崩溃路径少一个依赖点
    console.error('[AppErrorBoundary]', error, info.componentStack)
  }

  private retry = () => {
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return <AppErrorFallback error={error} onRetry={this.retry} />
  }
}

/**
 * 面板级错误边界：伴随栏/移动 Tab 内的功能单元渲染崩溃只死该单元——紧凑兜底（重试 / 关闭面板），
 * 不触发 AppErrorBoundary 的整屏兜底页。挂在面板单元调用点，边界本身不读 store。
 */
export class PanelErrorBoundary extends Component<PanelProps, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('[PanelErrorBoundary]', this.props.label, error, info.componentStack)
  }

  private retry = () => {
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const { label, onClose } = this.props
    return <PanelErrorFallback label={label} error={error} onRetry={this.retry} onClose={onClose} />
  }
}
