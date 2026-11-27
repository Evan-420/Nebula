import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireUser } from "@/lib/server/http"

/**
 * 用户精确搜索（仅登录后可用）：
 * ?username=<完整用户名> —— 必须整串完全一致才返回（防用户名枚举/拖库），
 * 不再提供全量名单或前缀/包含匹配；最多返回 1 条，最少字段。
 */
export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const username = (req.nextUrl.searchParams.get("username") ?? "").trim()
  if (username.length < 3 || username.length > 24) {
    return NextResponse.json({ users: [] })
  }

  const user = await db.user.findUnique({
    where: { username },
    select: { id: true, username: true, role: true, avatar: true, disabled: true, friendCode: true },
  })
  if (!user || user.disabled) return NextResponse.json({ users: [] })
  return NextResponse.json({
    users: [
      {
        id: user.id,
        username: user.username,
        role: user.role,
        avatar: user.avatar || "",
        friendCode: user.friendCode ?? "",
      },
    ],
  })
}
