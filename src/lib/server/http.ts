import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { getSessionUser, type SessionUser } from "./auth"

// 统一错误响应：只返回可读信息，不暴露内部堆栈 / SQL 细节
export function jsonError(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status })
}

type AuthResult = { user: SessionUser; response?: undefined } | { user?: undefined; response: NextResponse }

export function requireUser(req: NextRequest): AuthResult {
  const user = getSessionUser(req)
  if (!user) return { response: jsonError(401, "未登录或会话已过期") }
  return { user }
}

// 角色校验必须在 API 层完成，UI 隐藏只是视觉层
export function requireAdmin(req: NextRequest): AuthResult {
  const r = requireUser(req)
  if (r.response) return r
  if (r.user.role !== "admin") return { response: jsonError(403, "需要管理员权限") }
  return r
}
