"use client"

/**
 * 本地静态加密核心：
 * - AES-256-GCM 加密 IndexedDB 中的每条消息记录；每条记录独立随机 12 字节 IV
 *   （GCM 同一密钥下 IV 重用会灾难性破坏安全性，因此绝不复用）。
 * - 密钥由用户密码经 PBKDF2-SHA256（310,000 次迭代）+ 随机 salt 派生；
 *   salt 存 IndexedDB meta，派生出的 CryptoKey 只存在于内存模块变量中，
 *   不序列化、不写入任何持久化存储，登出时显式置空引用。
 */

const PBKDF2_ITERATIONS = 310_000

let memoryKey: CryptoKey | null = null

export function hasLocalKey(): boolean {
  return memoryKey !== null
}

export function getLocalKey(): CryptoKey | null {
  return memoryKey
}

export function setLocalKey(key: CryptoKey | null): void {
  memoryKey = key
}

export function clearLocalKey(): void {
  memoryKey = null
}

export function randomSaltB64(): string {
  return bytesToB64(crypto.getRandomValues(new Uint8Array(16)))
}

export async function deriveLocalKey(password: string, saltB64: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFKC")),
    "PBKDF2",
    false,
    ["deriveKey"]
  )
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false, // extractable = false：派生密钥不可导出，缩小泄漏面
    ["encrypt", "decrypt"]
  )
}

export interface CipherRecord {
  c: string
  iv: string
}

export async function encryptJSON(key: CryptoKey, value: unknown): Promise<CipherRecord> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(value))
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext)
  return { c: bytesToB64(new Uint8Array(ciphertext)), iv: bytesToB64(iv) }
}

export async function decryptJSON<T>(key: CryptoKey, c: string, iv: string): Promise<T | null> {
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(iv) }, key, b64ToBytes(c))
    return JSON.parse(new TextDecoder().decode(plaintext)) as T
  } catch {
    // GCM 认证标签校验失败（密钥不符/数据被篡改）：静默拒绝，不泄露调试信息
    return null
  }
}

export function bytesToB64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
