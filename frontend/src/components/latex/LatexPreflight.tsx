import { useCallback, useMemo, useState } from 'react'
import { PreflightPanel, type PreflightRulesetOption } from '@/components/paper/PreflightPanel'
import {
  latexApi,
  type LatexPreflightItem,
  type LatexPreflightLocation,
  type LatexPreflightReport,
  type LatexPreflightRuleset,
  type LatexVenuePreset,
} from '@/lib/api/latex'
import { useI18n } from '@/lib/i18n'

interface Props {
  pid: string
  canEdit: boolean
  onJumpLocation?: (loc: LatexPreflightLocation) => void
  onAskAiFix?: (item: LatexPreflightItem) => void
}

/** LaTeX 投稿前检查（只读体检）：不改源码、不调外部 AI；报告绑定源码内容指纹，过期如实提示。 */
export function LatexPreflight({ pid, canEdit, onJumpLocation, onAskAiFix }: Props) {
  const { tr, locale } = useI18n()
  const [activeRuleset, setActiveRuleset] = useState<LatexPreflightRuleset>('latex-general')
  const [venuePreset, setVenuePreset] = useState<LatexVenuePreset>('auto')
  const loadReport = useCallback((ruleset: LatexPreflightRuleset) => latexApi.getPreflight(pid, ruleset), [pid])
  const runReport = useCallback(
    (ruleset: LatexPreflightRuleset) =>
      latexApi.runPreflight(
        pid,
        ruleset === 'submission-readiness' ? { ruleset, venue_preset: venuePreset } : { ruleset },
      ),
    [pid, venuePreset],
  )

  const venueOptions = useMemo<{ id: LatexVenuePreset; label: string }[]>(
    () => [
      { id: 'auto', label: tr('自动匹配项目投稿目标', 'Auto-match project venue') },
      { id: 'neurips', label: tr('NeurIPS（9 页正文 + Checklist）', 'NeurIPS (9 pages + Checklist)') },
      { id: 'iclr', label: tr('ICLR（10 页正文 + 伦理声明）', 'ICLR (10 pages + Statements)') },
      { id: 'cvpr', label: tr('CVPR / ICCV / ECCV（8 页正文）', 'CVPR / ICCV / ECCV (8 pages)') },
      { id: 'acl_long', label: tr('ACL 长文（8 页正文 + Limitations）', 'ACL Long (8 pages + Limitations)') },
      { id: 'acl_short', label: tr('ACL 短文（4 页正文 + Limitations）', 'ACL Short (4 pages + Limitations)') },
      { id: 'ieee_conf', label: tr('IEEE 会议（6 页正文）', 'IEEE Conf (6 pages)') },
      { id: 'ieee_trans', label: tr('IEEE 期刊（12 页正文）', 'IEEE Trans (12 pages)') },
      { id: 'jcip', label: tr('中文信息学报 JCIP（10 页正文）', 'JCIP (10 pages)') },
      { id: 'none', label: tr('不限页数预设', 'No page-limit preset') },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  )

  /** 规则集（与后端 domain/latex_preflight.py RULESETS 同名同序）。 */
  const rulesets = useMemo<PreflightRulesetOption<LatexPreflightRuleset>[]>(
    () => [
      {
        id: 'latex-general',
        label: tr('通用学术检查', 'General Academic Checks'),
        hint: tr(
          '通用投稿规范：TODO/FIXME/\\hl/?? 残留、未定义 \\cite/\\ref、未解决 Issue、未使用图片/标签与缩略语连字符一致性。只读。',
          'General submission checks: leftover TODO/FIXME/\\hl/??, undefined \\cite/\\ref, open issues, unused figures/labels, and acronym/hyphen consistency. Read-only.',
        ),
      },
      {
        id: 'double-blind',
        label: tr('双盲匿名检查', 'Double-Blind Anonymity'),
        hint: tr(
          '双盲匿名审查：扫描非注释行的 \\author/\\thanks/\\affiliation/Acknowledgments、资助基金词与屏蔽词；% 注释行跳过。只读。',
          'Double-blind review: scans uncommented lines for \\author/\\thanks/\\affiliation/Acknowledgments, funding terms, and blocked words (% comments skipped). Read-only.',
        ),
      },
      {
        id: 'submission-readiness',
        label: tr('投稿就绪度体检', 'Submission Readiness'),
        hint: tr(
          '投稿终检：最新编译 PDF 页数与新鲜度、.bbl 就绪度、未使用图片/图表标签、未引用 .bib 文献与缩略语/连字符一致性。只读。',
          'Final readiness check: latest PDF page count & freshness, .bbl readiness, unused figures/labels, uncited .bib entries, and acronym/hyphen consistency. Read-only.',
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  )

  return (
    <PreflightPanel<LatexPreflightRuleset, LatexPreflightReport>
      testIdPrefix="latex-preflight"
      description={tr('只读投稿前检查；不修改源码、不调用外部 AI。', 'Read-only preflight check; never modifies source or calls external AI.')}
      notRunText={tr('当前规则集尚未运行检查。运行后会对当前已保存源码生成只读报告。', 'This ruleset has not been run yet. Run it to inspect the current saved source.')}
      footerPrefix={tr('报告为只读快照结果；源码变化后请重新运行。生成时间', 'Read-only snapshot; re-run after editing source. Generated at')}
      rulesets={rulesets}
      defaultRuleset="latex-general"
      loadReport={loadReport}
      runReport={runReport}
      canEdit={canEdit}
      onRulesetChange={setActiveRuleset}
      banner={
        activeRuleset === 'submission-readiness' ? (
          <div className="mb-2 flex items-center gap-1.5">
            <label className="shrink-0 text-fg-muted" htmlFor="latex-preflight-venue-preset">
              {tr('期刊/会议预设', 'Venue Preset')}
            </label>
            <select
              id="latex-preflight-venue-preset"
              className="min-w-0 flex-1 rounded border border-line bg-panel px-1.5 py-0.5 text-xs"
              value={venuePreset}
              onChange={(e) => setVenuePreset(e.target.value as LatexVenuePreset)}
              data-testid="latex-preflight-venue-preset"
            >
              {venueOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        ) : undefined
      }
      expiredText={() => tr('源文件已更新：以下报告绑定旧快照指纹，与当前工程不一致——请重新运行检查。', 'Source updated: this report reflects an older snapshot — re-run the check.')}
      renderMeta={(report) => (
        <>
          {tr(
            `规则集 ${report.ruleset_id}/${report.ruleset_version} · 扫描 ${Object.keys(report.digest).length} 个源文件 · 指纹 ${report.digest_sha.slice(0, 12)}`,
            `Ruleset ${report.ruleset_id}/${report.ruleset_version} · ${Object.keys(report.digest).length} files scanned · Digest ${report.digest_sha.slice(0, 12)}`,
          )}
          {report.venue_preset_label && (
            <span className="ml-1.5 rounded bg-primary-soft px-1.5 py-0.5 text-2xs text-primary">
              {report.venue_preset_label}
            </span>
          )}
          {report.parse_error && (
            <span className="text-warning">
              {tr(`（解析异常：${report.parse_error}）`, ` (Parse warning: ${report.parse_error})`)}
            </span>
          )}
        </>
      )}
      onJumpLocation={onJumpLocation}
      onAskAiFix={onAskAiFix}
    />
  )
}
