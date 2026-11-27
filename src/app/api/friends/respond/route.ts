import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"
import { ensureDmRoom } from "@/lib/server/dm"

/** 处理收到的星友请求：{ id, accept } —— 仅被请求人本人可操作；同意后自动开启私人对话 */
export const runtime = "nodejs"

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const me = auth.user

  const body = (await req.json().catch(() => null)) as { id?: unknown; accept?: unknown } | null
  const id = typeof body?.id === "string" ? body.id : ""
  const accept = body?.accept === true
  if (!id) return jsonError(400, "缺少请求 id")

  const row = await db.friendship.findUnique({ where: { id } })
  if (!row || row.addresseeId !== me.id) return jsonError(404, "请求不存在")
  if (row.status !== "pending") return jsonError(409, "该请求已被处理")

  if (accept) {
    await db.friendship.update({ where: { id }, data: { status: "accepted", respondedAt: new Date() } })
    // 自动开启一对一私人对话（双方房间列表即时出现入口）
    await ensureDmRoom(row.requesterId, row.addresseeId)
    // 对方收到 friend_accepted（其客户端会刷新房间列表）；本人响应后自行刷新
    await notifyRelay([row.requesterId], { type: "friend_accepted", username: me.username })
    return NextResponse.json({ ok: true })
  }
  // 拒绝：删除请求行（对方可再次发起）
  await db.friendship.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
