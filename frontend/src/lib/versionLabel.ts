import { getLocale, tr, type Locale } from './i18n'

/**
 * 历史版本的提交摘要（domain/latex_history.py 等）→ 面板人话。
 * 后端保持机器串不变，只在展示层翻译；未知串原样返回。
 */
export function versionLabel(message: string, locale: Locale = getLocale()): string {
  if (message === 'save') return tr('保存', 'Save', locale)
  if (message === 'figures') return tr('附图更新', 'Figures updated', locale)
  if (message === 'build') return tr('编译快照', 'Build snapshot', locale)
  const ms = /^milestone (.+)$/.exec(message)
  if (ms) return `${tr('里程碑', 'Milestone', locale)} · ${ms[1]}`
  const sv = /^save (.+)$/.exec(message)
  if (sv) return `${tr('保存', 'Save', locale)} · ${sv[1]}`
  const cr = /^create (.+)$/.exec(message)
  if (cr) return `${tr('新建', 'Create', locale)} · ${cr[1]}`
  const up = /^upload (.+)$/.exec(message)
  if (up) return `${tr('上传', 'Upload', locale)} · ${up[1]}`
  const zm = /^zip-merge \+(\d+)$/.exec(message)
  if (zm) return tr(`ZIP 合并 · +${zm[1]} 个文件`, `ZIP Merge · +${zm[1]} files`, locale)
  const rn = /^rename (.+) -> (.+)$/.exec(message)
  if (rn) return `${tr('重命名', 'Rename', locale)} ${rn[1]} → ${rn[2]}`
  const dl = /^delete (.+)$/.exec(message)
  if (dl) return `${tr('删除', 'Delete', locale)} · ${dl[1]}`
  const lib = /^library (.+)$/.exec(message)
  if (lib) return `${tr('文献写回', 'Refs synced', locale)} · ${lib[1]}`
  const rb = /^(restore|backup) (.+)$/.exec(message)
  if (rb) {
    const prefix = rb[1] === 'restore' ? tr('恢复自', 'Restored from', locale) : tr('旧备份', 'Backup', locale)
    return `${prefix} ${rb[2]}`
  }
  return message
}
