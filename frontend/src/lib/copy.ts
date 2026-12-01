import { getLocale, tr, type Locale } from './i18n'

/** 全局统一文案（同语义单点定义；改文案一处生效，防跨域复制漂移） */

/** 只读态统一提示：toast 与禁用 title 共用 */
export const MSG_READONLY = '只读模式：无法编辑'
export const msgReadonly = (locale: Locale = getLocale()) => tr(MSG_READONLY, 'Read-only mode: cannot edit', locale)

/** 批注输入框统一名：placeholder / aria-label / 校验提示组合用 */
export const LABEL_COMMENT = '批注内容'
export const labelComment = (locale: Locale = getLocale()) => tr(LABEL_COMMENT, 'Comment', locale)

/** 「新建项目」动作统一名：按钮 / 菜单项 / 对话框标题；菜单项按惯例追加 … */
export const LABEL_NEW_PROJECT = '新建项目'
export const labelNewProject = (locale: Locale = getLocale()) => tr(LABEL_NEW_PROJECT, 'New Paper', locale)

/** 批注提交失败统一 toast */
export const MSG_COMMENT_FAIL = '添加批注失败'
export const msgCommentFail = (locale: Locale = getLocale()) => tr(MSG_COMMENT_FAIL, 'Failed to add comment', locale)
