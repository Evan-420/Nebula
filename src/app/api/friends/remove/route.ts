import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"
import { dissolveDmRoom } from "@/lib/server/dm"

/** 解除星友关系（双方均可发起；同时清掉未决请求与私人对话） DELETE ?userId= */
export const runtime = "nodejs"

export async function DELETE(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const me = auth.user

  const userId = req.nextUrl.searchParams.get("userId") ?? ""
  if (!userId) return jsonError(400, "缺少 userId")

  const row = await db.friendship.findFirst({
    where: {
      OR: [
        { requesterId: me.id, addresseeId: userId },
        { requesterId: userId, addresseeId: me.id },
      ],
    },
  })
  if (!row) return jsonError(404, "你们不是星友")

  await db.friendship.delete({ where: { id: row.id } })
  if (row.status === "accepted") {
    // 已确立关系：同步关闭私人对话（双方本地入口移除）+ 提醒对端刷新
    await dissolveDmRoom(me.id, userId)
    await notifyRelay([userId], { type: "friend_removed", username: me.username })
  }
  return NextResponse.json({ ok: true })
}
