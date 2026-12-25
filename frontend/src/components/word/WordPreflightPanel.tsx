import { useCallback, useMemo } from 'react'
import { PreflightPanel, type PreflightItemBase, type PreflightRulesetOption } from '@/components/paper/PreflightPanel'
import {
  wordApi,
  type WordPreflightReport,
  type WordPreflightRuleset,
} from '@/lib/api/word'
import { tr as trLocale, useI18n } from '@/lib/i18n'

/** 规则集注册表（与后端 domain/word_preflight.py RULESETS 同名同序）。 */
const RULESET_DEFS: ReadonlyArray<{
  id: WordPreflightRuleset
  label: [string, string]
  hint: [string, string]
}> = [
  {
    id: 'jcip-preflight',
    label: ['中文信息学报（jcip）', 'JCIP (Journal of Chinese Information Processing)'],
    hint: [
      '依据中文信息学报模板与通用投稿规范的只读检查；不修改正文、不自动接受修订。',
      'Read-only checks based on the JCIP template and general submission rules; does not edit body text or accept tracked changes.',
    ],
  },
  {
    id: 'cn-general',
    label: ['通用中文论文', 'General Chinese Paper'],
    hint: [
      '通用投稿规范：待办/占位残留、未处理修订、未关闭批注、正文引用与文献表对账。只读。',
      'General submission checks: leftover placeholders/TODOs, pending tracked changes, open comments, and citation-bibliography reconciliation. Read-only.',
    ],
  },
  {
    id: 'double-blind',
    label: ['双盲匿名检查', 'Double-Blind Anonymity'],
    hint: [
      '双盲匿名审查：按项目设置 blind_terms（或运行时传入词表）扫描正文/页眉页脚/文档属性作者与基金残留。只读。',
      'Double-blind review: scans body, headers/footers, and document metadata for author/grant terms in blind_terms. Read-only.',
    ],
  },
  {
    id: 'submission-readiness',
    label: ['投稿就绪度体检', 'Submission Readiness'],
    hint: [
      '桌面拒稿必查：伦理与合规声明、图表正文呼应、摘要与关键词硬规范（3–8 个且禁裸引用）及文献健康度预警。只读。',
      'Desk-reject readiness: ethics/compliance statements, figure/table cross-refs, abstract/keyword constraints, and reference health. Read-only.',
    ],
  },
]

interface Props {
  pid: string
  canEdit: boolean
  saving: boolean
  /** 工作台轮询到的当前已保存快照 SHA——变化即标记旧报告过期并刷新（本轮审查问题 4）。 */
  stateSha?: string | null
  stateVersion?: number | null
  onAskAiFix?: (item: PreflightItemBase) => void
}

/** 投稿前检查（多规则集，只读报告）：不改稿、不自动接受修订、不调外部 AI。 */
export function WordPreflightPanel({ pid, canEdit, saving, stateSha, stateVersion, onAskAiFix }: Props) {
  const { tr, locale } = useI18n()
  const rulesets = useMemo<PreflightRulesetOption<WordPreflightRuleset>[]>(
    () =>
      RULESET_DEFS.map((r) => ({
        id: r.id,
        label: trLocale(r.label[0], r.label[1], locale),
        hint: trLocale(r.hint[0], r.hint[1], locale),
      })),
    [locale],
  )
  const loadReport = useCallback((ruleset: WordPreflightRuleset) => wordApi.getPreflight(pid, ruleset), [pid])
  const runReport = useCallback((ruleset: WordPreflightRuleset) => wordApi.runPreflight(pid, { ruleset }), [pid])
  const isReportStale = useCallback(
    (report: WordPreflightReport) =>
      (stateSha != null && report.sha256 !== stateSha) || (stateVersion != null && report.version !== stateVersion),
    [stateSha, stateVersion],
  )

  return (
    <PreflightPanel<WordPreflightRuleset, WordPreflightReport>
      testIdPrefix="word-preflight"
      description={tr('只读投稿前检查；不修改正文、不自动接受修订。', 'Read-only preflight check; does not modify text or accept tracked changes.')}
      notRunText={tr('当前规则集尚未运行检查。运行后会对当前已保存版本生成只读报告。', 'This ruleset has not been run yet. Running it generates a read-only report for the latest saved snapshot.')}
      footerPrefix={tr('报告为只读快照结果；正文或保存状态变化后请重新运行。生成时间', 'Report reflects a read-only snapshot; rerun after edits or saves. Generated at')}
      rulesets={rulesets}
      defaultRuleset="jcip-preflight"
      loadReport={loadReport}
      runReport={runReport}
      canEdit={canEdit}
      runDisabled={saving}
      runTitle={
        saving
          ? tr('文档服务正在回传文件，请等保存完成后再检查', 'Document server is saving; wait until save finishes before running checks')
          : !canEdit
            ? tr('当前账号无编辑权限', 'Current account lacks edit permission')
            : undefined
      }
      banner={
        saving ? (
          <p className="mb-2 text-fg-muted" data-testid="word-preflight-saving">
            {tr('文档服务正在回传文件——请等保存完成后再运行检查，避免对旧快照出报告。', 'Document server is saving changes — wait until save completes to avoid checking a stale snapshot.')}
          </p>
        ) : undefined
      }
      expiredText={(report) =>
        tr(
          `文档已更新：以下报告对应旧快照（版本 v${report.version}），与当前稿件不一致——请重新运行检查。`,
          `Document updated: this report matches an older snapshot (v${report.version}) and is out of date — please rerun checks.`,
        )
      }
      renderMeta={(report) => (
        <>
          {tr(
            `保存版本 v${report.version} · 文件 SHA ${report.sha256.slice(0, 12)} · 规则集 ${report.ruleset_id}/${report.ruleset_version}`,
            `Saved v${report.version} · SHA ${report.sha256.slice(0, 12)} · Ruleset ${report.ruleset_id}/${report.ruleset_version}`,
          )}
          {report.parse_error && (
            <span className="text-warning">{tr(`（解析失败：${report.parse_error}）`, ` (Parse error: ${report.parse_error})`)}</span>
          )}
        </>
      )}
      stalenessTrigger={stateSha}
      isReportStale={isReportStale}
      onAskAiFix={onAskAiFix}
    />
  )
}
