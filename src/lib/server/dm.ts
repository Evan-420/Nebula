import { db } from "@/lib/db"
import { notifyRelay } from "@/lib/server/relay"

/**
 * 星友私人对话（DM）房间生命周期：
 * - 复用既有房间中继/成员鉴权/离线补投/撤回/输入态 —— DM 即"kind=dm 的双人房间"；
 * - 关系确立（同意 / 互发请求自动结为星友 / 管理员直加）→ ensureDmRoom；
 * - 关系解除 → dissolveDmRoom（双方收到 dm_closed，本地对话入口随之移除）；
 * - 历史星友（本功能上线前确立的关系）在 GET /api/friends 时经 ensureDmRoomsForUser 补齐。
 *
 * 安全边界：DM 房间 joinCode 恒为空（无法凭码加入）、不出现在房间码加入通道；
 * 改名/公告/拉人/移出/退出/解散等群组管理接口一律拒绝 kind=dm（见各路由守卫）。
 */

/** 中性房间名：客户端对 dm 一律显示"对方用户名"，此名仅作服务端兜底 */
const DM_ROOM_NAME = "星友对话"

export async function ensureDmRoom(requesterId: string, addresseeId: string): Promise<string> {
  const a = requesterId < addresseeId ? requesterId : addresseeId
  const b = requesterId < addresseeId ? addresseeId : requesterId

  const existing = await db.room.findFirst({
    where: {
      kind: "dm",
      AND: [{ memberships: { some: { userId: a } } }, { memberships: { some: { userId: b } } }],
    },
    select: { id: true },
  })
  if (existing) return existing.id

  const room = await db.room.create({
    data: {
      name: DM_ROOM_NAME,
      kind: "dm",
      joinCode: "",
      creatorId: a,
      memberships: { create: [{ userId: a }, { userId: b }] },
    },
    select: { id: true },
  })
  await notifyRelay([a, b])
  return room.id
}

/** 解除星友时同步关闭私人对话：双方收到 dm_closed（客户端静默清理本地入口） */
export async function dissolveDmRoom(meId: string, otherId: string): Promise<void> {
  const dm = await db.room.findFirst({
    where: {
      kind: "dm",
      AND: [{ memberships: { some: { userId: meId } } }, { memberships: { some: { userId: otherId } } }],
    },
    select: { id: true },
  })
  if (!dm) return
  await db.room.delete({ where: { id: dm.id } }) // 级联删除成员关系
  await notifyRelay([meId, otherId], { type: "dm_closed", roomId: dm.id, dm: true })
}

/**
 * 补齐历史星友缺失的 DM 房间（幂等；返回是否补建过）。
 * 在 GET /api/friends 内调用：登录与每次社交事件刷新都会经过这里，
 * 旧关系会在第一次触碰时自动获得对话入口。
 */
export async function ensureDmRoomsForUser(userId: string): Promise<boolean> {
  const friendships = await db.friendship.findMany({
    where: { status: "accepted", OR: [{ requesterId: userId }, { addresseeId: userId }] },
    select: { requesterId: true, addresseeId: true },
  })
  if (friendships.length === 0) return false

  const dms = await db.room.findMany({
    where: { kind: "dm", memberships: { some: { userId } } },
    select: { memberships: { select: { userId: true } } },
  })
  const paired = new Set(
    dms.map((d) =>
      d.memberships
        .map((m) => m.userId)
        .sort()
        .join("\u0000")
    )
  )

  let created = false
  for (const f of friendships) {
    const key = [f.requesterId, f.addresseeId].sort().join("\u0000")
    if (!paired.has(key)) {
      await ensureDmRoom(f.requesterId, f.addresseeId)
      created = true
    }
  }
  return created
}
