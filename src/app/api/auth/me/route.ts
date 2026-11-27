import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { ACCESS_COOKIE, REFRESH_COOKIE, getSessionUser, sessionCookieOptions } from "@/lib/server/auth"
import { jsonError } from "@/lib/server/http"

export async function GET(req: NextRequest) {
  const user = getSessionUser(req)
  if (!user) return jsonError(401, "未登录或会话已过期")

  // 回查数据库：账户被禁用/删除后立即失效会话
  const fresh = await db.user.findUnique({ where: { id: user.id } })
  if (!fresh || fresh.disabled) {
    const res = jsonError(401, "会话已失效")
    res.cookies.set(ACCESS_COOKIE, "", sessionCookieOptions(0))
    res.cookies.set(REFRESH_COOKIE, "", sessionCookieOptions(0))
    return res
  }
  return NextResponse.json({
    user: { id: fresh.id, username: fresh.username, role: fresh.role, avatar: fresh.avatar || "" },
  })
}
