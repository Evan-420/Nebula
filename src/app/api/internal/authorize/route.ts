import { timingSafeEqual } from "crypto"
import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError } from "@/lib/server/http"
import { INTERNAL_KEY } from "@/lib/server/secrets"

// 仅供本机 chat-relay 调用的成员鉴权端点（Cloudflare 版：Service Binding / 内部路由）。
// 用于 WebSocket 加入房间时校验：用户有效、未禁用、是房间成员，并返回成员列表供离线暂存。
function internalKeyOk(req: NextRequest): boolean {
  const provided = req.headers.get("x-internal-key") ?? ""
  if (!INTERNAL_KEY) return false
  const a = Buffer.from(INTERNAL_KEY, "utf8")
  const b = Buffer.from(provided, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function POST(req: NextRequest) {
  if (!internalKeyOk(req)) return jsonError(403, "Forbidden")
  const body = (await req.json().catch(() => null)) as { userId?: unknown; roomId?: unknown } | null
  const userId = typeof body?.userId === "string" ? body.userId : ""
  const roomId = typeof body?.roomId === "string" ? body.roomId : ""
  if (!userId || !roomId) return jsonError(400, "Bad Request")

  const user = await db.user.findUnique({ where: { id: userId } })
  if (!user || user.disabled) return NextResponse.json({ allowed: false, members: [] })

  const membership = await db.roomMember.findUnique({ where: { roomId_userId: { roomId, userId } } })
  if (!membership) return NextResponse.json({ allowed: false, members: [] })

  const rows = await db.roomMember.findMany({
    where: { roomId },
    include: { user: { select: { id: true, username: true } } },
  })
  return NextResponse.json({
    allowed: true,
    members: rows.map((r) => ({ userId: r.user.id, username: r.user.username })),
  })
}
