import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"
import { uniqueJoinCode } from "@/lib/server/roomCodes"

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/

/** 成员记录 → 对外形状（含头像 data URL） */
function memberShape(rows: { user: { id: string; username: string; avatar: string } }[]) {
  return rows.map((m) => ({
    userId: m.user.id,
    username: m.user.username,
    avatar: m.user.avatar || "",
  }))
}

function roomShape(
  r: {
    id: string
    name: string
    kind: string
    joinCode: string
    announcement: string | null
    announcementBy: string | null
    announcementAt: Date | null
    creatorId: string
    createdAt: Date
    memberships: { user: { id: string; username: string; avatar: string } }[]
  }
) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind === "dm" ? "dm" : "group",
    joinCode: r.joinCode,
    announcement: r.announcement ?? "",
    announcementBy: r.announcementBy ?? "",
    announcementAt: r.announcementAt ? r.announcementAt.toISOString() : "",
    creatorId: r.creatorId,
    createdAt: r.createdAt,
    members: memberShape(r.memberships),
  }
}

// 房间元数据存服务端（Cloudflare 版为 D1）；消息正文只走中继、只落各成员 IndexedDB
export async function GET(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const rooms = await db.room.findMany({
    where: { memberships: { some: { userId: auth.user.id } } },
    orderBy: { createdAt: "desc" },
    include: { memberships: { include: { user: { select: { id: true, username: true, avatar: true } } } } },
  })
  // dm 房间（星友私人对话）置顶展示：先按创建时间倒序，再让 dm 排前
  const shaped = rooms.map(roomShape).sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dm" ? -1 : 1
    return Date.parse(b.createdAt) - Date.parse(a.createdAt)
  })
  return NextResponse.json({ rooms: shaped })
}

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const body = (await req.json().catch(() => null)) as { name?: unknown; memberUsernames?: unknown } | null
  const name = typeof body?.name === "string" ? body.name.trim() : ""
  if (!name || name.length > 40) return jsonError(400, "房间名需为 1-40 个字符")

  const rawMembers = Array.isArray(body?.memberUsernames) ? body.memberUsernames : []
  if (rawMembers.length > 20) return jsonError(400, "单房间成员数超出上限")
  const memberUsernames = [
    ...new Set(
      rawMembers.filter(
        (u): u is string => typeof u === "string" && USERNAME_RE.test(u) && u !== auth.user.username
      )
    ),
  ]

  const memberUsers = memberUsernames.length
    ? await db.user.findMany({
        where: { username: { in: memberUsernames }, disabled: false },
        select: { id: true, username: true },
      })
    : []
  if (memberUsers.length !== memberUsernames.length) return jsonError(400, "部分用户不存在或已被禁用")

  // 同意制：普通用户选中的成员只发邀请（待对方同意）；管理员直接入房
  const isAdmin = auth.user.role === "admin"
  const joinCode = await uniqueJoinCode()
  const room = await db.room.create({
    data: {
      name,
      kind: "group",
      joinCode,
      creatorId: auth.user.id,
      memberships: {
        create: [
          { userId: auth.user.id },
          ...(isAdmin ? memberUsers.map((m) => ({ userId: m.id })) : []),
        ],
      },
    },
    include: { memberships: { include: { user: { select: { id: true, username: true, avatar: true } } } } },
  })

  if (!isAdmin && memberUsers.length > 0) {
    for (const m of memberUsers) {
      await db.roomInvitation.upsert({
        where: { roomId_userId: { roomId: room.id, userId: m.id } },
        create: { roomId: room.id, userId: m.id, byUserId: auth.user.id },
        update: { status: "pending", byUserId: auth.user.id, respondedAt: null },
      })
    }
  }

  // 通知在线成员刷新房间列表（中继离线时静默降级）；
  // 被邀请人额外收到邀请提醒
  await notifyRelay([auth.user.id, ...memberUsers.map((m) => m.id)])
  if (!isAdmin && memberUsers.length > 0) {
    await notifyRelay(
      memberUsers.map((m) => m.id),
      { type: "room_invite", roomName: name, byUsername: auth.user.username }
    )
  }

  return NextResponse.json(
    { room: roomShape(room), invited: isAdmin ? 0 : memberUsers.length },
    { status: 201 }
  )
}
