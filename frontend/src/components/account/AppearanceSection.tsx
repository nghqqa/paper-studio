import { Monitor, Moon, Rows3, Rows4, Sun } from 'lucide-react'
import { Segmented, type SegmentedOption } from '@/components/ui/segmented'
import { useI18n } from '@/lib/i18n'
import { useStudio, type Density, type Theme } from '@/store'

/**
 * 账户 → 外观：主题 / 密度 Segmented（md 档；375 也是 md，命中区由原语 touchHit 补到 44，项等宽铺满）。即时生效并持久化在本机（store/ui），不经服务端，因此无「保存」。
 * 手机始终触控密度，375 不显示密度项。
 */
export function AppearanceSection({ mobile = false }: { mobile?: boolean }) {
  const { tr } = useI18n()
  const theme = useStudio((s) => s.theme)
  const setTheme = useStudio((s) => s.setTheme)
  const density = useStudio((s) => s.density)
  const setDensity = useStudio((s) => s.setDensity)
  const segClass = mobile ? 'w-full [&>button]:flex-1' : undefined

  const themeOptions: readonly SegmentedOption<Theme>[] = [
    { value: 'system', label: tr('跟随系统', 'System'), icon: <Monitor aria-hidden /> },
    { value: 'light', label: tr('浅色', 'Light'), icon: <Sun aria-hidden /> },
    { value: 'dark', label: tr('深色', 'Dark'), icon: <Moon aria-hidden /> },
  ]

  const densityOptions: readonly SegmentedOption<Density>[] = [
    { value: 'comfortable', label: tr('舒适', 'Comfortable'), icon: <Rows3 aria-hidden /> },
    { value: 'compact', label: tr('紧凑', 'Compact'), icon: <Rows4 aria-hidden /> },
  ]

  return (
    <section aria-labelledby="account-appearance-h" className="grid gap-4 border-t border-border pt-6" data-testid="account-appearance">
      <header>
        <h3 id="account-appearance-h" className="text-base font-semibold text-fg-strong">
          {tr('外观', 'Appearance')}
        </h3>
        <p className="mt-0.5 text-xs text-fg-muted">{tr('只影响本浏览器，立即生效。', 'Applies only to this browser and takes effect immediately.')}</p>
      </header>
      <div className={mobile ? 'grid gap-1' : 'grid gap-1.5'}>
        <span className="text-xs font-medium text-fg-muted" id="account-theme-label">
          {tr('主题', 'Theme')}
        </span>
        <Segmented<Theme> options={themeOptions} value={theme} onValueChange={(v) => setTheme(v)} size="md" aria-label={tr('主题', 'Theme')} data-testid="account-theme" className={segClass} />
      </div>
      {!mobile && (
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-fg-muted" id="account-density-label">
            {tr('密度', 'Density')}
          </span>
          <Segmented<Density> options={densityOptions} value={density} onValueChange={(v) => setDensity(v)} size="md" aria-label={tr('密度', 'Density')} data-testid="account-density" />
        </div>
      )}
    </section>
  )
}
