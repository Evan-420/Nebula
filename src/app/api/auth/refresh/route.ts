import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import {
  ACCESS_COOKIE,
  ACCESS_TTL_SEC,
  REFRESH_COOKIE,
  REFRESH_TTL_SEC,
  getRefreshClaims,
  sessionCookieOptions,
  signJwt,
} from "@/lib/server/auth"
import { jsonError } from "@/lib/server/http"

// 滑动续期：refresh 有效即轮转下发新的 access + refresh
export async function POST(req: NextRequest) {
  const claims = getRefreshClaims(req)
  if (!claims) return jsonError(401, "刷新令牌无效")
  const user = await db.user.findUnique({ where: { id: claims.sub } })
  if (!user || user.disabled) return jsonError(401, "会话已失效")

  const base = { sub: user.id, username: user.username, role: user.role }
  const accessToken = signJwt({ ...base, typ: "access" }, ACCESS_TTL_SEC)
  const refreshToken = signJwt({ ...base, typ: "refresh" }, REFRESH_TTL_SEC)
  // 令牌随体下发（与 login 一致），Bearer / Cookie 双通道
  const res = NextResponse.json({
    user: { id: user.id, username: user.username, role: user.role, avatar: user.avatar || "" },
    tokens: { accessToken, refreshToken },
  })
  res.cookies.set(ACCESS_COOKIE, accessToken, sessionCookieOptions(ACCESS_TTL_SEC))
  res.cookies.set(REFRESH_COOKIE, refreshToken, sessionCookieOptions(REFRESH_TTL_SEC))
  return res
}
