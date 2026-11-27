import { createHmac, pbkdf2, randomBytes, timingSafeEqual } from "crypto"
import { promisify } from "util"
import { db } from "@/lib/db"
import {
  ADMIN_PASSWORD,
  ADMIN_PASSWORD_HASH,
  ADMIN_USERNAME,
  AUTH_SECRET,
} from "./secrets"

/**
 * 认证核心（安全设计说明）：
 * - 密码哈希：PBKDF2-SHA256 / 310,000 次迭代 + 每用户随机 16 字节 salt。
 *   Cloudflare Workers 运行时无原生 Argon2id，按规格降级为 PBKDF2（OWASP 2023 最低建议 310k）。
 * - JWT：HS256 双令牌（短期 access + 长期 refresh），仅通过 HttpOnly Cookie 下发。
 * - 所有签名/口令比较均为常量时间，避免时序侧信道。
 */

const pbkdf2Async = promisify(pbkdf2) as (
  password: string | Buffer,
  salt: string | Buffer,
  iterations: number,
  keylen: number,
  digest: string
) => Promise<Buffer>

export const PBKDF2_ITERATIONS = 310_000
export const ACCESS_COOKIE = "nebula_at"
export const REFRESH_COOKIE = "nebula_rt"
export const ACCESS_TTL_SEC = 2 * 60 * 60 // access 2 小时
export const REFRESH_TTL_SEC = 30 * 24 * 60 * 60 // refresh 30 天

function authSecret(): Buffer {
  // 密钥来源：环境变量（生产）或 config/nebula-keys.json（沙箱，见 ./secrets.ts 说明）
  if (AUTH_SECRET.length < 16) throw new Error("AUTH_SECRET 未配置或过短")
  return Buffer.from(AUTH_SECRET, "utf8")
}

export interface JwtClaims {
  sub: string
  username: string
  role: string
  typ: "access" | "refresh"
  iat: number
  exp: number
}

export function signJwt(payload: Omit<JwtClaims, "iat" | "exp">, ttlSec: number): string {
  const now = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const body = Buffer.from(JSON.stringify({ ...payload, iat: now, exp: now + ttlSec })).toString("base64url")
  const sig = createHmac("sha256", authSecret()).update(`${header}.${body}`).digest("base64url")
  return `${header}.${body}.${sig}`
}

export function verifyJwt(token: string | undefined | null): JwtClaims | null {
  if (!token) return null
  const parts = token.split(".")
  if (parts.length !== 3) return null
  const [header, body, sig] = parts
  const expected = createHmac("sha256", authSecret()).update(`${header}.${body}`).digest()
  const received = Buffer.from(sig, "base64url")
  // 常量时间比较；长度不匹配直接失败（HMAC 定长，长度检查不构成可利用侧信道）
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as JwtClaims
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return null
    return claims
  } catch {
    return null
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const dk = await pbkdf2Async(password.normalize("NFKC"), salt, PBKDF2_ITERATIONS, 32, "sha256")
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt.toString("base64url")}$${dk.toString("base64url")}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [scheme, iterStr, saltB64, hashB64] = stored.split("$")
    if (scheme !== "pbkdf2") return false
    const iterations = parseInt(iterStr, 10)
    if (!Number.isFinite(iterations) || iterations < 1) return false
    const salt = Buffer.from(saltB64, "base64url")
    const expected = Buffer.from(hashB64, "base64url")
    const actual = await pbkdf2Async(password.normalize("NFKC"), salt, iterations, expected.length, "sha256")
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

export interface SessionUser {
  id: string
  username: string
  role: "admin" | "user"
}

interface AuthRequest {
  cookies: { get(name: string): { value: string } | undefined }
  headers: { get(name: string): string | null }
}

/** Bearer 令牌优先（iframe 嵌入等 Cookie 被拦场景），Cookie 兑底（常规同源场景） */
function bearerToken(req: AuthRequest): string | null {
  const h = req.headers.get("authorization")
  if (h && h.startsWith("Bearer ")) {
    const t = h.slice(7).trim()
    if (t.length > 0) return t
  }
  return null
}

export function getSessionUser(req: AuthRequest): SessionUser | null {
  const claims = verifyJwt(bearerToken(req) ?? req.cookies.get(ACCESS_COOKIE)?.value)
  if (!claims || claims.typ !== "access") return null
  return { id: claims.sub, username: claims.username, role: claims.role === "admin" ? "admin" : "user" }
}

export function getRefreshClaims(req: AuthRequest): JwtClaims | null {
  const claims = verifyJwt(bearerToken(req) ?? req.cookies.get(REFRESH_COOKIE)?.value)
  if (!claims || claims.typ !== "refresh") return null
  return claims
}

// Cookie 属性集中管理：HttpOnly（防 JS 读取）+ Secure（仅 HTTPS）
// SameSite=None + Partitioned（CHIPS）：预览面板/发布页以 iframe 嵌入时，
// 开启第三方 Cookie 拦截的浏览器（Chrome 新版/Safari）只有分区 Cookie 能写入。
// Safari 不支持 Partitioned 会连 Cookie 一起拒收 → 客户端另有 Bearer 令牌兑底。
export function sessionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    partitioned: true,
    path: "/",
    maxAge,
  }
}

// —— 登录速率限制：IP + 用户名 维度，指数退避 ——
// 内存实现：沙箱单实例够用；Cloudflare 多实例部署应换 Durable Object 计数器（见 cloudflare/DEPLOY.md）。
interface FailBucket {
  fails: number
  blockedUntil: number
}
const failBuckets = new Map<string, FailBucket>()

export function clientIp(req: { headers: Headers }): string {
  const xff = req.headers.get("x-forwarded-for")
  return xff?.split(",")[0]?.trim() || "local"
}

export function loginRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const b = failBuckets.get(key)
  if (!b) return { allowed: true, retryAfterSec: 0 }
  if (b.blockedUntil > Date.now()) {
    return { allowed: false, retryAfterSec: Math.ceil((b.blockedUntil - Date.now()) / 1000) }
  }
  return { allowed: true, retryAfterSec: 0 }
}

export function recordLoginFailure(key: string): void {
  const b = failBuckets.get(key) ?? { fails: 0, blockedUntil: 0 }
  b.fails += 1
  // 5 次失败后指数退避：15s, 30s, 60s ... 上限 15 分钟
  if (b.fails >= 5) {
    const backoffSec = Math.min(15 * 2 ** (b.fails - 5), 900)
    b.blockedUntil = Date.now() + backoffSec * 1000
  }
  failBuckets.set(key, b)
}

export function clearLoginFailures(key: string): void {
  failBuckets.delete(key)
}

// —— 管理员种子：幂等。密码来源优先级 ADMIN_PASSWORD_HASH > ADMIN_PASSWORD（环境变量或 config/nebula-keys.json，均仅服务端可见）——
let seedPromise: Promise<void> | null = null
export function ensureSeeded(): Promise<void> {
  seedPromise ??= (async () => {
    const username = ADMIN_USERNAME
    const existing = await db.user.findUnique({ where: { username } })
    if (!existing) {
      const hash = ADMIN_PASSWORD_HASH || (ADMIN_PASSWORD ? await hashPassword(ADMIN_PASSWORD) : null)
      if (!hash) {
        console.error("[seed] 缺少 ADMIN_PASSWORD / ADMIN_PASSWORD_HASH，无法创建管理员")
      } else {
        await db.user.create({ data: { username, passwordHash: hash, role: "admin" } })
        console.log(`[seed] 管理员 ${username} 已初始化`)
      }
    }
    // 存量账户批量补发星友码（幂等；老版本创建的账户 friendCode 为空）
    const { backfillFriendCodes } = await import("./codes")
    await backfillFriendCodes()
  })().catch((err) => {
    seedPromise = null
    throw err
  })
  return seedPromise
}
