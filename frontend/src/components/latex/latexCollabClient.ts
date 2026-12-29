import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { colorFor, PEER_COLORS } from '@/lib/colors'

export const MSG_SYNC = 0
export const MSG_AWARENESS = 1

export type CollabStatus = 'connecting' | 'connected' | 'reconnecting' | 'fallback'
export type CollabFallbackReason = 'disabled' | 'auth' | 'not_found' | 'room_full' | 'too_large' | 'disconnected'

export interface CollabUserInfo {
  name: string
  color: string
  role?: string | null
}

export interface CollabStateSnapshot {
  status: CollabStatus
  peerCount: number
  synced: boolean
  peers: Array<{ clientId: number; name: string; color: string }>
}

export function pickCollabColor(seed: string): string {
  return colorFor(seed || 'anon')
}

export function buildCollabWsUrl(
  pid: string,
  relPath: string,
  loc: Pick<Location, 'protocol' | 'host'> = window.location,
): string {
  const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${wsProto}//${loc.host}/api/projects/${encodeURIComponent(pid)}/latex/collab?path=${encodeURIComponent(relPath)}`
}

export interface WebSocketLike {
  binaryType: BinaryType
  readyState: number
  onopen: ((ev: Event) => unknown) | null
  onmessage: ((ev: MessageEvent) => unknown) | null
  onclose: ((ev: CloseEvent) => unknown) | null
  onerror: ((ev: Event) => unknown) | null
  send(data: string | Blob | BufferSource): void
  close(code?: number, reason?: string): void
}

export interface LatexCollabClientOptions {
  url: string
  user: CollabUserInfo
  canWrite: boolean
  initialContent?: string
  maxReconnectAttempts?: number
  wsFactory?: (url: string) => WebSocketLike
  onState?: (snap: CollabStateSnapshot) => void
  onSynced?: (text: string) => void
  onRemoteUpdate?: (text: string) => void
  onFallback?: (reason: CollabFallbackReason) => void
}

const WS_OPEN = 1
const WS_CLOSE_UNAUTHORIZED = 4401
const WS_CLOSE_FORBIDDEN = 4403
const WS_CLOSE_NOT_FOUND = 4404
const WS_CLOSE_TOO_LARGE = 4413
const WS_CLOSE_ROOM_FULL = 4429
const WS_CLOSE_DISABLED = 4453

/**
 * 复用 yjs + y-protocols + lib0 的轻量 WebSocket 协同会话封装：
 * - 严格走 Yjs Sync Step1/Step2/Update 与 Awareness 协议；
 * - 接入 Y.UndoManager 保证多人同时编辑时 Ctrl+Z 只撤销自己的操作；
 * - 断连自动指数退避重连，失败/禁用时平滑降级回既有 HTTP base_sha 乐观锁保存。
 */
export class LatexCollabSession {
  readonly doc: Y.Doc
  readonly ytext: Y.Text
  readonly awareness: awarenessProtocol.Awareness
  readonly undoManager: Y.UndoManager

  private readonly url: string
  private readonly canWrite: boolean
  private readonly maxReconnectAttempts: number
  private readonly wsFactory: (url: string) => WebSocketLike
  private readonly onState?: (snap: CollabStateSnapshot) => void
  private readonly onSynced?: (text: string) => void
  private readonly onRemoteUpdate?: (text: string) => void
  private readonly onFallback?: (reason: CollabFallbackReason) => void

  private ws: WebSocketLike | null = null
  private status: CollabStatus = 'connecting'
  private synced = false
  private disposed = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  private readonly docUpdateHandler: (update: Uint8Array, origin: unknown) => void
  private readonly awarenessUpdateHandler: (
    evt: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => void

  constructor(opts: LatexCollabClientOptions) {
    this.url = opts.url
    this.canWrite = opts.canWrite
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? 5
    this.wsFactory = opts.wsFactory ?? ((u) => new WebSocket(u))
    this.onState = opts.onState
    this.onSynced = opts.onSynced
    this.onRemoteUpdate = opts.onRemoteUpdate
    this.onFallback = opts.onFallback

    this.doc = new Y.Doc()
    this.ytext = this.doc.getText('content')
    if (opts.initialContent) {
      // 仅用于挂载前占位，不纳入 UndoManager；正式真源由服务端 SYNC_STEP2 决定
      this.doc.transact(() => {
        this.ytext.insert(0, opts.initialContent ?? '')
      }, 'init')
    }
    this.awareness = new awarenessProtocol.Awareness(this.doc)
    this.awareness.setLocalStateField('user', {
      name: opts.user.name,
      color: opts.user.color,
      colorLight: `${opts.user.color}33`,
    })
    this.undoManager = new Y.UndoManager(this.ytext)

    this.docUpdateHandler = (update, origin) => {
      if (origin === 'remote' || origin === 'init') {
        if (origin === 'remote') this.onRemoteUpdate?.(this.ytext.toString())
        return
      }
      if (!this.canWrite) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MSG_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      this.sendBytes(encoding.toUint8Array(encoder))
    }

    this.awarenessUpdateHandler = ({ added, updated, removed }, origin) => {
      if (origin === 'remote') {
        this.emitState()
        return
      }
      const changed = added.concat(updated).concat(removed)
      if (!changed.length) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MSG_AWARENESS)
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed),
      )
      this.sendBytes(encoding.toUint8Array(encoder))
      this.emitState()
    }

    this.doc.on('update', this.docUpdateHandler)
    this.awareness.on('update', this.awarenessUpdateHandler)
  }

  connect(): void {
    if (this.disposed) return
    this.clearReconnect()
    if (this.ws) {
      try {
        this.ws.onclose = null
        this.ws.close()
      } catch {
        /* ignore */
      }
      this.ws = null
    }
    this.setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting')
    let ws: WebSocketLike
    try {
      ws = this.wsFactory(this.url)
    } catch {
      this.handleDisconnect(0)
      return
    }
    ws.binaryType = 'arraybuffer'
    this.ws = ws

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) return
      this.reconnectAttempts = 0
      this.setStatus('connected')
      // 发送客户端 SYNC_STEP1 请求服务端缺失增量
      const syncEnc = encoding.createEncoder()
      encoding.writeVarUint(syncEnc, MSG_SYNC)
      syncProtocol.writeSyncStep1(syncEnc, this.doc)
      this.sendBytes(encoding.toUint8Array(syncEnc))
      // 广播本地 awareness（光标 + 姓名 + 颜色）
      const awEnc = encoding.createEncoder()
      encoding.writeVarUint(awEnc, MSG_AWARENESS)
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      )
      this.sendBytes(encoding.toUint8Array(awEnc))
    }

    ws.onmessage = (ev) => {
      if (this.disposed || this.ws !== ws) return
      const data = ev.data
      if (!(data instanceof ArrayBuffer)) return
      this.handleBinaryMessage(new Uint8Array(data))
    }

    ws.onerror = () => {
      /* 随后由 onclose 统一触发重连或降级 */
    }

    ws.onclose = (ev) => {
      if (this.disposed || this.ws !== ws) return
      this.ws = null
      this.synced = false
      this.handleDisconnect(ev?.code ?? 1006)
    }
  }

  private handleBinaryMessage(payload: Uint8Array): void {
    if (!payload.byteLength) return
    const decoder = decoding.createDecoder(payload)
    const msgType = decoding.readVarUint(decoder)
    if (msgType === MSG_SYNC) {
      const replyEncoder = encoding.createEncoder()
      encoding.writeVarUint(replyEncoder, MSG_SYNC)
      const syncMsgType = syncProtocol.readSyncMessage(decoder, replyEncoder, this.doc, 'remote')
      if (encoding.length(replyEncoder) > 1 && this.canWrite) {
        this.sendBytes(encoding.toUint8Array(replyEncoder))
      } else if (encoding.length(replyEncoder) > 1 && !this.canWrite) {
        // 只读角色收到服务端 SYNC_STEP1 时仍不发送写更新，保持严格单向订阅
      }
      if (syncMsgType === syncProtocol.messageYjsSyncStep2 && !this.synced) {
        this.synced = true
        this.emitState()
        this.onSynced?.(this.ytext.toString())
      }
      return
    }
    if (msgType === MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder)
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, 'remote')
      this.emitState()
    }
  }

  private handleDisconnect(closeCode: number): void {
    if (this.disposed) return
    if (closeCode === WS_CLOSE_DISABLED) {
      this.setStatus('fallback')
      this.onFallback?.('disabled')
      return
    }
    if (closeCode === WS_CLOSE_UNAUTHORIZED || closeCode === WS_CLOSE_FORBIDDEN) {
      this.setStatus('fallback')
      this.onFallback?.('auth')
      return
    }
    if (closeCode === WS_CLOSE_NOT_FOUND) {
      this.setStatus('fallback')
      this.onFallback?.('not_found')
      return
    }
    if (closeCode === WS_CLOSE_ROOM_FULL) {
      this.setStatus('fallback')
      this.onFallback?.('room_full')
      return
    }
    if (closeCode === WS_CLOSE_TOO_LARGE) {
      this.setStatus('fallback')
      this.onFallback?.('too_large')
      return
    }
    this.reconnectAttempts += 1
    if (this.reconnectAttempts > this.maxReconnectAttempts) {
      this.setStatus('fallback')
      this.onFallback?.('disconnected')
      return
    }
    this.setStatus('reconnecting')
    const delay = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 15000)
    this.clearReconnect()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private sendBytes(bytes: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WS_OPEN) return
    try {
      this.ws.send(new Uint8Array(bytes))
    } catch {
      /* ignore */
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer != null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private setStatus(next: CollabStatus): void {
    this.status = next
    this.emitState()
  }

  snapshot(): CollabStateSnapshot {
    const peers: Array<{ clientId: number; name: string; color: string }> = []
    this.awareness.getStates().forEach((st, clientId) => {
      const u = st?.user as { name?: string; color?: string } | undefined
      if (u?.name) {
        peers.push({ clientId, name: u.name, color: u.color || PEER_COLORS[0] })
      }
    })
    return {
      status: this.status,
      peerCount: Math.max(1, peers.length),
      synced: this.synced,
      peers,
    }
  }

  private emitState(): void {
    this.onState?.(this.snapshot())
  }

  getStatus(): CollabStatus {
    return this.status
  }

  destroy(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearReconnect()
    try {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local')
    } catch {
      /* ignore */
    }
    this.doc.off('update', this.docUpdateHandler)
    this.awareness.off('update', this.awarenessUpdateHandler)
    if (this.ws) {
      try {
        this.ws.onclose = null
        this.ws.close(1000, 'dispose')
      } catch {
        /* ignore */
      }
      this.ws = null
    }
    this.undoManager.destroy()
    this.awareness.destroy()
    this.doc.destroy()
  }
}
