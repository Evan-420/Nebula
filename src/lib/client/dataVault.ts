"use client"

import type { StoredNetdiskFile } from "./db"

/**
 * 数据保险箱（导出 / 导入容器）：
 * - 导出：聊天记录（明文 JSON）+ 网盘清单 → AES-256-GCM 加密（PBKDF2 派生密钥）
 *   → 二进制容器下载。离开本机的一切都要求口令加密，与消息本体同等级保护。
 * - 容器格式（二进制，紧凑）：
 *   magic "NEBX"(4B) + 版本 u16 LE + kdf 迭代 u32 LE + salt(16B) + iv(12B) + 密文
 * - 导入：解密 → 校验结构 → 合并进本机 IndexedDB（已有同 id 记录不覆盖，
 *   保住撤回墓碑与本地删除）。
 */

export const VAULT_MAGIC = 0x4e_45_42_58 // "NEBX"
export const VAULT_VERSION = 1
const KDF_ITERATIONS = 310_000

export interface ExportedMessage {
  id: string
  roomId: string
  senderId: string
  senderName: string
  text: string
  createdAt: number
}

export interface ExportBundle {
  format: "nebula-export"
  version: number
  exportedAt: number
  username: string
  messages: ExportedMessage[]
  netdisk: StoredNetdiskFile[]
}

/* ---------------- PBKDF2 + AES-GCM（与本地消息库同规格） ---------------- */

async function deriveVaultKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, [
    "deriveKey",
  ])
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: KDF_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

/* ---------------- 导出 ---------------- */

export async function buildExportBlob(bundle: ExportBundle, password: string): Promise<Blob> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveVaultKey(password, salt)
  const plain = new TextEncoder().encode(JSON.stringify(bundle))
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)

  // 布局：magic(4) + version(2) + iterations(4) + salt(16) + iv(12) = 38B 头
  const head = new ArrayBuffer(38)
  const dv = new DataView(head)
  dv.setUint32(0, VAULT_MAGIC, false)
  dv.setUint16(4, VAULT_VERSION, false)
  dv.setUint32(6, KDF_ITERATIONS, false)
  const headBytes = new Uint8Array(head)
  headBytes.set(salt, 10)
  headBytes.set(iv, 26)

  return new Blob([headBytes, new Uint8Array(cipher)], { type: "application/octet-stream" })
}

/* ---------------- 导入 ---------------- */

export class VaultError extends Error {}

export async function parseImportFile(file: File, password: string): Promise<ExportBundle> {
  const buf = new Uint8Array(await file.arrayBuffer())
  if (buf.length < 38 + 16) throw new VaultError("文件不是有效的 NEBULA 导出容器")
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, false) !== VAULT_MAGIC) throw new VaultError("文件不是有效的 NEBULA 导出容器")
  const version = dv.getUint16(4, false)
  if (version !== VAULT_VERSION) throw new VaultError(`不支持的容器版本（v${version}）`)
  const iterations = dv.getUint32(6, false)
  if (iterations < 1 || iterations > 2_000_000) throw new VaultError("容器 KDF 参数异常")
  const salt = buf.slice(10, 26)
  const iv = buf.slice(26, 38)
  const cipher = buf.slice(38)

  let plain: ArrayBuffer
  const key = await deriveVaultKey(password, salt)
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher)
  } catch {
    throw new VaultError("口令错误或文件已损坏")
  }

  let bundle: unknown
  try {
    bundle = JSON.parse(new TextDecoder().decode(plain))
  } catch {
    throw new VaultError("容器内容解析失败")
  }
  const b = bundle as Partial<ExportBundle>
  if (
    b?.format !== "nebula-export" ||
    !Array.isArray(b.messages) ||
    !Array.isArray(b.netdisk)
  ) {
    throw new VaultError("容器结构不完整")
  }
  return b as ExportBundle
}

/** 载荷体积预检（防超大容器把内存打爆：上限 64MB 明文） */
export function importLooksTooLarge(file: File): boolean {
  return file.size > 96 * 1024 * 1024
}
