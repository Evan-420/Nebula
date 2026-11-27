import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"

/** 成员主动退出房间（房主不可退出，只能解散；星友私人对话随星友关系存在，不可退出） */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const { id } = await ctx.params

  const room = await db.room.findUnique({ where: { id } })
  if (!room) return jsonError(404, "房间不存在")
  if (room.kind === "dm")
    return jsonError(400, "私人对话随星友关系存在，移除星友即可关闭对话")
  if (room.creatorId === auth.user.id) {
    return jsonError(400, "房主不能退出房间，如需结束请解散房间")
  }

  const membership = await db.roomMember.findUnique({
    where: { roomId_userId: { roomId: id, userId: auth.user.id } },
  })
  if (!membership) return jsonError(404, "你不在该房间中")

  await db.roomMember.delete({ where: { roomId_userId: { roomId: id, userId: auth.user.id } } })
  await notifyRelay([auth.user.id])

  return NextResponse.json({ ok: true })
}
