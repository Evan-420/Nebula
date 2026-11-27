import { readFileSync } from "fs"
import path from "path"

/**
 * 服务端密钥加载（沙箱适配层）：
 * - 本沙箱平台会在会话恢复时重置/删除 .env* 文件（.env 还原为模板、.env.local 被清理），
 *   因此本地密钥存放在 config/nebula-keys.json（不会被清理）。
 * - 生产环境（Cloudflare Pages）一律用环境变量 / Secrets 注入，优先级高于本文件。
 * - 该模块只在服务端（Node 运行时）被引用，密钥绝不进入前端 bundle。
 */

interface KeyFile {
  AUTH_SECRET?: string
  INTERNAL_KEY?: string
  ADMIN_USERNAME?: string
  ADMIN_PASSWORD?: string
  ADMIN_PASSWORD_HASH?: string | null
  RELAY_INTERNAL_URL?: string
  /** 星链中转存储：签名密钥 + 上传端点（仅服务端使用，绝不进前端 bundle） */
  CARRIER_SECRET?: string
  CARRIER_UPLOAD_ENDPOINT?: string
  /** Cloudflare Turnstile（生产必配；未配时沙箱预览跳过人机校验并警告） */
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  /** 注册码管理令牌（管理员生成注册码接口的 Bearer 凭证，仅服务端比对） */
  ADMIN_TOKEN?: string
}

function loadKeyFile(): KeyFile {
  try {
    return JSON.parse(
      readFileSync(path.join(process.cwd(), "config", "nebula-keys.json"), "utf8")
    ) as KeyFile
  } catch {
    return {}
  }
}

const keyFile = loadKeyFile()

export const AUTH_SECRET = process.env.AUTH_SECRET ?? keyFile.AUTH_SECRET ?? ""
export const INTERNAL_KEY = process.env.INTERNAL_KEY ?? keyFile.INTERNAL_KEY ?? ""
export const ADMIN_USERNAME = process.env.ADMIN_USERNAME ?? keyFile.ADMIN_USERNAME ?? "Evan420"
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? keyFile.ADMIN_PASSWORD ?? ""
export const ADMIN_PASSWORD_HASH =
  process.env.ADMIN_PASSWORD_HASH ?? keyFile.ADMIN_PASSWORD_HASH ?? null
export const RELAY_INTERNAL_URL =
  process.env.RELAY_INTERNAL_URL ?? keyFile.RELAY_INTERNAL_URL ?? "http://127.0.0.1:3001"
export const CARRIER_SECRET = process.env.CARRIER_SECRET ?? keyFile.CARRIER_SECRET ?? ""
export const CARRIER_UPLOAD_ENDPOINT =
  process.env.CARRIER_UPLOAD_ENDPOINT ?? keyFile.CARRIER_UPLOAD_ENDPOINT ?? ""
export const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY ?? keyFile.TURNSTILE_SITE_KEY ?? ""
export const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY ?? keyFile.TURNSTILE_SECRET_KEY ?? ""
export const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? keyFile.ADMIN_TOKEN ?? ""
