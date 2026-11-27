"use client"

import { openDB, type DBSchema, type IDBPDatabase } from "idb"

/**
 * IndexedDB 封装（每用户一个独立库 nebula-<userId>）：
 * - messages: { id(uuid), roomId, senderId, senderName, ciphertext, iv, createdAt }，按 [roomId, createdAt] 建索引
 * - rooms:    { roomId, name, lastPreview(密文), lastActivityAt, unreadCount }
 * - contacts: { userId, displayName, publicKeyFingerprint }（为后续 E2EE 公钥交换预留）
 * - meta:     { key, value }（存 KDF salt、以及“会话保持”用的非可导出 CryptoKey）
 * - netdisk:  { id, name, size, kind, mime, url, keyB64, ivB64, w, h, uploadedAt }
 *             星域网盘清单（端侧加密文件的解密要素只在本机；远端仅存密文）
 */

export interface StoredMessage {
  id: string
  roomId: string
  senderId: string
  senderName: string
  ciphertext: string
  iv: string
  createdAt: number
}

export interface StoredRoom {
  roomId: string
  name: string
  lastPreview: { c: string; iv: string } | null
  lastActivityAt: number
  unreadCount: number
}

export interface StoredContact {
  userId: string
  displayName: string
  publicKeyFingerprint: string | null
}

/** 星域网盘条目：密文直链 + 本机持有的解密要素（不离开本设备，除非主动发给房间） */
export interface StoredNetdiskFile {
  id: string
  name: string
  size: number
  kind: FileKindAlias
  mime: string
  /** 密文直链（星域中转存储） */
  url: string
  keyB64: string
  ivB64: string
  w?: number
  h?: number
  uploadedAt: number
}

type FileKindAlias = "image" | "video" | "file"

interface NebulaDB extends DBSchema {
  messages: { key: string; value: StoredMessage; indexes: { "by-room": [string, number] } }
  rooms: { key: string; value: StoredRoom }
  contacts: { key: string; value: StoredContact }
  meta: { key: string; value: unknown }
  netdisk: { key: string; value: StoredNetdiskFile }
}

let dbp: IDBPDatabase<NebulaDB> | null = null
// 嵌入式上下文（iframe / 隐私模式）可能完全禁用 IndexedDB：
// 此时降级为“仅内存模式”，所有持久化操作变为 no-op，实时聊天仍可用。
let storageBlocked = false
// 最近一次成功开库的用户：开发期 HMR 会整体重置模块状态（dbp/lastUserId 双双归零），
// 因此再落一份到 sessionStorage（标签页级、HMR 不清除），凭它可在句柄丢失后自动重开，
// 避免“写入库在无感中退化为 no-op 造成静默丢失”。
const DB_USER_KEY = "nebula:db-user"
let lastUserId: string | null = null

function rememberDbUser(userId: string | null): void {
  try {
    if (userId) sessionStorage.setItem(DB_USER_KEY, userId)
    else sessionStorage.removeItem(DB_USER_KEY)
  } catch {
    /* 存储被禁环境忽略 */
  }
}

function recallDbUser(): string | null {
  try {
    return sessionStorage.getItem(DB_USER_KEY)
  } catch {
    return null
  }
}

export function isStorageBlocked(): boolean {
  return storageBlocked
}

export async function openLocalDB(userId: string): Promise<void> {
  if (dbp || storageBlocked) return
  try {
    // 个别沙箱化嵌入环境的 IndexedDB.open 会既不成功也不失败（悬挂），
    // 用 4 秒竞速兜底：超时即降级内存模式，保证登录/启动流程永不卡死。
    const opening = openDB<NebulaDB>(`nebula-${userId}`, 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          const messages = db.createObjectStore("messages", { keyPath: "id" })
          messages.createIndex("by-room", ["roomId", "createdAt"])
          db.createObjectStore("rooms", { keyPath: "roomId" })
          db.createObjectStore("contacts", { keyPath: "userId" })
          db.createObjectStore("meta")
        }
        if (oldVersion < 2) {
          db.createObjectStore("netdisk", { keyPath: "id" })
        }
      },
    })
    // 超时后 opening 仍可能迟到 settle：吞掉迟到的拒绝，避免 unhandled rejection
    opening.catch(() => {})
    dbp = await Promise.race([
      opening,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("IndexedDB open timeout")), 4000)
      ),
    ])
    lastUserId = userId
    rememberDbUser(userId)
  } catch (e) {
    dbp = null
    storageBlocked = true
    console.warn("[nebula] IndexedDB 不可用，已降级为仅内存模式（消息不会持久化）", e)
  }
}

/** 取可用句柄：若因 HMR 等原因丢失且历史上开过库，则自动重开一次 */
async function ensureDb(): Promise<IDBPDatabase<NebulaDB> | null> {
  if (dbp || storageBlocked) return dbp
  const userId = lastUserId ?? recallDbUser()
  if (!userId) return null
  lastUserId = userId
  await openLocalDB(userId)
  return dbp
}

export async function closeLocalDB(): Promise<void> {
  dbp?.close()
  dbp = null
}

// 账户重置路径：删除当前 origin 下本应用的全部 IndexedDB 库（含其他账户残留数据）
export async function deleteAllLocalData(): Promise<void> {
  await closeLocalDB()
  lastUserId = null
  try {
    if (typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases()
      for (const info of dbs) {
        if (info.name && info.name.startsWith("nebula-")) indexedDB.deleteDatabase(info.name)
      }
    }
  } catch {
    /* 存储被禁的环境无可删除 */
  }
  // 注：不支持 databases() 枚举的旧浏览器至少已在调用方关闭当前句柄；Chrome/Edge/Firefox 均已支持
}

/* ---- 以下封装在存储被禁时全部安全降级：读返回空、写 no-op ----
   （均经 ensureDb：HMR 等场景句柄丢失时自动重开） */

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return ((await ensureDb())?.get("meta", key)) as T | undefined
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await ensureDb())?.put("meta", value, key)
}

export async function deleteMeta(key: string): Promise<void> {
  await (await ensureDb())?.delete("meta", key)
}

export async function putMessage(m: StoredMessage): Promise<void> {
  await (await ensureDb())?.put("messages", m)
}

/** 本地删除一条消息（仅影响本设备） */
export async function deleteMessage(id: string): Promise<void> {
  await (await ensureDb())?.delete("messages", id)
}

/** 按 id 取单条消息（撤回定位用） */
export async function getMessage(id: string): Promise<StoredMessage | undefined> {
  return (await ensureDb())?.get("messages", id)
}

export async function listRoomMessages(roomId: string): Promise<StoredMessage[]> {
  return (
    (await (await ensureDb())?.getAllFromIndex(
      "messages",
      "by-room",
      IDBKeyRange.bound([roomId, -Infinity], [roomId, Infinity])
    )) ?? []
  )
}

export async function upsertRoom(r: StoredRoom): Promise<void> {
  await (await ensureDb())?.put("rooms", r)
}

export async function getAllLocalRooms(): Promise<StoredRoom[]> {
  return ((await (await ensureDb())?.getAll("rooms")) ?? []) as StoredRoom[]
}

export async function upsertContact(c: StoredContact): Promise<void> {
  await (await ensureDb())?.put("contacts", c)
}

export async function listContacts(): Promise<StoredContact[]> {
  return ((await (await ensureDb())?.getAll("contacts")) ?? []) as StoredContact[]
}

/* ---------------- 星域网盘 ---------------- */

export async function putNetdiskFile(f: StoredNetdiskFile): Promise<void> {
  await (await ensureDb())?.put("netdisk", f)
}

export async function listNetdiskFiles(): Promise<StoredNetdiskFile[]> {
  return ((await (await ensureDb())?.getAll("netdisk")) ?? []).sort((a, b) => b.uploadedAt - a.uploadedAt)
}

export async function deleteNetdiskFile(id: string): Promise<void> {
  await (await ensureDb())?.delete("netdisk", id)
}
