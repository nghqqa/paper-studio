import { P, PUB, req } from './net'
import type { Confirmation, PublicComment, PublicCommentIn, PublicConfirmIn, PublicShareLink, PublicShareLinkIn, PublicShareMeta } from '@/types/public-share'

export interface PublicRevisionItem {
  id: string | null
  created_at: number | string | null
  label?: string | null
  source?: string | null
  message?: string | null
  added?: number
  deleted?: number
  milestones?: string[]
}

export interface PublicRevisionsResponse {
  source_format: string
  versions: PublicRevisionItem[]
  latest_diff: {
    kind: string
    id?: string | null
    base_ref?: string | null
    target_ref?: string | null
    base_label?: string | null
    target_label?: string | null
    base_vid?: string | null
    target_vid?: string | null
    added?: number
    removed?: number
    unified_diff?: string
    truncated?: boolean
    redacted?: boolean
    created_at?: number | string | null
  } | null
}

export const publicShareApi = {
  publicLinks: (id: string) => req<PublicShareLink[]>(`${P(id)}/public-links`),
  createPublicLink: (id: string, body: PublicShareLinkIn) =>
    req<PublicShareLink>(`${P(id)}/public-links`, { method: 'POST', body: JSON.stringify(body) }),
  revokePublicLink: (id: string, token: string) =>
    req<void>(`${P(id)}/public-links/${encodeURIComponent(token)}`, { method: 'DELETE' }),
  /** 免登录公开审阅 `/api/public/{token}/*` */
  publicMeta: (token: string, signal?: AbortSignal) => req<PublicShareMeta>(`${PUB(token)}/meta`, { signal }),
  publicPdfUrl: (token: string, buildId?: string | null) =>
    buildId ? `${PUB(token)}/pdf?build_id=${encodeURIComponent(buildId)}` : `${PUB(token)}/pdf`,
  publicDiffPdfUrl: (token: string, diffId?: string | null) =>
    diffId ? `${PUB(token)}/diff-pdf?diff_id=${encodeURIComponent(diffId)}` : `${PUB(token)}/diff-pdf`,
  publicComments: (token: string, signal?: AbortSignal) => req<PublicComment[]>(`${PUB(token)}/comments`, { signal }),
  publicRevisions: (token: string, signal?: AbortSignal) =>
    req<PublicRevisionsResponse>(`${PUB(token)}/revisions`, { signal }),
  addPublicComment: (token: string, body: PublicCommentIn) =>
    req<PublicComment>(`${PUB(token)}/comments`, { method: 'POST', body: JSON.stringify(body) }),
  publicConfirm: (token: string, body: PublicConfirmIn) =>
    req<Confirmation>(`${PUB(token)}/confirm`, { method: 'POST', body: JSON.stringify(body) }),
}
