import { useEffect, useMemo, useRef, useState } from 'react'
import { yCollab } from 'y-codemirror.next'
import type { Extension } from '@codemirror/state'
import {
  buildCollabWsUrl,
  type CollabFallbackReason,
  type CollabStateSnapshot,
  type CollabStatus,
  LatexCollabSession,
  pickCollabColor,
} from '../latexCollabClient'

export interface UseLatexCollabResult {
  status: CollabStatus
  peerCount: number
  synced: boolean
  peers: Array<{ clientId: number; name: string; color: string }>
  extension: Extension | null
  session: LatexCollabSession | null
  /** true 表示当前处于 Yjs 实时协同同步态（edit 仍镜像到 ctrl 供统计/构建使用，但跳过 HTTP 重复保存）。 */
  isLive: boolean
}

/**
 * LaTeX 文件级 Yjs CRDT 协同 Hook：
 * - 服务端 `collab_ws=off` 或握手失败/断连时自动降级回既有 `base_sha` HTTP 乐观锁保存；
 * - 仅在 `enabled && active && initialContentLoaded` 时建立 `WS /api/projects/{pid}/latex/collab?path=<rel>`；
 * - 导出 `yCollab(ytext, awareness, { undoManager })` 供 CodeMirror 挂载与多光标渲染。
 */
export function useLatexCollab({
  pid,
  active,
  enabled,
  fileLoading,
  canWrite,
  userName,
  userColor,
  initialContent,
  reloadTick,
  onSynced,
  onRemoteUpdate,
  onFallback,
}: {
  pid: string
  active: string | null
  enabled: boolean
  fileLoading: boolean
  canWrite: boolean
  userName: string
  userColor?: string | null
  initialContent: string
  reloadTick: number
  onSynced?: (text: string) => void
  onRemoteUpdate?: (text: string) => void
  onFallback?: (reason: CollabFallbackReason) => void
}): UseLatexCollabResult {
  const onSyncedRef = useRef(onSynced)
  onSyncedRef.current = onSynced
  const onRemoteUpdateRef = useRef(onRemoteUpdate)
  onRemoteUpdateRef.current = onRemoteUpdate
  const onFallbackRef = useRef(onFallback)
  onFallbackRef.current = onFallback
  const initialContentRef = useRef(initialContent)
  initialContentRef.current = initialContent

  const [snap, setSnap] = useState<CollabStateSnapshot>({
    status: enabled ? 'connecting' : 'fallback',
    peerCount: 1,
    synced: false,
    peers: [],
  })

  const shouldConnect = Boolean(enabled && active && !fileLoading)
  const color = useMemo(() => userColor || pickCollabColor(userName), [userColor, userName])

  const [activeSession, setActiveSession] = useState<LatexCollabSession | null>(null)
  const [everSynced, setEverSynced] = useState(false)

  useEffect(() => {
    setEverSynced(false)
    if (!shouldConnect || !active) {
      setActiveSession(null)
      setSnap({
        status: 'fallback',
        peerCount: 1,
        synced: false,
        peers: [],
      })
      return
    }
    const url = buildCollabWsUrl(pid, active)
    const session = new LatexCollabSession({
      url,
      user: { name: userName, color },
      canWrite,
      // 不预先插入初始正文，避免与服务端 SYNC_STEP2 产生双份文本，由 SYNC_STEP2 权威初始化
      initialContent: '',
      onState: (next) => {
        if (next.synced) setEverSynced(true)
        setSnap(next)
      },
      onSynced: (text) => {
        setEverSynced(true)
        onSyncedRef.current?.(text)
      },
      onRemoteUpdate: (text) => onRemoteUpdateRef.current?.(text),
      onFallback: (reason) => onFallbackRef.current?.(reason),
    })
    setActiveSession(session)
    session.connect()
    return () => {
      session.destroy()
      setEverSynced(false)
      setActiveSession((cur) => (cur === session ? null : cur))
    }
  }, [shouldConnect, pid, active, userName, color, canWrite, reloadTick])

  // 首次同步后进入 reconnecting 时保持 yCollab 挂载，离线编辑写入 Y.Doc，重连后自动 CRDT 合并；仅在最终 fallback 或销毁时卸载
  const keepMounted = Boolean(
    activeSession &&
      (snap.synced || everSynced) &&
      (snap.status === 'connected' || snap.status === 'reconnecting'),
  )

  const extension = useMemo<Extension | null>(() => {
    if (!keepMounted || !activeSession) return null
    return yCollab(activeSession.ytext, activeSession.awareness, {
      undoManager: activeSession.undoManager,
    })
  }, [activeSession, keepMounted])

  return {
    status: snap.status,
    peerCount: snap.peerCount,
    synced: snap.synced,
    peers: snap.peers,
    extension,
    session: activeSession,
    isLive: keepMounted,
  }
}
