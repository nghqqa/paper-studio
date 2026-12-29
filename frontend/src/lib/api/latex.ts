import { handle, netFetch, req } from './net'

/** w21 批A：LaTeX 工程最小闭环 API（文件清单 / 文本读写 / 手动编译 / 构建历史与产物）。 */

export interface LatexFileInfo {
  path: string
  size: number
  editable: boolean
}

export interface LatexFileRead {
  path: string
  content: string
  sha: string
}

export type LatexDiagnosticSeverity = 'error' | 'warning' | 'badbox'

export interface LatexDiagnostic {
  file: string
  line: number | null
  message: string
  severity?: LatexDiagnosticSeverity
}

export interface LatexBuildInfo {
  build_id: string
  pid: string
  engine: string
  main: string
  status: 'ok' | 'error' | 'running' | 'canceled'
  error: string | null
  started_at: string
  duration_ms: number
  digest: Record<string, string>
  diagnostics?: LatexDiagnostic[]
  stale?: boolean
}

export interface LatexBuildOutcome extends LatexBuildInfo {
  pdf_url: string | null
  log_url: string
}

export interface LatexBuildsReply {
  builds: LatexBuildInfo[]
  latest_ok_build_id: string | null
}

/** DOCX 实验性导出（jcip profile；PATENT_STUDIO_DOCX_EXPORT=on 才可用） */
export interface DocxExportManifest {
  export_id: string
  pid: string
  venue: string
  venue_display: string
  main: string
  digest: Record<string, string>
  status: 'pass' | 'degraded' | 'blocked'
  export_status: string
  degrades: string[]
  artifacts: Record<string, string>
  stale?: boolean
}

/** Word 导出模板：academic=标准学术单栏（默认）；thesis=学位论文（大论文）；jcip=中文信息学报双栏 */
export type WordExportProfile = 'academic' | 'thesis' | 'jcip'

/** LaTeX → Word 导出清单（原生学术单栏 / 中文信息学报双栏） */
export interface WordExportManifest {
  export_id: string
  pid: string
  main: string
  profile?: WordExportProfile
  profile_display?: string
  lang?: 'zh' | 'en'
  eq_layout?: 'tab' | 'table'
  digest: Record<string, string>
  status: 'pass' | 'degraded' | 'blocked'
  degrades: string[]
  numbering?: {
    equations?: { label: string; n: number }[]
    figures?: { id: string; n: number }[]
    tables?: { id: string; n: number }[]
    rewritten_refs?: number
    warnings?: string[]
  } | null
  tool: { pandoc: string; runtime: string; exit_code: number; duration_ms: number }
  artifacts: Record<string, string>
  stale?: boolean
}

export interface ImportStaged {
  token: string
  filename: string
  files: { path: string; size: number; editable: boolean }[]
  main_candidates: string[]
  excluded: { path: string; reason: string }[]
  skipped: string[]
  sha256: string
}

export interface LatexIssue {
  id: string
  file: string | null
  line: number | null
  message: string
  status: 'open' | 'resolved'
  created_at: number
  resolved_at: number | null
}

/** 版本历史（backend/app/domain/latex_history.py）：行数跨全部文件求和，files=变化文件数 */
export interface LatexVersion {
  sha: string
  at: number
  message: string
  author: string
  added: number
  deleted: number
  files: number
  milestones?: string[]
}

export interface LatexMilestone {
  name: string
  sha: string
  at: number
  author: string
}

export interface LatexDiffItem {
  diff_id: string
  pid: string
  engine: string
  base_sha: string
  target_sha: string
  base_label: string
  target_label: string
  status: 'ok' | 'error'
  error: string | null
  elapsed_ms: number
  created_at: number
  pdf_url: string | null
}

export interface LatexDiffListResponse {
  available: boolean
  items: LatexDiffItem[]
}

export type VisionLatexKind = 'formula' | 'table' | 'auto'

export interface VisionLatexReply {
  kind: 'formula' | 'table'
  latex: string
  packages: string[]
  notes: string
  model: string
}

/** 投稿前检查（只读体检，backend/app/domain/latex_preflight.py）：条目结构与 Word 侧同构 */
export type LatexPreflightRuleset = 'latex-general' | 'double-blind' | 'submission-readiness'

export interface SubmissionExportOptions {
  strip_comments?: boolean
  include_bbl?: boolean
  prune_unused_media?: boolean
}

export interface SubmissionPreviewReply {
  filename: string
  included_files: string[]
  pruned_media: string[]
  kept_media: string[]
  stripped_tex_count: number
  bbl_file: string | null
  total_bytes: number
  zip_size_bytes: number
  exceeds_arxiv_limit: boolean
  warnings: string[]
}

async function postBlobDownload(
  url: string,
  body: unknown,
  fallbackName: string,
): Promise<{ blob: Blob; filename: string }> {
  const r = await netFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  if (!r.ok) {
    await handle(r)
  }
  const cd = r.headers.get('Content-Disposition') || ''
  const m = cd.match(/filename\*=utf-8''([^;\s]+)/i) || cd.match(/filename="?([^";\s]+)"?/i)
  let filename = fallbackName
  if (m?.[1]) {
    try {
      filename = decodeURIComponent(m[1])
    } catch {
      filename = m[1]
    }
  }
  return { blob: await r.blob(), filename }
}

export interface LatexPreflightLocation {
  file: string
  line: number | null
  label?: string
}

export interface LatexPreflightFixHint {
  file: string
  line: number | null
  action: string
  suggested_instruction: string
}

export interface LatexPreflightItem {
  rule_id: string
  status: 'pass' | 'warn' | 'unknown'
  evidence: string
  source: string
  locations?: LatexPreflightLocation[]
  fix_hint?: LatexPreflightFixHint
}

export type LatexVenuePreset =
  | 'auto'
  | 'none'
  | 'neurips'
  | 'iclr'
  | 'cvpr'
  | 'acl_long'
  | 'acl_short'
  | 'ieee_conf'
  | 'ieee_trans'
  | 'jcip'

export interface LatexPreflightReport {
  schema: string
  project_id: string
  ruleset_id: string
  ruleset_version: string
  generated_at: string
  /** 被扫描文件的内容哈希（latex-general=.tex+.bib；double-blind=.tex） */
  digest: Record<string, string>
  digest_sha: string
  items: LatexPreflightItem[]
  parse_error?: string
  venue_preset?: string | null
  venue_preset_label?: string | null
}

export interface LatexPreflightPost {
  report: LatexPreflightReport
  /** 写报告前核对当前源码指纹：检查期间源文件变化 → true（如实返回） */
  expired: boolean
  /** 旧指纹结果未覆盖已存在的较新报告 → true */
  superseded: boolean
  current: { digest_sha: string }
}

export interface LatexPreflightGet {
  report: LatexPreflightReport
  expired: boolean
  current: { digest_sha: string }
}

const enc = encodeURIComponent
/** 相对路径按段编码（'/' 保留为分隔符） */
const encPath = (rel: string) => rel.split('/').map(enc).join('/')

export const latexApi = {
  files: (pid: string) => req<{ files: LatexFileInfo[] }>(`/api/projects/${enc(pid)}/latex/files`),
  read: (pid: string, rel: string) =>
    req<LatexFileRead>(`/api/projects/${enc(pid)}/latex/files/${encPath(rel)}`),
  save: (pid: string, rel: string, content: string, base?: string) =>
    req<{ ok: boolean; path: string; sha: string }>(`/api/projects/${enc(pid)}/latex/files/${encPath(rel)}`, {
      method: 'PUT',
      body: JSON.stringify({ content, base }),
    }),
  /** 协同态显式强制将房间脏改动落盘并返回最新磁盘 SHA（供 Ctrl+S / 切文件 / 降级前调用）。 */
  collabFlush: (pid: string, rel: string) =>
    req<{ flushed: boolean; sha: string }>(
      `/api/projects/${enc(pid)}/latex/collab/flush?path=${encodeURIComponent(rel)}`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  build: (pid: string, engine?: string) =>
    req<LatexBuildOutcome>(`/api/projects/${enc(pid)}/latex/build`, {
      method: 'POST',
      body: JSON.stringify({ engine: engine ?? null }),
    }),
  /** 中止进行中的编译（构建请求随后以 status=canceled 返回；无进行中编译 409） */
  cancelBuild: (pid: string) =>
    req<{ ok: true }>(`/api/projects/${enc(pid)}/latex/builds/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  builds: (pid: string) => req<LatexBuildsReply>(`/api/projects/${enc(pid)}/latex/builds`),

  /* ---- 版本历史（防丢稿：编译必快照；保存 90s 合并；结构性操作立即提交） ---- */
  history: (pid: string) => req<LatexVersion[]>(`/api/projects/${enc(pid)}/latex/history`),
  historyDiff: (pid: string, a: string, b = 'work') =>
    req<{ a: string; b: string; diff: string }>(
      `/api/projects/${enc(pid)}/latex/history/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
    ),
  /** 恢复整树到目标版本（工作区精确回到目标状态；多余文件删除） */
  restoreVersion: (pid: string, sha: string) =>
    req<{ ok: true; sha_new: string; changed: boolean; written: number; deleted: string[] }>(
      `/api/projects/${enc(pid)}/latex/history/${encodeURIComponent(sha)}/restore`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  createMilestone: (pid: string, name: string, sha?: string) =>
    req<LatexMilestone>(`/api/projects/${enc(pid)}/latex/history/milestones`, {
      method: 'POST',
      body: JSON.stringify(sha ? { name, sha } : { name }),
    }),
  deleteMilestone: (pid: string, name: string) =>
    req<{ ok: boolean }>(`/api/projects/${enc(pid)}/latex/history/milestones/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  listDiffs: (pid: string) => req<LatexDiffListResponse>(`/api/projects/${enc(pid)}/latex/diffs`),
  generateDiffPdf: (pid: string, baseSha: string, targetSha = 'work') =>
    req<LatexDiffItem>(`/api/projects/${enc(pid)}/latex/diffs`, {
      method: 'POST',
      body: JSON.stringify({ base_sha: baseSha, target_sha: targetSha }),
    }),
  diffPdfUrl: (pid: string, diffId: string, download = false) =>
    `/api/projects/${enc(pid)}/latex/diffs/${encodeURIComponent(diffId)}/pdf${download ? '?download=1' : ''}`,
  /** DOCX 实验性导出：同步执行（jcip 管线，docker），blocked 时也有 manifest */
  exportDocx: (pid: string) =>
    req<DocxExportManifest>(`/api/projects/${enc(pid)}/latex/export-docx`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  docxExports: (pid: string) =>
    req<{ exports: DocxExportManifest[] }>(`/api/projects/${enc(pid)}/latex/docx-exports`),
  /** 原生体验 Word 导出：支持标准学术单栏（默认）与中文信息学报双栏 */
  exportWord: (pid: string, opts?: { profile?: WordExportProfile; eq_layout?: 'tab' | 'table' }) =>
    req<WordExportManifest>(`/api/projects/${enc(pid)}/latex/export-word`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  wordExports: (pid: string) =>
    req<{ exports: WordExportManifest[] }>(`/api/projects/${enc(pid)}/latex/word-exports`),
  wordArtifactUrl: (pid: string, eid: string, name: string) =>
    `/api/projects/${enc(pid)}/latex/word-exports/${enc(eid)}/artifacts/${enc(name)}`,
  /** 受限 LaTeX ZIP 导入：两段式（upload 校验暂存 → create 建项） */
  importUpload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<ImportStaged>('/api/projects/latex/import/upload', { method: 'POST', body: fd })
  },
  importCreate: (token: string, main: string, engine: string, title: string) =>
    req<{ id: string; title: string; source_format: string; latex: { main: string; engine: string } }>(
      '/api/projects/latex/import/create',
      { method: 'POST', body: JSON.stringify({ token, main, engine, title }) },
    ),

  /* ---- Word(.docx) → LaTeX 导入（v0.6.8；两段式同 ZIP；CJK 自动建议 ctexart+xelatex） ---- */
  importDocxUpload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<ImportStaged & { warnings: string[]; engine: string; cjk: boolean }>(
      '/api/projects/latex/import-docx/upload', { method: 'POST', body: fd })
  },
  importDocxCreate: (token: string, engine: string, title: string) =>
    req<{ id: string; title: string; source_format: string; latex: { main: string; engine: string } }>(
      '/api/projects/latex/import-docx/create',
      { method: 'POST', body: JSON.stringify({ token, engine, title }) },
    ),

  /* ---- per-project GitHub/Gitea 推拉（v0.6.8；token 永不回传，仅 has_token） ---- */
  gitStatus: (pid: string) =>
    req<{ remote: { url: string; branch: string; has_token: boolean } | null; ahead: number | null; behind: number | null; head: string | null }>(
      `/api/projects/${enc(pid)}/latex/git`),
  gitSetRemote: (pid: string, url: string, branch: string, token: string) =>
    req<{ ok: true; remote: { url: string; branch: string; has_token: boolean } }>(
      `/api/projects/${enc(pid)}/latex/git/remote`,
      { method: 'PUT', body: JSON.stringify({ url, branch, token }) }),
  gitDeleteRemote: (pid: string) =>
    req<{ ok: true; removed: boolean }>(`/api/projects/${enc(pid)}/latex/git/remote`, { method: 'DELETE', body: JSON.stringify({}) }),
  gitPush: (pid: string, force = false) =>
    req<{ ok: true; sha: string; committed: boolean; forced?: boolean }>(`/api/projects/${enc(pid)}/latex/git/push`, { method: 'POST', body: JSON.stringify({ force }) }),
  gitPull: (pid: string, force = false) =>
    req<{ ok: true; changed: boolean; ahead: number; behind: number; sha?: string; note?: string; forced?: boolean }>(
      `/api/projects/${enc(pid)}/latex/git/pull`, { method: 'POST', body: JSON.stringify({ force }) }),
  docxArtifactUrl: (pid: string, eid: string, name: string) =>
    `/api/projects/${enc(pid)}/latex/docx-exports/${enc(eid)}/artifacts/${enc(name)}`,
  /** 按模板创建 LaTeX 工程（v0.1.5 统一新建入口；blank=最小 ctex 骨架 / jcip=中文论文示例 / ieee=IEEEtran）
   *  合法分发：IEEEtran v1.8b（LPPL 1.3），见后端 app/latex_seed SOURCES.md。不传 template 保持旧语义（ieee） */
  createDemo: (template?: string, title?: string) =>
    req<{ id: string; title: string; source_format: string; latex: { main: string; engine: string } }>(
      '/api/projects/latex-demo',
      { method: 'POST', body: JSON.stringify({ template, title }) },
    ),
  /** v0.2：编译设置（主文件/引擎）——PUT /settings 部分合并，不影响其他键 */
  updateBuildSettings: (pid: string, main: string, engine: string) =>
    req<{ settings: { latex: { main: string; engine: string } } }>(
      `/api/projects/${encodeURIComponent(pid)}/settings`,
      { method: 'PUT', body: JSON.stringify({ latex: { main, engine } }) },
    ),
  /** 中文论文示例（实验）：jcip profile 形态合成示例（自撰合成内容），适配 DOCX 实验导出 */
  createJcipDemo: () =>
    req<{ id: string; title: string; source_format: string; latex: { main: string; engine: string } }>(
      '/api/projects/jcip-demo',
      { method: 'POST', body: JSON.stringify({}) },
    ),
  /** 全功能演示论文（含 LaTeX + 真实 DOI 文献 + AI 提案台账 + Rebuttal 审稿回复） */
  createShowcaseDemo: () =>
    req<{ id: string; title: string; source_format: string; latex: { main: string; engine: string } }>(
      '/api/projects/showcase-demo',
      { method: 'POST', body: JSON.stringify({}) },
    ),

  /* ---- 工程文件面板（v0.4.2 CoCraft 式）：新建 / 上传 / ZIP 合并 / 整包下载 / Issues ---- */
  createFile: (pid: string, rel: string, content = '') =>
    req<{ ok: true; path: string }>(`/api/projects/${enc(pid)}/latex/files/${rel.split('/').map(encodeURIComponent).join('/')}`,
      { method: 'POST', body: JSON.stringify({ content }) }),
  uploadFile: (pid: string, rel: string, file: File, overwrite = false) => {
    const body = new FormData()
    body.append('rel', rel)
    body.append('overwrite', String(overwrite))
    body.append('file', file)
    return req<{ ok: true; path: string }>(`/api/projects/${enc(pid)}/latex/upload`, { method: 'POST', body })
  },
  uploadZipMerge: (pid: string, file: File) => {
    const body = new FormData()
    body.append('file', file)
    return req<{ added: string[]; skipped_existing: string[]; skipped_rejected: string[] }>(
      `/api/projects/${enc(pid)}/latex/upload-zip`, { method: 'POST', body })
  },
  exportZipUrl: (pid: string) => `/api/projects/${enc(pid)}/latex/export-zip`,
  issues: (pid: string) => req<{ issues: LatexIssue[] }>(`/api/projects/${enc(pid)}/latex/issues`),
  addIssue: (pid: string, body: { message: string; file?: string | null; line?: number | null }) =>
    req<LatexIssue>(`/api/projects/${enc(pid)}/latex/issues`, { method: 'POST', body: JSON.stringify(body) }),
  resolveIssue: (pid: string, id: string, resolved: boolean) =>
    req<LatexIssue>(`/api/projects/${enc(pid)}/latex/issues/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify({ resolved }) }),
  deleteIssue: (pid: string, id: string) =>
    req<{ ok: true }>(`/api/projects/${enc(pid)}/latex/issues/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** SyncTeX 正向：源码行 → PDF 页 + 72dpi 坐标 */
  synctexView: (pid: string, buildId: string, file: string, line: number) =>
    req<{ page: number; x: number; y: number }>(
      `/api/projects/${enc(pid)}/latex/builds/${encodeURIComponent(buildId)}/synctex/view`,
      { method: 'POST', body: JSON.stringify({ file, line }) },
    ),
  /** SyncTeX 反向：PDF 页 + 72dpi 坐标 → 源码行 */
  synctexEdit: (pid: string, buildId: string, page: number, x: number, y: number) =>
    req<{ file: string; line: number }>(
      `/api/projects/${enc(pid)}/latex/builds/${encodeURIComponent(buildId)}/synctex/edit`,
      { method: 'POST', body: JSON.stringify({ page, x, y }) },
    ),
  /** 查询引用某图片/媒体文件的 \includegraphics 等位置 */
  fileReferences: (pid: string, rel: string) =>
    req<{ path: string; references: { file: string; line: number; match: string }[] }>(
      `/api/projects/${enc(pid)}/latex/files/${encPath(rel)}/references`,
    ),
  /** 重命名/移动源文件（主文件自动同步编译设置；图片可选同步更新 \includegraphics 引用） */
  renameFile: (pid: string, rel: string, newPath: string, opts?: { updateReferences?: boolean }) =>
    req<{ ok: true; path: string; main_updated: boolean; updated_references?: string[] }>(
      `/api/projects/${enc(pid)}/latex/files/${encPath(rel)}/rename`,
      {
        method: 'POST',
        body: JSON.stringify({
          new_path: newPath,
          ...(opts?.updateReferences ? { update_references: true } : {}),
        }),
      },
    ),
  /** 删除源文件（支持文本与图片/媒体；主文件会被 409 拒绝） */
  deleteFile: (pid: string, rel: string) =>
    req<{ ok: true; affected_references?: { file: string; line: number; match: string }[] }>(
      `/api/projects/${enc(pid)}/latex/files/${encPath(rel)}`,
      { method: 'DELETE' },
    ),
  /** AI 审稿当前文件全文（前端须先弹窗确认外发范围）→ 问题清单逐条落为 Issue */
  aiReview: (pid: string, file: string, content: string) =>
    req<{ added: number; issues: LatexIssue[] }>(`/api/projects/${enc(pid)}/latex/ai-review`,
      { method: 'POST', body: JSON.stringify({ file, content }) }),
  /** 多模态 Vision 截图识别转 LaTeX 公式或 booktabs 三线表（PNG/JPEG/WebP ≤ 10 MB） */
  visionToLatex: (pid: string, file: File, kind: VisionLatexKind = 'auto', hint = '') => {
    const body = new FormData()
    body.append('file', file)
    body.append('kind', kind)
    if (hint.trim()) body.append('hint', hint.trim().slice(0, 200))
    return req<VisionLatexReply>(`/api/projects/${enc(pid)}/latex/vision-to-latex`, {
      method: 'POST',
      body,
    })
  },

  /* ---- 投稿前检查（只读体检；ruleset 缺省 = latex-general） ---- */
  runPreflight: (pid: string, opts?: { ruleset?: LatexPreflightRuleset; blind_terms?: string[]; venue_preset?: LatexVenuePreset }) =>
    req<LatexPreflightPost>(`/api/projects/${enc(pid)}/latex/preflight`,
      { method: 'POST', body: JSON.stringify(opts ?? {}) }),
  getPreflight: (pid: string, ruleset?: LatexPreflightRuleset) =>
    req<LatexPreflightGet>(`/api/projects/${enc(pid)}/latex/preflight${ruleset ? `?ruleset=${encodeURIComponent(ruleset)}` : ''}`),

  /* ---- 干净投稿打包与大修返修三件套 ZIP ---- */
  previewSubmission: (pid: string, opts?: SubmissionExportOptions) =>
    req<SubmissionPreviewReply>(`/api/projects/${enc(pid)}/latex/export-submission/preview`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  downloadSubmission: (pid: string, opts?: SubmissionExportOptions) =>
    postBlobDownload(
      `/api/projects/${enc(pid)}/latex/export-submission`,
      opts ?? {},
      `${pid}-submission.zip`,
    ),
  downloadRevisionKit: (pid: string, diffId?: string | null) =>
    postBlobDownload(
      `/api/projects/${enc(pid)}/latex/export-revision-kit`,
      diffId ? { diff_id: diffId } : {},
      `${pid}-revision-kit.zip`,
    ),
}
