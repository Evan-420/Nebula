import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"

/**
 * 房间管理（仅创建者/房主）：
 * - PATCH：修改房间名 / 设置或清空公告
 * - DELETE：解散房间（级联删除成员关系；仅剔除房间数据，绝不触碰用户账号）
 */

async function loadRoomForOwner(roomId: string, userId: string) {
  const room = await db.room.findUnique({
    where: { id: roomId },
    include: { memberships: { select: { userId: true } } },
  })
  if (!room) return { error: jsonError(404, "房间不存在") as NextResponse }
  if (room.kind === "dm") return { error: jsonError(400, "星友私人对话不支持此操作") as NextResponse }
  if (room.creatorId !== userId) return { error: jsonError(403, "仅房主可执行此操作") as NextResponse }
  return { room }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const { id } = await ctx.params
  if (!id) return jsonError(400, "缺少房间 id")

  const loaded = await loadRoomForOwner(id, auth.user.id)
  if ("error" in loaded) return loaded.error
  const room = loaded.room

  const body = (await req.json().catch(() => null)) as {
    name?: unknown
    announcement?: unknown
    clearAnnouncement?: unknown
  } | null

  const data: Record<string, unknown> = {}
  if (typeof body?.name === "string") {
    const name = body.name.trim()
    if (!name || name.length > 40) return jsonError(400, "房间名需为 1-40 个字符")
    data.name = name
  }
  if (body?.clearAnnouncement === true) {
    data.announcement = null
    data.announcementBy = null
    data.announcementAt = null
  } else if (typeof body?.announcement === "string") {
    const text = body.announcement.trim()
    if (!text) {
      data.announcement = null
      data.announcementBy = null
      data.announcementAt = null
    } else {
      if (text.length > 500) return jsonError(400, "公告最长 500 字")
      data.announcement = text
      data.announcementBy = auth.user.username
      data.announcementAt = new Date()
    }
  }
  if (Object.keys(data).length === 0) return jsonError(400, "没有需要修改的内容")

  const updated = await db.room.update({
    where: { id: room.id },
    data,
    include: { memberships: { include: { user: { select: { id: true, username: true, avatar: true } } } } },
  })

  // 在线成员即时刷新（改名/公告都会体现在房间列表与聊天头部）
  const isAnnouncement = "announcement" in data && data.announcement !== undefined
  await notifyRelay(updated.memberships.map((m) => m.userId), {
    type: isAnnouncement ? "announcement" : "rooms_updated",
    roomId: room.id,
    roomName: updated.name,
  })

  return NextResponse.json({
    room: {
      id: updated.id,
      name: updated.name,
      kind: updated.kind === "dm" ? "dm" : "group",
      joinCode: updated.joinCode,
      announcement: updated.announcement ?? "",
      announcementBy: updated.announcementBy ?? "",
      announcementAt: updated.announcementAt ? updated.announcementAt.toISOString() : "",
      creatorId: updated.creatorId,
      createdAt: updated.createdAt,
      members: updated.memberships.map((m) => ({
        userId: m.user.id,
        username: m.user.username,
        avatar: m.user.avatar || "",
      })),
    },
  })
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const { id } = await ctx.params
  if (!id) return jsonError(400, "缺少房间 id")

  const loaded = await loadRoomForOwner(id, auth.user.id)
  if ("error" in loaded) return loaded.error

  const members = await db.roomMember.findMany({ where: { roomId: id }, select: { userId: true } })
  await db.room.delete({ where: { id } }) // 级联删除成员关系

  // 在线成员收到通知后刷新列表；房间已不在列表中，界面自然移除
  await notifyRelay(
    members.map((m) => m.userId),
    { type: "room_dissolved", roomId: id }
  )

  return NextResponse.json({ ok: true })
}
