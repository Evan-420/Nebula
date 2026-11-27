import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { ensureFriendCode } from "@/lib/server/codes"
import { ensureDmRoomsForUser } from "@/lib/server/dm"
import { requireUser } from "@/lib/server/http"

/**
 * 星友列表：
 * - friends  ：已确立的星友（双方任意一边 accepted）
 * - incoming：收到的待处理请求
 * - outgoing：我发出的待处理请求
 * 顺带补发本人星友码（老账户惰性生成），并为历史星友补齐缺失的私人对话房间。
 */
export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const me = auth.user

  const myCode = await ensureFriendCode(me.id)
  await ensureDmRoomsForUser(me.id)

  const rows = await db.friendship.findMany({
    where: { OR: [{ requesterId: me.id }, { addresseeId: me.id }] },
    orderBy: { createdAt: "desc" },
  })

  // 涉及的对端用户一次性取齐
  const peerIds = [...new Set(rows.map((r) => (r.requesterId === me.id ? r.addresseeId : r.requesterId)))]
  const peers = await db.user.findMany({
    where: { id: { in: peerIds } },
    select: { id: true, username: true, avatar: true, disabled: true },
  })
  const peerMap = new Map(peers.map((p) => [p.id, p]))

  const friends: { userId: string; username: string; avatar: string; since: string }[] = []
  const incoming: { id: string; userId: string; username: string; avatar: string; createdAt: string }[] = []
  const outgoing: { id: string; userId: string; username: string; createdAt: string }[] = []

  for (const r of rows) {
    const peerId = r.requesterId === me.id ? r.addresseeId : r.requesterId
    const peer = peerMap.get(peerId)
    if (!peer || peer.disabled) continue
    if (r.status === "accepted") {
      friends.push({
        userId: peer.id,
        username: peer.username,
        avatar: peer.avatar || "",
        since: (r.respondedAt ?? r.createdAt).toISOString(),
      })
    } else if (r.status === "pending") {
      if (r.addresseeId === me.id) {
        incoming.push({
          id: r.id,
          userId: peer.id,
          username: peer.username,
          avatar: peer.avatar || "",
          createdAt: r.createdAt.toISOString(),
        })
      } else {
        outgoing.push({ id: r.id, userId: peer.id, username: peer.username, createdAt: r.createdAt.toISOString() })
      }
    }
  }

  return NextResponse.json({ friendCode: myCode, friends, incoming, outgoing })
}
