import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"
import { normalizeJoinCode } from "@/lib/server/roomCodes"

/** 凭房间码加入房间（系统随机生成的 NB-XXXXXX） */
export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const body = (await req.json().catch(() => null)) as { code?: unknown } | null
  const raw = typeof body?.code === "string" ? body.code : ""
  const code = normalizeJoinCode(raw)
  if (!code) return jsonError(400, "房间码格式不正确")

  const room = await db.room.findUnique({
    where: { joinCode: code },
    include: { memberships: { include: { user: { select: { id: true, username: true, avatar: true } } } } },
  })
  if (!room) return jsonError(404, "房间不存在，请核对房间码")

  const already = room.memberships.some((m) => m.userId === auth.user.id)
  if (!already) {
    await db.roomMember.create({ data: { roomId: room.id, userId: auth.user.id } })
    await notifyRelay([auth.user.id])
  }

  return NextResponse.json({
    room: {
      id: room.id,
      name: room.name,
      kind: room.kind === "dm" ? "dm" : "group",
      joinCode: room.joinCode,
      announcement: room.announcement ?? "",
      announcementBy: room.announcementBy ?? "",
      announcementAt: room.announcementAt ? room.announcementAt.toISOString() : "",
      creatorId: room.creatorId,
      createdAt: room.createdAt,
      members: [
        ...room.memberships.map((m) => ({
          userId: m.user.id,
          username: m.user.username,
          avatar: m.user.avatar || "",
        })),
        ...(already
          ? []
          : [{ userId: auth.user.id, username: auth.user.username, avatar: "" }]),
      ],
    },
    joined: !already,
  })
}
