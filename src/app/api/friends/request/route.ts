import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { notifyRelay } from "@/lib/server/relay"
import { consumeRate } from "@/lib/server/rateLimit"
import { ensureDmRoom } from "@/lib/server/dm"

/**
 * 发起星友请求（双通道：完整用户名 或 SX-星友码）：
 * - 普通用户 → pending 等对方同意；若对方此前已向我发过请求则直接互加（auto-accept）；
 * - 管理员 → 无需对方同意，直接 accepted（管理员无限制）；
 * - 限流：每用户 20 次/小时（防骚扰）。
 */
export const runtime = "nodejs"

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/
const FRIEND_CODE_RE = /^SX-[A-Z2-9]{6}$/

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response
  const me = auth.user

  const rl = consumeRate(`friend-req:${me.id}`, 20, 3600_000)
  if (!rl.allowed) return jsonError(429, `操作过于频繁，请 ${Math.ceil(rl.retryAfterSec / 60)} 分钟后再试`)

  const body = (await req.json().catch(() => null)) as { username?: unknown; code?: unknown } | null
  const username = typeof body?.username === "string" ? body.username.trim() : ""
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : ""

  let target: { id: string; username: string } | null = null
  if (username) {
    if (!USERNAME_RE.test(username)) return jsonError(400, "用户名格式不合法")
    target = await db.user.findUnique({ where: { username }, select: { id: true, username: true, disabled: true } })
    if (target && target.disabled) target = null
  } else if (code) {
    if (!FRIEND_CODE_RE.test(code)) return jsonError(400, "星友码格式不合法（形如 SX-XXXXXX）")
    const t = await db.user.findUnique({ where: { friendCode: code }, select: { id: true, username: true, disabled: true } })
    if (t && !t.disabled) target = t
  } else {
    return jsonError(400, "请输入完整用户名或星友码")
  }
  if (!target) return jsonError(404, "未找到该用户（需输入完整用户名）")
  if (target.id === me.id) return jsonError(400, "不能添加自己为星友")

  // 已是星友？
  const existing = await db.friendship.findFirst({
    where: {
      OR: [
        { requesterId: me.id, addresseeId: target.id },
        { requesterId: target.id, addresseeId: me.id },
      ],
    },
  })
  if (existing) {
    if (existing.status === "accepted") return jsonError(409, "你们已经是星友了")
    if (existing.requesterId === me.id) return jsonError(409, "请求已发出，等待对方处理")
    // 对方先向我发过请求：直接互加 + 开启私人对话
    await db.friendship.update({
      where: { id: existing.id },
      data: { status: "accepted", respondedAt: new Date() },
    })
    await ensureDmRoom(existing.requesterId, existing.addresseeId)
    await notifyRelay([target.id], { type: "friend_accepted", username: me.username })
    return NextResponse.json({ ok: true, status: "accepted", message: `${target.username} 已与你互为星友，私人对话已开启` })
  }

  const isAdmin = me.role === "admin"
  await db.friendship.create({
    data: {
      requesterId: me.id,
      addresseeId: target.id,
      status: isAdmin ? "accepted" : "pending",
      respondedAt: isAdmin ? new Date() : null,
    },
  })
  if (isAdmin) {
    // 管理员直加：即刻互为星友 + 开启私人对话
    await ensureDmRoom(me.id, target.id)
  }
  await notifyRelay(
    [target.id],
    isAdmin
      ? { type: "friend_added_by_admin", username: me.username }
      : { type: "friend_request", username: me.username }
  )
  return NextResponse.json({
    ok: true,
    status: isAdmin ? "accepted" : "pending",
    message: isAdmin ? `已直接添加 ${target.username} 为星友，私人对话已开启` : `已向 ${target.username} 发送星友请求`,
  })
}
