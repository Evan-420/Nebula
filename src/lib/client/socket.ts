"use client"

import { io, type Socket } from "socket.io-client"
import { getAccessToken, tryRefresh } from "./api"

export interface RelayMessage {
  id: string
  roomId: string
  senderId: string
  senderName: string
  text: string
  createdAt: number
}

/** 撤回通知：接收端校验 byUserId 与本地消息 senderId 一致后才落地；at = 撤回发起时刻 */
export interface RelayRecallEvent {
  id: string
  roomId: string
  byUserId: string
  byUsername: string
  at?: number
}

/** 消息撤回窗口：发送后 3 分钟内可撤回（与服务端中继一致） */
export const RECALL_WINDOW_MS = 3 * 60 * 1000
/** 接收端窗口校验的时钟偏移容忍 */
export const RECALL_CLOCK_SKEW_MS = 60 * 1000

/** 离线补投信封：普通消息或撤回通知（与中继 QueuedEvent 一一对应） */
export type RelayQueuedEvent =
  | { k: "msg"; message: RelayMessage }
  | ({ k: "recall" } & RelayRecallEvent)

export interface SendAck {
  ok: boolean
  code?: string
  message?: string
}

export interface RelayTypingEvent {
  roomId: string
  userId: string
  username: string
  isTyping: boolean
}

export interface RelayHandlers {
  onMessage: (msg: RelayMessage) => void
  onRecall: (e: RelayRecallEvent) => void
  onRoomJoined: (payload: { roomId: string; queued: RelayQueuedEvent[] }) => void
  onTyping: (e: RelayTypingEvent) => void
  onNotify: (event: { type?: string; [key: string]: unknown }) => void
  onConnectionChange: (online: boolean) => void
  onError: (e: { code: string; message: string }) => void
}

let socket: Socket | null = null
let lastAuthRefreshAt = 0
// 握手令牌载体：保持对象引用，刷新令牌后原地更新，socket.io 重连时自动携带新值
const socketAuth: { token?: string } = {}

/**
 * 连接实时中继：路径固定 "/"，端口经 ?XTransformPort=3001 由网关转发。
 * 认证双通道：握手 auth.token（Bearer，Cookie 被拦场景）优先，
 * 同源 HttpOnly Cookie（nebula_at）兑底；relay 侧两个通道都已支持。
 */
export function connectRelay(handlers: RelayHandlers): void {
  disconnectRelay()
  const at = getAccessToken()
  if (at) socketAuth.token = at
  socket = io("/?XTransformPort=3001", {
    // 网关规则:请求路径必须为 "/",端口经 query 转发;socket.io-client
    // 默认会把 path 解析为 "/socket.io" 而被 relay(path:"/")拒绝,故必须显式声明。
    path: "/",
    // 先以 polling 建立连接,再自动升级 websocket;升级失败不影响在线状态
    transports: ["polling", "websocket"],
    auth: socketAuth,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
    timeout: 12_000,
    withCredentials: true,
  })

  socket.on("connect", () => handlers.onConnectionChange(true))
  socket.on("disconnect", () => handlers.onConnectionChange(false))
  socket.on("message:new", (msg: RelayMessage) => handlers.onMessage(msg))
  socket.on("message:recalled", (e: RelayRecallEvent) => handlers.onRecall(e))
  // 入房确认 + 离线暂存事件补投（消息与撤回共用队列）
  socket.on("room:joined", (payload: { roomId: string; queued: RelayQueuedEvent[] }) =>
    handlers.onRoomJoined(payload)
  )
  socket.on("typing", (e: RelayTypingEvent) => handlers.onTyping(e))
  socket.on("notify", (event: { type?: string; [key: string]: unknown }) => handlers.onNotify(event))
  socket.on("error", (e: { code?: string; message?: string }) =>
    handlers.onError({ code: e?.code ?? "error", message: e?.message ?? "中继服务错误" })
  )
  socket.on("connect_error", (err: Error) => {
    handlers.onConnectionChange(false)
    // 会话过期导致的认证失败：静默刷新令牌并原地更新握手 auth，
    // socket.io 重连时携带新令牌（10 秒节流）
    if (String(err?.message ?? "").includes("unauthorized") && Date.now() - lastAuthRefreshAt > 10_000) {
      lastAuthRefreshAt = Date.now()
      void tryRefresh().then((ok) => {
        if (!ok) return
        const t = getAccessToken()
        if (t) {
          socketAuth.token = t
          socket?.connect() // 立即重连，不等退避计时
        }
      })
    }
  })
}

export function relayEmit(event: string, payload: unknown): void {
  socket?.emit(event, payload)
}

/** 带回执的 emit：服务端 ack 或超时（中继不可达/断线）均会 settle */
export function relayEmitAck<T = SendAck>(
  event: string,
  payload: unknown,
  timeoutMs = 15_000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!socket || !socket.connected) {
      reject(new Error("连接已断开，请等待重连后重试"))
      return
    }
    const timer = setTimeout(() => {
      reject(new Error("中继响应超时，请重试"))
    }, timeoutMs)
    socket.timeout(timeoutMs).emit(event, payload, (err: unknown, ack: T) => {
      clearTimeout(timer)
      if (err) {
        reject(new Error("中继响应超时，请重试"))
        return
      }
      resolve(ack)
    })
  })
}

export function relayConnected(): boolean {
  return socket?.connected ?? false
}

export function disconnectRelay(): void {
  if (socket) {
    socket.removeAllListeners()
    socket.disconnect()
    socket = null
  }
}
