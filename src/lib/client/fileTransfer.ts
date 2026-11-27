"use client"

import { b64ToBytes, bytesToB64 } from "./crypto"
import { getAccessToken, tryRefresh } from "./api"

/**
 * 文件级端到端传输核心（星链中转通道）：
 * - 发送端：为每个文件生成一次性 AES-256-GCM 密钥（32B）+ 随机 IV（12B），
 *   明文在浏览器内完成加密，仅密文离开本机。
 * - 载体：密文经应用服务端代理上传至外部中转存储（服务端只搬运密文、
 *   只负责生成其要求的签名令牌，签名密钥绝不进入前端 bundle）。
 * - 消息面：解密密钥 + IV + 密文直链以消息正文形式经中继广播 ——
 *   中继看得到密钥但永远看不到密文；中转存储看得到密文但拿不到密钥，
 *   两者任一单独被攻破均无法还原文件。
 * - 接收端：拉取密文 → 本地解密 → Blob 展示 / 下载，全程不出浏览器。
 */

/** 单文件上限（与中转存储一致）：100 MB */
export const MAX_FILE_SIZE = 100 * 1024 * 1024

export type FileKind = "image" | "video" | "file"

/** 文件消息正文载荷（序列化为消息 text，v1 格式） */
export interface FilePayload {
  __nb: 1
  /** 介质类型 */
  t: FileKind
  /** 原始文件名 */
  n: string
  /** 原始字节数 */
  s: number
  /** MIME（可为空，如部分容器格式） */
  m?: string
  /** 密文直链 */
  u: string
  /** base64(32B AES-GCM 原始密钥) */
  k: string
  /** base64(12B IV) */
  i: string
  /** 图片/视频像素宽（可选） */
  w?: number
  /** 图片/视频像素高（可选） */
  h?: number
}

const FILE_MARKER = '{"__nb":1'

/** 撤回墓碑标记（替换原正文存入 IndexedDB，两端一致） */
export const RECALLED_TEXT = '{"__nb_rc":1}'
export function isRecalledText(text: string): boolean {
  return text === RECALLED_TEXT || text.startsWith('{"__nb_rc":')
}

const VIDEO_EXT = new Set([
  "mp4", "webm", "mkv", "mov", "avi", "m4v", "flv", "wmv", "rmvb", "mpg", "mpeg", "3gp", "ts", "m2ts", "vob", "f4v", "asf",
])
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "ico", "tiff"])
const AUDIO_EXT = new Set(["mp3", "wav", "flac", "ogg", "oga", "m4a", "aac", "opus", "wma", "aiff", "mid", "midi"])
const TEXT_EXT = new Set([
  "txt", "md", "markdown", "json", "log", "csv", "tsv", "xml", "yml", "yaml", "ini", "conf", "config", "toml",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "kts", "c", "h", "cpp", "hpp",
  "cs", "php", "sh", "bash", "zsh", "sql", "html", "htm", "css", "scss", "less", "vue", "svelte",
])

/** 文档/媒体可预览类型（网盘与消息气泡共用） */
export type PreviewKind = "image" | "video" | "audio" | "pdf" | "text" | "other"

/** 依据文件名 + MIME 判断可否内嵌预览及预览方式 */
export function previewKind(name: string, mime?: string): PreviewKind {
  const m = (mime ?? "").toLowerCase()
  if (m.startsWith("image/")) return "image"
  if (m.startsWith("video/")) return "video"
  if (m.startsWith("audio/")) return "audio"
  if (m === "application/pdf") return "pdf"
  if (m.startsWith("text/") || m === "application/json" || m === "application/xml") return "text"
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  const base = name.toLowerCase()
  if (IMAGE_EXT.has(ext)) return "image"
  if (VIDEO_EXT.has(ext)) return "video"
  if (AUDIO_EXT.has(ext)) return "audio"
  if (ext === "pdf") return "pdf"
  if (TEXT_EXT.has(ext) || base === "dockerfile" || base === "makefile" || base === ".gitignore" || base === ".env") {
    return "text"
  }
  return "other"
}

export function detectKind(file: { name: string; type: string }): FileKind {
  if (file.type.startsWith("image/")) return "image"
  if (file.type.startsWith("video/")) return "video"
  const ext = file.name.split(".").pop()?.toLowerCase() ?? ""
  if (IMAGE_EXT.has(ext)) return "image"
  if (VIDEO_EXT.has(ext)) return "video"
  return "file"
}

export function buildFileText(p: FilePayload): string {
  return JSON.stringify(p)
}

/** 非文件消息返回 null；格式异常按普通文本处理 */
export function parseFileText(text: string): FilePayload | null {
  if (!text.startsWith(FILE_MARKER)) return null
  try {
    const v = JSON.parse(text) as FilePayload
    if (v?.__nb !== 1 || typeof v.u !== "string" || typeof v.k !== "string" || typeof v.i !== "string") return null
    return v
  } catch {
    return null
  }
}

/** 侧栏/预览用摘要文案 */
export function previewLabel(text: string): string {
  if (isRecalledText(text)) return "[已撤回]"
  const p = parseFileText(text)
  if (!p) return text
  if (p.t === "image") return "[图片]"
  if (p.t === "video") return "[视频]"
  return `[文件] ${p.n}`
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/* ---------------- 加密 / 解密 ---------------- */

export interface EncryptedFile {
  /** 密文（application/octet-stream，含 GCM 认证标签） */
  blob: Blob
  keyB64: string
  ivB64: string
}

export async function encryptForTransfer(file: File): Promise<EncryptedFile> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = await file.arrayBuffer()
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)
  const raw = await crypto.subtle.exportKey("raw", key)
  return {
    blob: new Blob([cipher], { type: "application/octet-stream" }),
    keyB64: bytesToB64(new Uint8Array(raw)),
    ivB64: bytesToB64(iv),
  }
}

/** 拉取密文：优先直连介质直链；被浏览器策略/未知主机拦截时回退同源代理 */
async function fetchCipher(directUrl: string): Promise<ArrayBuffer> {
  try {
    const res = await fetch(directUrl, { mode: "cors", cache: "default" })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.arrayBuffer()
  } catch {
    const proxied = await fetch(`/api/files/fetch?u=${encodeURIComponent(directUrl)}`)
    if (!proxied.ok) throw new Error(`介质节点响应异常（${proxied.status}）`)
    return await proxied.arrayBuffer()
  }
}

/** 拉取密文直链并解密为可展示/可下载的 Blob（仅需直链 + 密钥 + IV 三要素） */
export async function fetchAndDecrypt(p: Pick<FilePayload, "u" | "k" | "i" | "m">): Promise<Blob> {
  const cipher = await fetchCipher(p.u)
  const key = await crypto.subtle.importKey("raw", b64ToBytes(p.k), { name: "AES-GCM" }, false, ["decrypt"])
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(p.i) }, key, cipher)
  return new Blob([plain], { type: p.m && p.m !== "" ? p.m : "application/octet-stream" })
}

/** 读取图片/视频原始像素尺寸（失败返回 null，不阻塞发送） */
export function readDimensions(file: File): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const kind = detectKind(file)
    if (kind === "file") return resolve(null)
    const url = URL.createObjectURL(file)
    const done = (v: { w: number; h: number } | null) => {
      URL.revokeObjectURL(url)
      resolve(v)
    }
    const timer = setTimeout(() => done(null), 4000)
    if (kind === "image") {
      const img = new Image()
      img.onload = () => {
        clearTimeout(timer)
        done({ w: img.naturalWidth, h: img.naturalHeight })
      }
      img.onerror = () => {
        clearTimeout(timer)
        done(null)
      }
      img.src = url
    } else {
      const video = document.createElement("video")
      video.preload = "metadata"
      video.onloadedmetadata = () => {
        clearTimeout(timer)
        done({ w: video.videoWidth, h: video.videoHeight })
      }
      video.onerror = () => {
        clearTimeout(timer)
        done(null)
      }
      video.src = url
    }
  })
}

/* ---------------- 密文上传（经应用服务端代理） ---------------- */

/**
 * 上传密文到中转存储：POST /api/files/upload?name=<密文名>
 * 返回密文直链。支持 401 后刷新令牌重试一次。
 */
export function uploadEncrypted(
  blob: Blob,
  name: string,
  onProgress: (fraction: number) => void
): Promise<string> {
  interface UploadResult {
    url?: string
    error?: string
  }

  function attempt(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open("POST", `/api/files/upload?name=${encodeURIComponent(name)}`)
      xhr.responseType = "json"
      const at = getAccessToken()
      if (at) xhr.setRequestHeader("authorization", `Bearer ${at}`)
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total))
      }
      xhr.onload = () => {
        if (xhr.status === 401) {
          reject(Object.assign(new Error("会话过期"), { status: 401 }))
          return
        }
        const body = (xhr.response ?? null) as UploadResult | null
        if (xhr.status >= 200 && xhr.status < 300 && typeof body?.url === "string") {
          resolve(body.url)
        } else {
          reject(new Error(body?.error ?? `星链传输失败（${xhr.status}）`))
        }
      }
      xhr.onerror = () => reject(new Error("星链传输中断，请检查网络"))
      xhr.ontimeout = () => reject(new Error("星链传输超时"))
      xhr.timeout = 300_000 // 大文件宽限 5 分钟
      xhr.send(blob)
    })
  }

  return attempt().catch(async (err: Error & { status?: number }) => {
    if (err.status === 401 && (await tryRefresh())) {
      return attempt() // 刷新成功后重试一次
    }
    throw err
  })
}

/* ---------------- 头像原图直传（不压缩、不加密，公开资料） ---------------- */

/** 头像原图上限（与服务端一致） */
export const MAX_AVATAR_PICK = 12 * 1024 * 1024

/**
 * 头像原图直传：POST /api/users/me/avatar?ext=<png|jpg|webp|gif>
 * 服务端落库并返回直链；支持 401 后刷新令牌重试一次。
 */
export function uploadAvatarRaw(
  file: File,
  onProgress: (fraction: number) => void
): Promise<string> {
  const ext = (file.name.split(".").pop() ?? "").toLowerCase() || "png"

  function attempt(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open("POST", `/api/users/me/avatar?ext=${encodeURIComponent(ext)}`)
      xhr.responseType = "json"
      const at = getAccessToken()
      if (at) xhr.setRequestHeader("authorization", `Bearer ${at}`)
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total))
      }
      xhr.onload = () => {
        if (xhr.status === 401) {
          reject(Object.assign(new Error("会话过期"), { status: 401 }))
          return
        }
        const body = (xhr.response ?? null) as { avatar?: string; error?: string } | null
        if (xhr.status >= 200 && xhr.status < 300 && typeof body?.avatar === "string") {
          resolve(body.avatar)
        } else {
          reject(new Error(body?.error ?? `头像上传失败（${xhr.status}）`))
        }
      }
      xhr.onerror = () => reject(new Error("头像上传中断，请检查网络"))
      xhr.ontimeout = () => reject(new Error("头像上传超时"))
      xhr.timeout = 120_000
      xhr.send(file)
    })
  }

  return attempt().catch(async (err: Error & { status?: number }) => {
    if (err.status === 401 && (await tryRefresh())) {
      return attempt()
    }
    throw err
  })
}

/* ---------------- 解密结果缓存（消息 id → objectURL + 原始 Blob） ---------------- */

const MEDIA_CACHE_MAX = 48

/**
 * 缓存同时保留原始 Blob：下载/转发等需要二进制的场景直接取用，
 * 不再对 blob: URL 发起 fetch —— CSP connect-src 未放行 blob: 时
 * fetch(blob:…) 会被浏览器拦截（TypeError），而 <img>/<video> 标签
 * 走 img-src/media-src 不受影响（这正是"图片能显示却无法下载"的根因）。
 */
interface CachedMedia {
  url: string
  blob: Blob
}

const mediaCache = new Map<string, CachedMedia>()

export function cachedMediaUrl(msgId: string): string | undefined {
  const hit = mediaCache.get(msgId)
  if (hit !== undefined) {
    // 触碰一下保持 LRU 顺序
    mediaCache.delete(msgId)
    mediaCache.set(msgId, hit)
    return hit.url
  }
  return undefined
}

/** 取缓存的原始 Blob（未命中返回 undefined；下载场景请优先用它而不是 fetch objectURL） */
export function cachedMediaBlob(msgId: string): Blob | undefined {
  return mediaCache.get(msgId)?.blob
}

export function setCachedMediaUrl(msgId: string, url: string, blob: Blob): void {
  if (mediaCache.has(msgId)) return
  mediaCache.set(msgId, { url, blob })
  while (mediaCache.size > MEDIA_CACHE_MAX) {
    const oldest = mediaCache.keys().next().value
    if (oldest === undefined) break
    const stale = mediaCache.get(oldest)
    mediaCache.delete(oldest)
    if (stale) URL.revokeObjectURL(stale.url)
  }
}

/** 触发浏览器下载（解密后的 Blob） */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename || "nebula-file"
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
