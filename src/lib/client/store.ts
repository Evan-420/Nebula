"use client"

import { create } from "zustand"
import { toast } from "sonner"
import { api, clearTokens, restoreTokens, setTokens } from "./api"
import {
  clearLocalKey,
  decryptJSON,
  deriveLocalKey,
  encryptJSON,
  getLocalKey,
  hasLocalKey,
  randomSaltB64,
  setLocalKey,
} from "./crypto"
import {
  closeLocalDB,
  deleteAllLocalData,
  deleteMessage as dbDeleteMessage,
  deleteMeta,
  deleteNetdiskFile,
  getAllLocalRooms,
  getMessage,
  getMeta,
  isStorageBlocked,
  listNetdiskFiles,
  listRoomMessages,
  openLocalDB,
  putMessage,
  putNetdiskFile,
  setMeta,
  upsertContact,
  upsertRoom,
  type StoredNetdiskFile,
  type StoredRoom,
} from "./db"
import {
  buildFileText,
  detectKind,
  encryptForTransfer,
  isRecalledText,
  MAX_FILE_SIZE,
  previewLabel,
  readDimensions,
  RECALLED_TEXT,
  uploadEncrypted,
  type FileKind,
  type FilePayload,
} from "./fileTransfer"
import {
  buildExportBlob,
  parseImportFile,
  importLooksTooLarge,
  type ExportBundle,
  type ExportedMessage,
} from "./dataVault"
import {
  connectRelay,
  disconnectRelay,
  relayConnected,
  relayEmit,
  relayEmitAck,
  RECALL_WINDOW_MS,
  RECALL_CLOCK_SKEW_MS,
  type RelayMessage,
  type RelayQueuedEvent,
  type RelayRecallEvent,
  type SendAck,
} from "./socket"

export type SessionUser = { id: string; username: string; role: "admin" | "user"; avatar: string }
export type RoomMember = { userId: string; username: string; avatar: string }

/** 星友与邀请 */
export type FriendInfo = { userId: string; username: string; avatar: string; since: string }
export type FriendRequestInfo = { id: string; userId: string; username: string; avatar: string; createdAt: string }
export type FriendOutgoingInfo = { id: string; userId: string; username: string; createdAt: string }
export type RoomInviteInfo = {
  id: string
  roomId: string
  roomName: string
  byUsername: string
  createdAt: string
}
export type ServerRoom = {
  id: string
  name: string
  /** group = 普通房间；dm = 星友私人对话（显示对方用户名，无房间码/公告/成员管理） */
  kind: "group" | "dm"
  joinCode: string
  announcement: string
  announcementBy: string
  announcementAt: string
  creatorId: string
  createdAt: string
  members: RoomMember[]
}

/** dm 房间的对端成员（不存在时回退 null，如数据异常） */
export function dmPeer(room: ServerRoom, meId: string | null | undefined): RoomMember | null {
  if (room.kind !== "dm") return null
  return room.members.find((m) => m.userId !== meId) ?? null
}

/** 房间显示名：dm 显示对方用户名，普通房间显示房间名 */
export function roomDisplayName(room: ServerRoom, meId: string | null | undefined): string {
  const peer = dmPeer(room, meId)
  return peer ? peer.username : room.name
}
export type DisplayMessage = {
  id: string
  roomId: string
  senderId: string
  senderName: string
  text: string
  createdAt: number
  /** 仅本人消息：sending=中继确认中；failed=未送达（可重发/删除） */
  status?: "sending" | "failed"
  /** status=failed 时的原因 */
  error?: string
}
export type AppStatus = "boot" | "login" | "unlock" | "ready"
export type Connection = "connecting" | "online" | "offline"
export type TypingEntry = { username: string; expiresAt: number }

/** 发送中的文件上传项（仅在内存，不入库；失败后保留直至用户处理） */
export interface UploadItem {
  id: string
  name: string
  size: number
  kind: FileKind
  /** 0..1，仅 uploading 阶段有意义 */
  progress: number
  status: "encrypting" | "uploading" | "finalizing" | "error"
  error?: string
  /** 原始文件句柄：失败重发时使用（仅内存） */
  file?: File
}

export interface ChatState {
  status: AppStatus
  session: SessionUser | null
  connection: Connection
  rooms: ServerRoom[]
  localRooms: Record<string, StoredRoom>
  activeRoomId: string | null
  /** 正在装载历史的房间（openRoom 拉取+解密期间），MessageList 据此显示骨架屏 */
  roomLoadingId: string | null
  messages: Record<string, DisplayMessage[]>
  previews: Record<string, string>
  typing: Record<string, Record<string, TypingEntry>>
  /** 各房间进行中的文件上传（含加密中/传输中/失败态） */
  uploads: Record<string, UploadItem[]>
  glassAlpha: number
  sidebarOpen: boolean
  createRoomOpen: boolean
  /** 新建房间对话框的活动页签 */
  createRoomTab: "create" | "join"
  roomManageOpen: boolean
  adminOpen: boolean
  settingsOpen: boolean
  /** 星域网盘：对话框开关 + 本机清单 + 进行中的上传任务 */
  netdiskOpen: boolean
  netdiskFiles: StoredNetdiskFile[]
  netdiskTasks: UploadItem[]
  /** 星友与邀请 */
  friendsOpen: boolean
  friends: FriendInfo[]
  friendRequests: FriendRequestInfo[]
  friendOutgoing: FriendOutgoingInfo[]
  friendCode: string
  roomInvites: RoomInviteInfo[]
  /** 关于弹层（设置入口 / 首登引导共用） */
  aboutOpen: boolean

  boot: () => Promise<void>
  login: (username: string, password: string) => Promise<void>
  logout: (opts?: { wipeLocal?: boolean }) => Promise<void>
  refreshRooms: () => Promise<void>
  openRoom: (roomId: string | null) => Promise<void>
  sendMessage: (text: string) => Promise<void>
  retrySendMessage: (roomId: string, id: string) => Promise<void>
  discardMessage: (roomId: string, id: string) => Promise<void>
  recallMessage: (roomId: string, id: string) => Promise<void>
  sendFile: (file: File) => Promise<void>
  retryUpload: (roomId: string, uploadId: string) => Promise<void>
  dismissUpload: (roomId: string, uploadId: string) => void
  createRoom: (name: string, memberUsernames: string[]) => Promise<{ room: ServerRoom; invited: number }>
  joinRoomByCode: (code: string) => Promise<ServerRoom>
  updateAvatar: (avatar: string) => Promise<void>
  /** 重新拉取账户信息（头像直传等服务端已落库的变更） */
  refreshSession: () => Promise<void>
  /** 星域网盘 */
  setNetdiskOpen: (v: boolean) => void
  loadNetdisk: () => Promise<void>
  netdiskUpload: (file: File) => Promise<void>
  netdiskRetry: (taskId: string) => Promise<void>
  netdiskDismiss: (taskId: string) => void
  netdiskRemove: (id: string) => Promise<void>
  netdiskSend: (id: string, roomId: string) => Promise<void>
  /** 星友与邀请 */
  setFriendsOpen: (v: boolean) => void
  loadSocial: () => Promise<void>
  sendFriendRequest: (target: { username?: string; code?: string }) => Promise<string>
  respondFriendRequest: (id: string, accept: boolean) => Promise<void>
  removeFriend: (userId: string) => Promise<void>
  respondRoomInvite: (id: string, accept: boolean) => Promise<void>
  /** 关于弹层 */
  setAboutOpen: (v: boolean) => void
  /** 数据导出 / 导入 */
  exportData: (password: string) => Promise<void>
  importData: (file: File, password: string) => Promise<void>
  renameRoom: (roomId: string, name: string) => Promise<void>
  setRoomAnnouncement: (roomId: string, text: string | null) => Promise<void>
  addRoomMembers: (roomId: string, usernames: string[]) => Promise<void>
  removeRoomMember: (roomId: string, userId: string) => Promise<void>
  leaveRoom: (roomId: string) => Promise<void>
  dissolveRoom: (roomId: string) => Promise<void>
  emitTyping: (isTyping: boolean) => void
  tickTyping: () => void
  setGlassAlpha: (v: number) => void
  setSidebarOpen: (v: boolean) => void
  setCreateRoomOpen: (v: boolean) => void
  setCreateRoomTab: (v: "create" | "join") => void
  setRoomManageOpen: (v: boolean) => void
  setAdminOpen: (v: boolean) => void
  setSettingsOpen: (v: boolean) => void
}

const GLASS_KEY = "nebula:glass-alpha"
const DEFAULT_GLASS_ALPHA = 0.06
/** 会话保持：非可导出 CryptoKey 存 IndexedDB meta 的键名 */
const KDF_KEY_META = "kdf-key"
/** 上次访问的房间（IndexedDB meta；重新进入时自动恢复） */
const LAST_ROOM_META = "last-room"

// —— 模块级运行时状态（不进 React 状态，避免无谓渲染）——
const joinedRoomIds = new Set<string>()
let typingPruner: ReturnType<typeof setInterval> | null = null
let typingActive = false
let typingStopTimer: ReturnType<typeof setTimeout> | null = null
let bootWatchdog: ReturnType<typeof setTimeout> | null = null

function initialGlassAlpha(): number {
  if (typeof window === "undefined") return DEFAULT_GLASS_ALPHA
  try {
    // 沙箱化 iframe 等上下文中 localStorage 属性访问本身就会抛 SecurityError
    const saved = parseFloat(window.localStorage.getItem(GLASS_KEY) ?? "")
    return Number.isFinite(saved) && saved >= 0.02 && saved <= 0.16 ? saved : DEFAULT_GLASS_ALPHA
  } catch {
    return DEFAULT_GLASS_ALPHA
  }
}

export const useChatStore = create<ChatState>((set, get) => {
  /* ---------------- 内部工具 ---------------- */

  function joinIfNew(roomId: string): void {
    if (joinedRoomIds.has(roomId)) return
    joinedRoomIds.add(roomId)
    relayEmit("room:join", { roomId })
  }

  /** 退出房间域：离开中继房间、清理本地参会状态（解散/被移出/主动退出时统一调用） */
  function leaveRoomDomain(roomId: string): void {
    const wasActive = get().activeRoomId === roomId
    joinedRoomIds.delete(roomId)
    relayEmit("room:leave", { roomId })
    set((s) => {
      const typing = { ...s.typing }
      delete typing[roomId]
      const messages = { ...s.messages }
      delete messages[roomId]
      const uploads = { ...s.uploads }
      delete uploads[roomId]
      const localRooms = { ...s.localRooms }
      delete localRooms[roomId]
      return {
        typing,
        messages,
        uploads,
        localRooms,
        activeRoomId: s.activeRoomId === roomId ? null : s.activeRoomId,
      }
    })
    // 被移除的房间不再作为“上次房间”恢复
    if (wasActive) void setMeta(LAST_ROOM_META, null)
  }

  function startPruner(): void {
    if (typingPruner) clearInterval(typingPruner)
    typingPruner = setInterval(() => get().tickTyping(), 1000)
  }

  function stopPruner(): void {
    if (typingPruner) {
      clearInterval(typingPruner)
      typingPruner = null
    }
  }

  /** 将某房间的最后一条预览刷新为给定文本（无消息时回落到空） */
  async function refreshRoomPreview(roomId: string, text: string | null): Promise<void> {
    const key = getLocalKey()
    const local = get().localRooms[roomId]
    if (!local) return
    let lastPreview: { c: string; iv: string } | null = null
    if (key && text !== null) {
      lastPreview = await encryptJSON(key, { text })
    }
    const updated: StoredRoom = { ...local, lastPreview }
    await upsertRoom(updated)
    set((s) => ({
      localRooms: { ...s.localRooms, [roomId]: updated },
      previews: { ...s.previews, [roomId]: text === null ? "" : previewLabel(text) },
    }))
  }

  // 中继消息落库（用本人密钥加密）+ 更新房间元数据 + 更新界面
  async function handleIncoming(msg: RelayMessage): Promise<void> {
    const key = getLocalKey()
    const st = get()
    if (!key || !st.session) return

    const serverRoom = st.rooms.find((r) => r.id === msg.roomId)
    const local = st.localRooms[msg.roomId]
    const { c, iv } = await encryptJSON(key, { text: msg.text })
    await putMessage({
      id: msg.id,
      roomId: msg.roomId,
      senderId: msg.senderId,
      senderName: msg.senderName,
      ciphertext: c,
      iv,
      createdAt: msg.createdAt,
    })
    await upsertContact({ userId: msg.senderId, displayName: msg.senderName, publicKeyFingerprint: null })

    const isActiveVisible =
      st.activeRoomId === msg.roomId &&
      (typeof document === "undefined" || document.visibilityState === "visible")
    const updated: StoredRoom = {
      roomId: msg.roomId,
      // dm 房间本地记录同样存“对方用户名”，侧栏预览兜底显示一致
      name: serverRoom ? roomDisplayName(serverRoom, st.session?.id) : (local?.name ?? "未知房间"),
      lastPreview: { c, iv },
      lastActivityAt: msg.createdAt,
      unreadCount: isActiveVisible ? (local?.unreadCount ?? 0) : (local?.unreadCount ?? 0) + 1,
    }
    await upsertRoom(updated)

    const preview = previewLabel(msg.text)
    set((s) => {
      const roomMessages = s.messages[msg.roomId]
      const shouldAppend =
        s.activeRoomId === msg.roomId && !(roomMessages ?? []).some((m) => m.id === msg.id)
      return {
        localRooms: { ...s.localRooms, [msg.roomId]: updated },
        previews: { ...s.previews, [msg.roomId]: preview },
        messages: shouldAppend
          ? {
              ...s.messages,
              [msg.roomId]: [
                ...(roomMessages ?? []),
                {
                  id: msg.id,
                  roomId: msg.roomId,
                  senderId: msg.senderId,
                  senderName: msg.senderName,
                  text: msg.text,
                  createdAt: msg.createdAt,
                },
              ],
            }
          : s.messages,
      }
    })
  }

  /**
   * 应用一次撤回（本地墓碑化）：校验归属与 3 分钟窗口后，用 RECALLED_TEXT 重加密覆盖原记录。
   * 本地与远端撤回共用；远端事件多两层校验（byUserId === senderId 防伪造、
   * 窗口校验用撤回发起时刻 at 而非收到时刻 —— 离线补投的合法撤回不会因迟到被误拒）。
   */
  async function applyRecall(
    e: { id: string; roomId: string; at?: number },
    opts?: { skipSenderCheck?: boolean; byUserId?: string }
  ): Promise<boolean> {
    const key = getLocalKey()
    if (!key) return false
    const stored = await getMessage(e.id)
    if (!stored || stored.roomId !== e.roomId) return false
    if (!opts?.skipSenderCheck && stored.senderId !== opts?.byUserId) return false
    // 窗口校验：撤回发起时刻（无 at 则视为当下）距消息发送不得超过 3 分钟（含时钟偏移容忍）
    const issuedAt = typeof e.at === "number" && e.at > 0 ? e.at : Date.now()
    if (issuedAt - stored.createdAt > RECALL_WINDOW_MS + RECALL_CLOCK_SKEW_MS) return false
    if (isRecalledText((await decryptJSON<{ text: string }>(key, stored.ciphertext, stored.iv))?.text ?? "")) {
      // 已是撤回态：幂等
      return true
    }

    const { c, iv } = await encryptJSON(key, { text: RECALLED_TEXT })
    await putMessage({ ...stored, ciphertext: c, iv })

    const st = get()
    const local = st.localRooms[e.roomId]
    const wasLast = local ? stored.createdAt >= local.lastActivityAt : false
    if (local && wasLast) {
      const updated: StoredRoom = { ...local, lastPreview: { c, iv } }
      await upsertRoom(updated)
    }

    set((s) => ({
      messages: {
        ...s.messages,
        [e.roomId]: (s.messages[e.roomId] ?? []).map((m) =>
          m.id === e.id ? { ...m, text: RECALLED_TEXT, status: undefined, error: undefined } : m
        ),
      },
      localRooms:
        local && wasLast ? { ...s.localRooms, [e.roomId]: { ...local, lastPreview: { c, iv } } } : s.localRooms,
      previews: wasLast ? { ...s.previews, [e.roomId]: "[已撤回]" } : s.previews,
    }))
    return true
  }

  function startRealtime(): void {
    connectRelay({
      onConnectionChange: (online) => {
        if (online) {
          // 重连后服务端房间状态已重置：重新加入全部房间（并取走离线暂存）
          joinedRoomIds.clear()
          set({ connection: "online" })
          void get().refreshRooms()
        } else {
          // 断开后 socket.io 自动重连中
          set({ connection: "connecting" })
        }
      },
      onMessage: (msg) => void handleIncoming(msg),
      onRecall: (e) => void applyRecall(e, { byUserId: e.byUserId }),
      onRoomJoined: ({ queued }) => {
        // 离线期间的事件补投：逐条【串行】处理，保证“消息 → 撤回”的先后依赖
        // （若并发，撤回可能先于消息落库而找不到目标）。去重由各处理函数内部保障。
        void (async () => {
          for (const ev of queued) {
            if (!ev || typeof ev !== "object" || !("k" in ev)) continue
            try {
              if (ev.k === "recall") {
                await applyRecall(ev, { byUserId: ev.byUserId })
              } else if (ev.k === "msg" && ev.message && typeof ev.message.id === "string") {
                await handleIncoming(ev.message)
              }
            } catch {
              /* 单条失败不阻塞后续补投 */
            }
          }
        })()
      },
      onTyping: (e) => {
        if (e.isTyping) {
          set((s) => ({
            typing: {
              ...s.typing,
              [e.roomId]: {
                ...(s.typing[e.roomId] ?? {}),
                [e.userId]: { username: e.username, expiresAt: Date.now() + 4000 },
              },
            },
          }))
        } else {
          set((s) => {
            const roomTyping = { ...(s.typing[e.roomId] ?? {}) }
            delete roomTyping[e.userId]
            return { typing: { ...s.typing, [e.roomId]: roomTyping } }
          })
        }
      },
      onNotify: (event) => {
        const type = event.type
        if (type === "announcement") {
          toast.info(`「${event.roomName ?? "房间"}」发布了新公告`)
        } else if (type === "room_dissolved") {
          if (typeof event.roomId === "string") leaveRoomDomain(event.roomId)
          // dm 房间随星友关系关闭时服务端发 dm_closed（见下）；此处必为群组解散
          toast.info("房间已被房主解散")
        } else if (type === "dm_closed") {
          // 星友关系解除：私人对话入口随之移除（提示由 friend_removed 事件给出，此处静默）
          if (typeof event.roomId === "string") leaveRoomDomain(event.roomId)
        } else if (type === "removed_from_room") {
          if (typeof event.roomId === "string") leaveRoomDomain(event.roomId)
          toast.info(`你已被移出房间「${event.roomName ?? ""}」`)
        } else if (type === "room_invite") {
          toast.info(`${event.byUsername ?? "有人"} 邀请你加入房间「${event.roomName ?? ""}」，请到星友与邀请处理`)
        } else if (type === "friend_request") {
          toast.info(`${event.username ?? "有人"} 请求添加你为星友`)
        } else if (type === "friend_added_by_admin") {
          toast.info(`管理员 ${event.username ?? ""} 已将你添加为星友`)
        } else if (type === "friend_accepted") {
          toast.success(`${event.username ?? "对方"} 已与你互为星友`)
        } else if (type === "friend_removed") {
          toast.info(`${event.username ?? "对方"} 已将你从星友中移除`)
        }
        void get().refreshRooms()
        // 社交事件（星友 / 邀请）都伴随列表变化：统一刷新
        if (typeof type === "string" && (type.startsWith("friend") || type === "room_invite")) {
          void get().loadSocial()
        }
      },
      onError: (e) => {
        if (typeof window !== "undefined") toast.error(e.message)
      },
    })
  }

  async function loadLocalRooms(): Promise<void> {
    const locals = await getAllLocalRooms()
    const map: Record<string, StoredRoom> = {}
    for (const r of locals) map[r.roomId] = r
    set({ localRooms: map })
  }

  async function finalizeReady(): Promise<void> {
    set({ status: "ready", connection: relayConnected() ? "online" : "connecting" })
    // 开库兜底：正常路径 login/unlock 已开库；此调用主要覆盖
    // 开发期 HMR 重置 db 模块句柄、或会话恢复流程跳过开库的场景（幂等）。
    const session = get().session
    if (session) await openLocalDB(session.id)
    await loadLocalRooms()
    await get().loadNetdisk()
    await get().loadSocial()
    startRealtime()
    startPruner()
    await get().refreshRooms()
    // 上次房间自动恢复：会话仍在时重新进入即回到上一次浏览的房间
    const last = await getMeta<unknown>(LAST_ROOM_META)
    if (typeof last === "string" && last && get().rooms.some((r) => r.id === last)) {
      await get().openRoom(last)
    }
  }

  /**
   * 发送公共尾段（带中继 ack 回执）：
   * 1) 乐观上行（内存态 sending 行）→ 2) 中继确认 → 3) 确认后才本地加密落库。
   * 失败时保留消息行并标记 failed，用户可重发或丢弃；失败行不入库。
   */
  async function attemptDeliver(room: ServerRoom, text: string): Promise<void> {
    const key = getLocalKey()
    const session = get().session
    if (!key || !session) return
    const id = crypto.randomUUID()
    const createdAt = Date.now()

    // 乐观行：立即显示（仅内存）
    set((s) => ({
      messages: {
        ...s.messages,
        [room.id]: [
          ...(s.messages[room.id] ?? []),
          { id, roomId: room.id, senderId: session.id, senderName: session.username, text, createdAt, status: "sending" },
        ],
      },
    }))

    let ack: SendAck
    try {
      ack = await relayEmitAck<SendAck>("message:send", { id, roomId: room.id, text, createdAt })
    } catch (err) {
      const message = err instanceof Error ? err.message : "发送失败"
      set((s) => ({
        messages: {
          ...s.messages,
          [room.id]: (s.messages[room.id] ?? []).map((m) =>
            m.id === id ? { ...m, status: "failed", error: message } : m
          ),
        },
      }))
      return
    }
    if (!ack.ok) {
      const message = ack.message ?? "发送失败"
      set((s) => ({
        messages: {
          ...s.messages,
          [room.id]: (s.messages[room.id] ?? []).map((m) =>
            m.id === id ? { ...m, status: "failed", error: message } : m
          ),
        },
      }))
      return
    }

    // 中继已确认：本地加密落库 + 房间元数据 + 标记已送达
    const { c, iv } = await encryptJSON(key, { text })
    await putMessage({
      id,
      roomId: room.id,
      senderId: session.id,
      senderName: session.username,
      ciphertext: c,
      iv,
      createdAt,
    })
    const local = get().localRooms[room.id]
    const updated: StoredRoom = {
      ...(local ?? {
        roomId: room.id,
        name: roomDisplayName(room, get().session?.id),
        lastPreview: null,
        lastActivityAt: 0,
      }),
      roomId: room.id,
      lastPreview: { c, iv },
      lastActivityAt: createdAt,
      unreadCount: 0,
    }
    await upsertRoom(updated)
    const preview = previewLabel(text)
    set((s) => ({
      messages: {
        ...s.messages,
        [room.id]: (s.messages[room.id] ?? []).map((m) =>
          m.id === id ? { ...m, status: undefined, error: undefined } : m
        ),
      },
      localRooms: { ...s.localRooms, [room.id]: updated },
      previews: { ...s.previews, [room.id]: preview },
    }))
  }

  function patchUpload(roomId: string, id: string, patch: Partial<UploadItem>): void {
    set((s) => ({
      uploads: {
        ...s.uploads,
        [roomId]: (s.uploads[roomId] ?? []).map((u) => (u.id === id ? { ...u, ...patch } : u)),
      },
    }))
  }

  function dropUpload(roomId: string, id: string): void {
    set((s) => ({
      uploads: {
        ...s.uploads,
        [roomId]: (s.uploads[roomId] ?? []).filter((u) => u.id !== id),
      },
    }))
  }

  /* ---- 星域网盘：任务修补（与房间上传同一套 UploadItem 形状） ---- */
  function patchNetdiskTask(id: string, patch: Partial<UploadItem>): void {
    set((s) => ({
      netdiskTasks: s.netdiskTasks.map((u) => (u.id === id ? { ...u, ...patch } : u)),
    }))
  }

  function dropNetdiskTask(id: string): void {
    set((s) => ({ netdiskTasks: s.netdiskTasks.filter((u) => u.id !== id) }))
  }

  /** 网盘上传核心：加密 → 上传密文 → 清单入库（不发送任何消息） */
  async function runNetdiskUpload(taskId: string, file: File): Promise<void> {
    try {
      let dims: { w: number; h: number } | null = null
      const kind = detectKind(file)
      if (kind !== "file") dims = await readDimensions(file)

      patchNetdiskTask(taskId, { status: "encrypting", progress: 0 })
      const enc = await encryptForTransfer(file)

      patchNetdiskTask(taskId, { status: "uploading", progress: 0 })
      const url = await uploadEncrypted(enc.blob, `nebula-${taskId.slice(0, 8)}.bin`, (p) => {
        // 显示封顶 99%：密文传完≠完成（还有清单入库），避免“100% 却没好”的错觉
        patchNetdiskTask(taskId, { progress: Math.min(p, 0.99) })
      })

      patchNetdiskTask(taskId, { status: "finalizing", progress: 1 })
      const entry: StoredNetdiskFile = {
        id: crypto.randomUUID(),
        name: file.name.slice(0, 120) || "未命名文件",
        size: file.size,
        kind,
        mime: file.type || "",
        url,
        keyB64: enc.keyB64,
        ivB64: enc.ivB64,
        w: dims?.w,
        h: dims?.h,
        uploadedAt: Date.now(),
      }
      await putNetdiskFile(entry)
      dropNetdiskTask(taskId)
      await get().loadNetdisk()
    } catch (err) {
      const message = err instanceof Error ? err.message : "星链传输失败"
      patchNetdiskTask(taskId, { status: "error", error: message })
    }
  }

  /** 文件上传核心：sendFile 与 retryUpload 共用 */
  async function runUpload(room: ServerRoom, uploadId: string, file: File): Promise<void> {
    try {
      // 像素尺寸（图片/视频，失败不阻塞）
      let dims: { w: number; h: number } | null = null
      const kind = detectKind(file)
      if (kind !== "file") dims = await readDimensions(file)

      // 1) 端侧加密：密钥/IV 只存在于本机与消息载荷中
      patchUpload(room.id, uploadId, { status: "encrypting", progress: 0 })
      const enc = await encryptForTransfer(file)

      // 2) 密文经服务端代理上行至中转存储
      patchUpload(room.id, uploadId, { status: "uploading", progress: 0 })
      const url = await uploadEncrypted(enc.blob, `nebula-${uploadId.slice(0, 8)}.bin`, (p) => {
        // 显示封顶 99%：密文传完≠发送完成（还有封包发信），避免“100% 却没好”的错觉
        patchUpload(room.id, uploadId, { progress: Math.min(p, 0.99) })
      })

      // 3) 以消息形式广播解密要素（密钥走中继、密文走存储，两路分离）
      patchUpload(room.id, uploadId, { status: "finalizing", progress: 1 })
      const payload: FilePayload = {
        __nb: 1,
        t: kind,
        n: file.name.slice(0, 120) || "未命名文件",
        s: file.size,
        m: file.type || undefined,
        u: url,
        k: enc.keyB64,
        i: enc.ivB64,
        w: dims?.w,
        h: dims?.h,
      }
      await attemptDeliver(room, buildFileText(payload))
      dropUpload(room.id, uploadId)
    } catch (err) {
      const message = err instanceof Error ? err.message : "星链传输失败"
      // 失败态保留（不自动清除）：用户可重试或移除
      patchUpload(room.id, uploadId, { status: "error", error: message })
    }
  }

  /* ---------------- 对外 actions ---------------- */

  return {
    status: "boot",
    session: null,
    connection: "connecting",
    rooms: [],
    localRooms: {},
    activeRoomId: null,
    roomLoadingId: null,
    messages: {},
    previews: {},
    typing: {},
    uploads: {},
    glassAlpha: DEFAULT_GLASS_ALPHA,
    sidebarOpen: false,
    createRoomOpen: false,
    createRoomTab: "create",
    roomManageOpen: false,
    adminOpen: false,
    settingsOpen: false,
    netdiskOpen: false,
    netdiskFiles: [],
    netdiskTasks: [],
    friendsOpen: false,
    friends: [],
    friendRequests: [],
    friendOutgoing: [],
    friendCode: "",
    roomInvites: [],
    aboutOpen: false,

    boot: async () => {
      // 看门狗：极端环境下（悬挂的 fetch 且浏览器无 AbortSignal.timeout、
      // 或嵌入环境脚本加载异常卡死在 boot）保证界面最终能离开启动屏。
      if (!bootWatchdog) {
        bootWatchdog = setTimeout(() => {
          bootWatchdog = null
          if (useChatStore.getState().status === "boot") {
            set({ status: "login" })
          }
        }, 30_000)
      }
      const leaveBoot = () => {
        if (bootWatchdog) {
          clearTimeout(bootWatchdog)
          bootWatchdog = null
        }
      }
      const alpha = initialGlassAlpha()
      if (typeof document !== "undefined") {
        document.documentElement.style.setProperty("--glass-alpha", String(alpha))
      }
      set({ glassAlpha: alpha })
      try {
        restoreTokens() // iframe 内刷新后从 sessionStorage 恢复令牌（失败走 Cookie 兑底）
        const { user } = await api<{ user: SessionUser }>("/api/auth/me")
        set({ session: user })
        await openLocalDB(user.id)
        if (hasLocalKey()) {
          await finalizeReady()
        } else {
          // 会话保持：从 IndexedDB 恢复“不可导出”的派生密钥（仅本设备可用），
          // 免去会话仍在时重复输入密码；登出时会删除该密钥。
          const saved = await getMeta<unknown>(KDF_KEY_META)
          if (
            typeof CryptoKey !== "undefined" &&
            saved instanceof CryptoKey &&
            saved.usages.includes("decrypt")
          ) {
            setLocalKey(saved)
            await finalizeReady()
          } else {
            set({ status: "unlock" })
          }
        }
      } catch {
        set({ status: "login" })
      } finally {
        leaveBoot()
      }
    },

    login: async (username, password) => {
      const data = await api<{
        user: SessionUser
        tokens?: { accessToken?: unknown; refreshToken?: unknown }
      }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      })
      // 令牌落内存 + sessionStorage：Cookie 被拦截的嵌入场景改用 Bearer 通道
      if (
        typeof data.tokens?.accessToken === "string" &&
        typeof data.tokens?.refreshToken === "string"
      ) {
        setTokens(data.tokens.accessToken, data.tokens.refreshToken)
      }
      const { user } = data
      // 本地密钥派生：PBKDF2 + IndexedDB 内随机 salt；CryptoKey 只留在内存
      await openLocalDB(user.id)
      let salt = await getMeta<string>("kdf-salt")
      if (!salt) {
        salt = randomSaltB64()
        await setMeta("kdf-salt", salt)
      }
      const key = await deriveLocalKey(password, salt)
      setLocalKey(key)
      // 会话保持：非可导出密钥本体存入 IndexedDB（structured clone 支持 CryptoKey；
      // extractable=false 保证任何脚本都无法读出原始密钥字节）
      await setMeta(KDF_KEY_META, key)
      set({ session: user })
      await finalizeReady()
      if (isStorageBlocked()) {
        toast.warning("当前环境限制本地存储，消息仅保留在本会话（刷新后会话内历史丢失）")
      }
    },

    logout: async (opts) => {
      stopPruner()
      disconnectRelay()
      joinedRoomIds.clear()
      typingActive = false
      if (typingStopTimer) {
        clearTimeout(typingStopTimer)
        typingStopTimer = null
      }
      if (opts?.wipeLocal) {
        await deleteAllLocalData()
        try {
          window.localStorage.removeItem(GLASS_KEY)
        } catch {
          /* 忽略 */
        }
      } else {
        // 移除“会话保持”密钥：下次登录需重新输入密码派生
        await deleteMeta(KDF_KEY_META)
        await closeLocalDB()
      }
      clearLocalKey() // 显式丢弃内存中的 CryptoKey 引用
      clearTokens() // 同步丢弃 Bearer 令牌（内存 + sessionStorage）
      try {
        await api("/api/auth/logout", { method: "POST" })
      } catch {
        /* 网络异常时 Cookie 已尽力清除 */
      }
      set({
        status: "login",
        session: null,
        rooms: [],
        localRooms: {},
        activeRoomId: null,
        roomLoadingId: null,
        messages: {},
        previews: {},
        typing: {},
        uploads: {},
        netdiskOpen: false,
        netdiskFiles: [],
        netdiskTasks: [],
        friendsOpen: false,
        friends: [],
        friendRequests: [],
        friendOutgoing: [],
        friendCode: "",
        roomInvites: [],
        aboutOpen: false,
        connection: "connecting",
        sidebarOpen: false,
        createRoomOpen: false,
        roomManageOpen: false,
        adminOpen: false,
        settingsOpen: false,
      })
    },

    refreshRooms: async () => {
      const { rooms } = await api<{ rooms: ServerRoom[] }>("/api/rooms")
      set((s) => {
        // 服务端房间为准：已不在列表中的本地残留（被移出/退出/解散）一并清理
        const ids = new Set(rooms.map((r) => r.id))
        const localRooms: Record<string, StoredRoom> = {}
        for (const [id, rec] of Object.entries(s.localRooms)) {
          if (ids.has(id)) localRooms[id] = rec
        }
        return {
          rooms,
          localRooms,
          activeRoomId: s.activeRoomId && !ids.has(s.activeRoomId) ? null : s.activeRoomId,
        }
      })
      for (const room of rooms) {
        const local = get().localRooms[room.id]
        const display = roomDisplayName(room, get().session?.id)
        if (!local) {
          const record: StoredRoom = {
            roomId: room.id,
            name: display,
            lastPreview: null,
            lastActivityAt: Date.parse(room.createdAt),
            unreadCount: 0,
          }
          await upsertRoom(record)
          set((s) => ({ localRooms: { ...s.localRooms, [room.id]: record } }))
        } else if (local.name !== display) {
          const record = { ...local, name: display }
          await upsertRoom(record)
          set((s) => ({ localRooms: { ...s.localRooms, [room.id]: record } }))
        }
        joinIfNew(room.id)
      }
      // 解密侧栏预览（缺失的才解）
      const key = getLocalKey()
      if (key) {
        for (const room of rooms) {
          if (get().previews[room.id] !== undefined) continue
          const rec = get().localRooms[room.id]
          if (rec?.lastPreview) {
            const dec = await decryptJSON<{ text: string }>(key, rec.lastPreview.c, rec.lastPreview.iv)
            if (dec) set((s) => ({ previews: { ...s.previews, [room.id]: previewLabel(dec.text) } }))
          } else {
            set((s) => ({ previews: { ...s.previews, [room.id]: "" } }))
          }
        }
      }
    },

    openRoom: async (roomId) => {
      // 首开未装载的房间：与 activeRoomId 同步置加载态。
      // 必须在首个 await 之前完成，否则 MessageList 挂载瞬间
      // （无消息且无加载标记）会闪现“尚无讯息”空态。
      const freshOpen = !!roomId && !(roomId in get().messages)
      set(
        freshOpen
          ? { activeRoomId: roomId, sidebarOpen: false, roomLoadingId: roomId }
          : { activeRoomId: roomId, sidebarOpen: false }
      )
      // 记住“上次房间”：重新进入时自动恢复（仍为成员才生效）
      await setMeta(LAST_ROOM_META, roomId)
      if (!roomId) {
        set({ roomLoadingId: null })
        return
      }
      joinIfNew(roomId)
      const key = getLocalKey()
      if (!key) {
        set({ roomLoadingId: null })
        return
      }
      try {
        const stored = await listRoomMessages(roomId)
        const display: DisplayMessage[] = []
        for (const m of stored) {
          const dec = await decryptJSON<{ text: string }>(key, m.ciphertext, m.iv)
          if (dec) {
            display.push({
              id: m.id,
              roomId: m.roomId,
              senderId: m.senderId,
              senderName: m.senderName,
              text: dec.text,
              createdAt: m.createdAt,
            })
          }
        }
        display.sort((a, b) => a.createdAt - b.createdAt)
        const local = get().localRooms[roomId]
        const fallbackRoom = get().rooms.find((r) => r.id === roomId)
        const updated: StoredRoom = {
          ...(local ?? {
            roomId,
            name: fallbackRoom ? roomDisplayName(fallbackRoom, get().session?.id) : "",
            lastPreview: null,
            lastActivityAt: 0,
          }),
          roomId,
          unreadCount: 0,
        }
        await upsertRoom(updated)
        set((s) => ({
          messages: { ...s.messages, [roomId]: display },
          localRooms: { ...s.localRooms, [roomId]: updated },
          previews:
            display.length > 0
              ? { ...s.previews, [roomId]: previewLabel(display[display.length - 1].text) }
              : s.previews,
        }))
      } finally {
        // 仅当没有更新的目标房间时才清除（快速连续切换不误清）
        if (get().activeRoomId === roomId) set({ roomLoadingId: null })
      }
    },

    sendMessage: async (text) => {
      const st = get()
      const room = st.rooms.find((r) => r.id === st.activeRoomId)
      if (!room || !st.session) return
      const trimmed = text.trim()
      if (!trimmed) return
      await attemptDeliver(room, trimmed)
    },

    retrySendMessage: async (roomId, id) => {
      const st = get()
      const room = st.rooms.find((r) => r.id === roomId)
      const msg = (st.messages[roomId] ?? []).find((m) => m.id === id)
      if (!room || !msg || isRecalledText(msg.text)) return
      // 移除旧行，重新走完整投递（新 id / 新时间戳）
      set((s) => ({
        messages: { ...s.messages, [roomId]: (s.messages[roomId] ?? []).filter((m) => m.id !== id) },
      }))
      await attemptDeliver(room, msg.text)
    },

    discardMessage: async (roomId, id) => {
      const st = get()
      const list = st.messages[roomId] ?? []
      const msg = list.find((m) => m.id === id)
      if (!msg) return
      await dbDeleteMessage(id)
      const rest = list.filter((m) => m.id !== id)
      const last = rest[rest.length - 1]
      set((s) => ({
        messages: { ...s.messages, [roomId]: rest },
      }))
      if (msg.createdAt >= (st.localRooms[roomId]?.lastActivityAt ?? 0)) {
        // 删除的是最新一条：同步刷新侧栏预览
        await refreshRoomPreview(roomId, last && !last.status ? last.text : null)
      }
    },

    recallMessage: async (roomId, id) => {
      const st = get()
      if (!st.session) return
      const msg = (st.messages[roomId] ?? []).find((m) => m.id === id)
      if (!msg || msg.senderId !== st.session.id || isRecalledText(msg.text)) return
      // 3 分钟窗口：超时直接拒绝（服务端中继同样强制，此处提前拦截给用户明确反馈）
      if (Date.now() - msg.createdAt > RECALL_WINDOW_MS) {
        toast.error("消息发送已超过 3 分钟，无法撤回")
        return
      }
      // 本地立即墓碑化（乐观撤回）
      await applyRecall({ id, roomId, at: Date.now() }, { skipSenderCheck: true })
      // 广播撤回（携带消息时间戳供中继窗口校验；带一次限流自动重试）
      const send = () =>
        relayEmitAck<SendAck>("message:recall", { id, roomId, createdAt: msg.createdAt })
      try {
        let ack = await send()
        if (!ack.ok && ack.code === "rate_limited") {
          await new Promise((r) => setTimeout(r, 2200))
          ack = await send()
        }
        if (!ack.ok) throw new Error(ack.message ?? "撤回未送达")
      } catch (err) {
        const message = err instanceof Error ? err.message : ""
        if (message.includes("3 分钟")) {
          toast.error(message)
        } else {
          toast.warning("撤回已在本地生效，但未能送达其他成员（将在其上线后重试）")
        }
      }
    },

    sendFile: async (file) => {
      const st = get()
      const room = st.rooms.find((r) => r.id === st.activeRoomId)
      if (!room || !st.session) return
      if (file.size > MAX_FILE_SIZE) {
        toast.error("文件超过 100 MB 星链载荷上限")
        return
      }
      if (file.size === 0) {
        toast.error("空文件无法发送")
        return
      }
      if (!relayConnected()) {
        toast.error("连接已断开，请等待重连后重试")
        return
      }

      const uploadId = crypto.randomUUID()
      const item: UploadItem = {
        id: uploadId,
        name: file.name || "未命名文件",
        size: file.size,
        kind: detectKind(file),
        progress: 0,
        status: "encrypting",
        file,
      }
      set((s) => ({
        uploads: {
          ...s.uploads,
          [room.id]: [...(s.uploads[room.id] ?? []), item],
        },
      }))
      await runUpload(room, uploadId, file)
    },

    retryUpload: async (roomId, uploadId) => {
      const st = get()
      const room = st.rooms.find((r) => r.id === roomId)
      const item = (st.uploads[roomId] ?? []).find((u) => u.id === uploadId)
      if (!room || !item?.file) return
      if (!relayConnected()) {
        toast.error("连接已断开，请等待重连后重试")
        return
      }
      patchUpload(roomId, uploadId, { status: "encrypting", progress: 0, error: undefined })
      await runUpload(room, uploadId, item.file)
    },

    dismissUpload: (roomId, uploadId) => {
      dropUpload(roomId, uploadId)
    },

    createRoom: async (name, memberUsernames) => {
      const { room, invited } = await api<{ room: ServerRoom; invited: number }>("/api/rooms", {
        method: "POST",
        body: JSON.stringify({ name, memberUsernames }),
      })
      set((s) => ({ rooms: [room, ...s.rooms] }))
      joinIfNew(room.id)
      await get().openRoom(room.id)
      return { room, invited }
    },

    joinRoomByCode: async (code) => {
      const { room } = await api<{ room: ServerRoom }>("/api/rooms/join", {
        method: "POST",
        body: JSON.stringify({ code }),
      })
      set((s) => ({
        rooms: s.rooms.some((r) => r.id === room.id) ? s.rooms : [room, ...s.rooms],
      }))
      joinIfNew(room.id)
      await get().openRoom(room.id)
      return room
    },

    updateAvatar: async (avatar) => {
      await api("/api/users/me", { method: "PATCH", body: JSON.stringify({ avatar }) })
      const session = get().session
      if (session) set({ session: { ...session, avatar } })
      // 房间成员列表中的本人头像同步刷新
      await get().refreshRooms()
    },

    refreshSession: async () => {
      const { user } = await api<{ user: SessionUser }>("/api/auth/me")
      set({ session: user })
      await get().refreshRooms()
    },

    renameRoom: async (roomId, name) => {
      await api(`/api/rooms/${roomId}`, { method: "PATCH", body: JSON.stringify({ name }) })
      await get().refreshRooms()
    },

    setRoomAnnouncement: async (roomId, text) => {
      await api(`/api/rooms/${roomId}`, {
        method: "PATCH",
        body: JSON.stringify(text === null ? { clearAnnouncement: true } : { announcement: text }),
      })
      await get().refreshRooms()
    },

    addRoomMembers: async (roomId, usernames) => {
      const r = await api<{ added: { username: string }[]; invited: number; invitedUsers?: { username: string }[] }>(
        `/api/rooms/${roomId}/members`,
        {
          method: "POST",
          body: JSON.stringify({ usernames }),
        }
      )
      await get().refreshRooms()
      // 同意制结果反馈：管理员直加入 vs 普通房主已发邀请
      const direct = (r.added ?? []).map((u) => u.username)
      const invitedNames = (r.invitedUsers ?? []).map((u) => u.username)
      if (direct.length > 0) toast.success(`已添加成员：${direct.join("、")}`)
      if (invitedNames.length > 0)
        toast.success(`已发送邀请：${invitedNames.join("、")}（对方同意后入房）`)
    },

    removeRoomMember: async (roomId, userId) => {
      await api(`/api/rooms/${roomId}/members?userId=${encodeURIComponent(userId)}`, {
        method: "DELETE",
      })
      await get().refreshRooms()
    },

    leaveRoom: async (roomId) => {
      await api(`/api/rooms/${roomId}/leave`, { method: "POST" })
      leaveRoomDomain(roomId)
      await get().refreshRooms()
    },

    dissolveRoom: async (roomId) => {
      await api(`/api/rooms/${roomId}`, { method: "DELETE" })
      leaveRoomDomain(roomId)
      await get().refreshRooms()
    },

    emitTyping: (isTyping) => {
      const st = get()
      const roomId = st.activeRoomId
      if (!roomId || !relayConnected()) return
      if (isTyping) {
        if (!typingActive) {
          typingActive = true
          relayEmit("typing", { roomId, isTyping: true })
        }
        if (typingStopTimer) clearTimeout(typingStopTimer)
        typingStopTimer = setTimeout(() => {
          typingActive = false
          if (get().activeRoomId === roomId) relayEmit("typing", { roomId, isTyping: false })
        }, 3000)
      } else {
        if (typingActive) {
          typingActive = false
          relayEmit("typing", { roomId, isTyping: false })
        }
        if (typingStopTimer) {
          clearTimeout(typingStopTimer)
          typingStopTimer = null
        }
      }
    },

    tickTyping: () => {
      const now = Date.now()
      const typing = get().typing
      let changed = false
      const next: Record<string, Record<string, TypingEntry>> = {}
      for (const [roomId, users] of Object.entries(typing)) {
        if (Object.keys(users).length === 0) continue
        const kept: Record<string, TypingEntry> = {}
        for (const [userId, entry] of Object.entries(users)) {
          if (entry.expiresAt > now) kept[userId] = entry
          else changed = true
        }
        if (Object.keys(kept).length > 0) next[roomId] = kept
        else changed = true
      }
      if (changed) set({ typing: next })
    },

    setGlassAlpha: (v) => {
      set({ glassAlpha: v })
      if (typeof document !== "undefined") {
        document.documentElement.style.setProperty("--glass-alpha", String(v))
      }
      try {
        window.localStorage.setItem(GLASS_KEY, String(v))
      } catch {
        /* 隐私模式下忽略 */
      }
    },

    setSidebarOpen: (v) => set({ sidebarOpen: v }),
    setCreateRoomOpen: (v) => set({ createRoomOpen: v }),
    setCreateRoomTab: (v) => set({ createRoomTab: v }),
    setRoomManageOpen: (v) => set({ roomManageOpen: v }),
    setAdminOpen: (v) => set({ adminOpen: v }),
    setSettingsOpen: (v) => set({ settingsOpen: v }),

    setNetdiskOpen: (v) => set({ netdiskOpen: v }),

    loadNetdisk: async () => {
      const files = await listNetdiskFiles()
      set({ netdiskFiles: files })
    },

    netdiskUpload: async (file) => {
      if (file.size > MAX_FILE_SIZE) {
        toast.error("文件超过 100 MB 星链载荷上限")
        return
      }
      if (file.size === 0) {
        toast.error("空文件无法上传")
        return
      }
      const taskId = crypto.randomUUID()
      const item: UploadItem = {
        id: taskId,
        name: file.name || "未命名文件",
        size: file.size,
        kind: detectKind(file),
        progress: 0,
        status: "encrypting",
        file,
      }
      set((s) => ({ netdiskTasks: [...s.netdiskTasks, item] }))
      await runNetdiskUpload(taskId, file)
    },

    netdiskRetry: async (taskId) => {
      const item = get().netdiskTasks.find((u) => u.id === taskId)
      if (!item?.file) return
      patchNetdiskTask(taskId, { status: "encrypting", progress: 0, error: undefined })
      await runNetdiskUpload(taskId, item.file)
    },

    netdiskDismiss: (taskId) => {
      dropNetdiskTask(taskId)
    },

    netdiskRemove: async (id) => {
      await deleteNetdiskFile(id)
      await get().loadNetdisk()
    },

    netdiskSend: async (id, roomId) => {
      const st = get()
      const room = st.rooms.find((r) => r.id === roomId)
      const entry = st.netdiskFiles.find((f) => f.id === id)
      if (!room || !entry) return
      if (!relayConnected()) {
        toast.error("连接已断开，请等待重连后重试")
        return
      }
      const payload: FilePayload = {
        __nb: 1,
        t: entry.kind,
        n: entry.name,
        s: entry.size,
        m: entry.mime || undefined,
        u: entry.url,
        k: entry.keyB64,
        i: entry.ivB64,
        w: entry.w,
        h: entry.h,
      }
      await attemptDeliver(room, buildFileText(payload))
    },

    /* ---------------- 星友与邀请 ---------------- */

    setFriendsOpen: (v) => set({ friendsOpen: v }),

    loadSocial: async () => {
      const session = get().session
      if (!session) return
      try {
        const f = await api<{
          friendCode: string
          friends: FriendInfo[]
          incoming: FriendRequestInfo[]
          outgoing: FriendOutgoingInfo[]
        }>("/api/friends")
        const inv = await api<{ invitations: RoomInviteInfo[] }>("/api/invitations")
        set({
          friendCode: f.friendCode,
          friends: f.friends,
          friendRequests: f.incoming,
          friendOutgoing: f.outgoing,
          roomInvites: inv.invitations,
        })
      } catch {
        /* 未登录 / 网络异常：保留现有列表 */
      }
    },

    sendFriendRequest: async (target) => {
      const r = await api<{ status: string; message: string }>("/api/friends/request", {
        method: "POST",
        body: JSON.stringify(target),
      })
      await get().loadSocial()
      return r.message
    },

    respondFriendRequest: async (id, accept) => {
      await api("/api/friends/respond", { method: "POST", body: JSON.stringify({ id, accept }) })
      await get().loadSocial()
      // 同意后自动开启私人对话：房间列表即刻出现对话入口
      if (accept) await get().refreshRooms()
    },

    removeFriend: async (userId) => {
      await api(`/api/friends/remove?userId=${encodeURIComponent(userId)}`, { method: "DELETE" })
      await get().loadSocial()
      // 私人对话房间已随星友关系关闭（服务端删除 + dm_closed 通知）
      await get().refreshRooms()
    },

    respondRoomInvite: async (id, accept) => {
      const r = await api<{ roomName?: string }>("/api/invitations/respond", {
        method: "POST",
        body: JSON.stringify({ id, accept }),
      })
      await get().loadSocial()
      await get().refreshRooms()
      if (accept && r.roomName) toast.success(`已加入房间「${r.roomName}」`)
    },

    setAboutOpen: (v) => set({ aboutOpen: v }),

    /* ---------------- 数据导出 / 导入 ---------------- */

    exportData: async (password) => {
      const key = getLocalKey()
      const session = get().session
      if (!key || !session) throw new Error("本地密钥未就绪")
      if (password.length < 8) throw new Error("导出口令至少 8 位")

      // 收集全部房间的本地消息（解密为明文）+ 网盘清单
      const rooms = get().rooms
      const messages: ExportedMessage[] = []
      for (const room of rooms) {
        const stored = await listRoomMessages(room.id)
        for (const m of stored) {
          const dec = await decryptJSON<{ text: string }>(key, m.ciphertext, m.iv)
          if (!dec) continue
          messages.push({
            id: m.id,
            roomId: m.roomId,
            senderId: m.senderId,
            senderName: m.senderName,
            text: dec.text,
            createdAt: m.createdAt,
          })
        }
      }
      const bundle: ExportBundle = {
        format: "nebula-export",
        version: 1,
        exportedAt: Date.now(),
        username: session.username,
        messages,
        netdisk: get().netdiskFiles,
      }
      const blob = await buildExportBlob(bundle, password)
      const stamp = new Date().toISOString().slice(0, 10)
      const { saveBlob } = await import("./fileTransfer")
      saveBlob(blob, `nebula-backup-${stamp}.nebula`)
      toast.success(`已导出 ${messages.length} 条消息与 ${bundle.netdisk.length} 个网盘清单`)
    },

    importData: async (file, password) => {
      const key = getLocalKey()
      if (!key) throw new Error("本地密钥未就绪")
      if (importLooksTooLarge(file)) throw new Error("文件过大（>96MB），请检查是否选错了文件")

      const bundle = await parseImportFile(file, password)

      // 合并策略：同 id 消息已存在则跳过（保住本机撤回墓碑/删除状态），网盘同 id 跳过
      let msgNew = 0
      let msgSkipped = 0
      for (const m of bundle.messages) {
        if (
          typeof m?.id !== "string" ||
          typeof m?.roomId !== "string" ||
          typeof m?.senderId !== "string" ||
          typeof m?.text !== "string" ||
          typeof m?.createdAt !== "number"
        ) {
          continue
        }
        const exists = await getMessage(m.id)
        if (exists) {
          msgSkipped += 1
          continue
        }
        const { c, iv } = await encryptJSON(key, { text: m.text })
        await putMessage({
          id: m.id,
          roomId: m.roomId,
          senderId: m.senderId,
          senderName: typeof m.senderName === "string" ? m.senderName : "",
          ciphertext: c,
          iv,
          createdAt: m.createdAt,
        })
        msgNew += 1
      }

      let diskNew = 0
      const existingDisk = new Set(get().netdiskFiles.map((f) => f.id))
      for (const f of bundle.netdisk) {
        if (!f || typeof f.id !== "string" || typeof f.url !== "string") continue
        if (existingDisk.has(f.id)) continue
        await putNetdiskFile(f)
        diskNew += 1
      }

      // 刷新内存态：网盘清单 + 当前已打开房间的消息视图
      await get().loadNetdisk()
      const active = get().activeRoomId
      if (active) {
        // openRoom 会重新拉取并解密该房间全部消息（含刚导入的）
        set((s) => {
          const messages = { ...s.messages }
          delete messages[active]
          return { messages }
        })
        await get().openRoom(active)
      }
      toast.success(`导入完成：新增 ${msgNew} 条消息、${diskNew} 个网盘清单${msgSkipped > 0 ? `（跳过已存在 ${msgSkipped} 条）` : ""}`)
    },
  }
})
