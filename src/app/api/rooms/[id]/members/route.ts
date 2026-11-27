import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"

/**
 * 房间成员管理（仅房主）：
 * - POST   { usernames: string[] }  添加成员：普通房主发邀请（对方同意后入房），
 *                                   管理员（角色）直接入房不限制；
 * - DELETE ?userId=xxx              移出成员（仅剔除房间关系，账号不受影响）
 */

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/
const MAX_MEMBERS = 50

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const { id } = await ctx.params

  const room = await db.room.findUnique({ where: { id }, include: { memberships: true } })
  if (!room) return jsonError(404, "房间不存在")
  if (room.kind === "dm") return jsonError(400, "星友私人对话不能添加成员")
  if (room.creatorId !== auth.user.id) return jsonError(403, "仅房主可添加成员")

  const body = (await req.json().catch(() => null)) as { usernames?: unknown } | null
  const raw = Array.isArray(body?.usernames) ? body.usernames : []
  if (raw.length === 0) return jsonError(400, "请选择要添加的用户")
  const usernames = [
    ...new Set(raw.filter((u): u is string => typeof u === "string" && USERNAME_RE.test(u))),
  ]
  if (usernames.length === 0) return jsonError(400, "用户名格式不合法")

  const existing = new Set(room.memberships.map((m) => m.userId))
  const users = await db.user.findMany({
    where: { username: { in: usernames }, disabled: false },
    select: { id: true, username: true },
  })
  if (users.length !== usernames.length) return jsonError(400, "部分用户不存在或已被禁用")
  if (existing.size + users.length > MAX_MEMBERS) return jsonError(400, "房间成员数已达上限")

  const toAdd = users.filter((u) => !existing.has(u.id))
  if (toAdd.length === 0) return NextResponse.json({ added: [], invited: 0 })

  // 同意制：管理员直接入房；普通房主只发邀请
  const isAdmin = auth.user.role === "admin"
  if (isAdmin) {
    await db.roomMember.createMany({ data: toAdd.map((u) => ({ roomId: id, userId: u.id })) })
    await notifyRelay(toAdd.map((u) => u.id))
    return NextResponse.json({
      added: toAdd.map((u) => ({ userId: u.id, username: u.username })),
      invited: 0,
    })
  }

  for (const u of toAdd) {
    await db.roomInvitation.upsert({
      where: { roomId_userId: { roomId: id, userId: u.id } },
      create: { roomId: id, userId: u.id, byUserId: auth.user.id },
      update: { status: "pending", byUserId: auth.user.id, respondedAt: null },
    })
  }
  await notifyRelay(
    toAdd.map((u) => u.id),
    { type: "room_invite", roomName: room.name, byUsername: auth.user.username }
  )
  return NextResponse.json({
    added: [],
    invited: toAdd.map((u) => ({ userId: u.id, username: u.username })).length,
    invitedUsers: toAdd.map((u) => ({ userId: u.id, username: u.username })),
  })
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const { id } = await ctx.params

  const room = await db.room.findUnique({ where: { id } })
  if (!room) return jsonError(404, "房间不存在")
  if (room.kind === "dm") return jsonError(400, "星友私人对话不能移除成员")
  if (room.creatorId !== auth.user.id) return jsonError(403, "仅房主可移除成员")

  const userId = req.nextUrl.searchParams.get("userId") ?? ""
  if (!userId) return jsonError(400, "缺少 userId")
  if (userId === auth.user.id) return jsonError(400, "房主不能移出自己，如需结束请解散房间")

  const membership = await db.roomMember.findUnique({
    where: { roomId_userId: { roomId: id, userId } },
  })
  if (!membership) return jsonError(404, "该用户不在房间中")

  // 仅删除房间成员关系，用户账号保持原样
  await db.roomMember.delete({ where: { roomId_userId: { roomId: id, userId } } })
  await notifyRelay([userId], { type: "removed_from_room", roomId: id, roomName: room.name })

  return NextResponse.json({ ok: true })
}
