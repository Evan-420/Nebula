import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import {
  ACCESS_COOKIE,
  ACCESS_TTL_SEC,
  REFRESH_COOKIE,
  REFRESH_TTL_SEC,
  clearLoginFailures,
  clientIp,
  ensureSeeded,
  hashPassword,
  loginRateLimit,
  recordLoginFailure,
  sessionCookieOptions,
  signJwt,
  verifyPassword,
} from "@/lib/server/auth"
import { jsonError } from "@/lib/server/http"

export async function POST(req: NextRequest) {
  await ensureSeeded()
  const body = (await req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null
  const username = typeof body?.username === "string" ? body.username.trim() : ""
  const password = typeof body?.password === "string" ? body.password : ""
  if (!username || !password) return jsonError(400, "请输入用户名和密码")

  // 速率限制：IP + 用户名 双维度
  const rlKey = `${clientIp(req)}:${username.toLowerCase()}`
  const rl = loginRateLimit(rlKey)
  if (!rl.allowed) return jsonError(429, `尝试过于频繁，请 ${rl.retryAfterSec} 秒后再试`)

  const user = await db.user.findUnique({ where: { username } })
  // 无论用户名是否存在都执行一次慢哈希，抹平响应时间差（防用户名枚举）
  const passwordOk = user
    ? await verifyPassword(password, user.passwordHash)
    : ((await hashPassword(password)), false)

  if (!user || !passwordOk) {
    recordLoginFailure(rlKey)
    // 统一错误：不区分“用户名不存在”与“密码错误”
    return jsonError(401, "用户名或密码错误")
  }
  if (user.disabled) return jsonError(403, "该账户已被禁用，请联系管理员")

  clearLoginFailures(rlKey)
  // 惰性补发星友码（老账户 / 极端竞态下注册时未生成）
  const { ensureFriendCode } = await import("@/lib/server/codes")
  await ensureFriendCode(user.id)
  const base = { sub: user.id, username: user.username, role: user.role }
  const accessToken = signJwt({ ...base, typ: "access" }, ACCESS_TTL_SEC)
  const refreshToken = signJwt({ ...base, typ: "refresh" }, REFRESH_TTL_SEC)
  // 令牌同时随体下发：iframe 嵌入等 Cookie 被浏览器拦截的场景，客户端改用 Bearer 头携带
  const res = NextResponse.json({
    user: { id: user.id, username: user.username, role: user.role, avatar: user.avatar || "" },
    tokens: { accessToken, refreshToken },
  })
  res.cookies.set(ACCESS_COOKIE, accessToken, sessionCookieOptions(ACCESS_TTL_SEC))
  res.cookies.set(REFRESH_COOKIE, refreshToken, sessionCookieOptions(REFRESH_TTL_SEC))
  return res
}
