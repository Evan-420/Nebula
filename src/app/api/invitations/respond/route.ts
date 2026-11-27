import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"

/**
 * 处理房间邀请：{ id, accept } —— 仅被邀请人本人可操作。
 * 接受：创建成员关系（幂等：已是成员则直接通过）+ 通知邀请人与房间成员刷新；
 * 拒绝：标记 rejected（房间可重新邀请，覆盖为新的 pending）。
 */
export const runtime = "nodejs"

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const me = auth.user

  const body = (await req.json().catch(() => null)) as { id?: unknown; accept?: unknown } | null
  const id = typeof body?.id === "string" ? body.id : ""
  const accept = body?.accept === true
  if (!id) return jsonError(400, "缺少邀请 id")

  const inv = await db.roomInvitation.findUnique({ where: { id } })
  if (!inv || inv.userId !== me.id) return jsonError(404, "邀请不存在")
  if (inv.status !== "pending") return jsonError(409, "该邀请已被处理")

  const room = await db.room.findUnique({ where: { id: inv.roomId }, include: { memberships: true } })
  if (!room) {
    await db.roomInvitation.update({ where: { id }, data: { status: "rejected", respondedAt: new Date() } })
    return jsonError(404, "房间已解散")
  }

  if (accept) {
    // 事务：成员创建（幂等）+ 邀请落定，任一失败整体回滚
    await db.$transaction(async (tx) => {
      await tx.roomMember.upsert({
        where: { roomId_userId: { roomId: inv.roomId, userId: me.id } },
        create: { roomId: inv.roomId, userId: me.id },
        update: {},
      })
      await tx.roomInvitation.update({
        where: { id },
        data: { status: "accepted", respondedAt: new Date() },
      })
    })
    // 邀请人 + 房间现有成员刷新房间列表
    const memberIds = room.memberships.map((m) => m.userId).filter((uid) => uid !== me.id)
    await notifyRelay([...new Set([inv.byUserId, ...memberIds])])
    await notifyRelay([me.id])
    return NextResponse.json({ ok: true, roomId: inv.roomId, roomName: room.name })
  }

  await db.roomInvitation.update({ where: { id }, data: { status: "rejected", respondedAt: new Date() } })
  return NextResponse.json({ ok: true })
}
