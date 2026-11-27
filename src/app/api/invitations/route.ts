import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { requireUser } from "@/lib/server/http"

/** 我收到的待处理房间邀请（含房间名 / 邀请人 / 房主名，供同意界面展示） */
export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const rows = await db.roomInvitation.findMany({
    where: { userId: auth.user.id, status: "pending" },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
  const roomIds = [...new Set(rows.map((r) => r.roomId))]
  const rooms = await db.room.findMany({
    where: { id: { in: roomIds } },
    select: { id: true, name: true, creatorId: true },
  })
  const roomMap = new Map(rooms.map((r) => [r.id, r]))
  const byIds = [...new Set(rows.map((r) => r.byUserId))]
  const byUsers = await db.user.findMany({ where: { id: { in: byIds } }, select: { id: true, username: true } })
  const byMap = new Map(byUsers.map((u) => [u.id, u.username]))

  return NextResponse.json({
    invitations: rows
      .filter((r) => roomMap.has(r.roomId)) // 房间已解散的邀请直接隐藏
      .map((r) => ({
        id: r.id,
        roomId: r.roomId,
        roomName: roomMap.get(r.roomId)?.name ?? "",
        byUsername: byMap.get(r.byUserId) ?? "",
        createdAt: r.createdAt.toISOString(),
      })),
  })
}
