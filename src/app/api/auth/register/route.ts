import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { consumeRegistrationCode, ensureFriendCode } from "@/lib/server/codes"
import { hashPassword } from "@/lib/server/auth"
import { jsonError } from "@/lib/server/http"
import { consumeRate } from "@/lib/server/rateLimit"
import { ipOf, verifyTurnstile } from "@/lib/server/turnstile"

/**
 * 开放注册（三重防线）：
 * 1) Cloudflare Turnstile —— 服务端 siteverify 校验 token（绝不只做前端校验）；
 * 2) 限流 —— IP 维度固定窗口（10 次/小时），生产多实例部署换 Workers Rate Limiting API；
 * 3) 注册码 —— 哈希存储 + 原子条件自增消费（有效/未过期/未用尽，防并发超用）。
 *
 * 事务语义：注册码消费与用户创建同处一个交互事务 —— 用户名唯一约束冲突时
 * 消费一并回滚，注册码不会白白烧掉。
 */
export const runtime = "nodejs"

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/

export async function POST(req: NextRequest) {
  const ip = ipOf(req)
  // Turnstile 在最前（token 无效直接拒绝，不消耗注册码与用户名探测配额）
  const body = (await req.json().catch(() => null)) as {
    username?: unknown
    password?: unknown
    code?: unknown
    turnstileToken?: unknown
  } | null

  const ts = await verifyTurnstile(
    typeof body?.turnstileToken === "string" ? body.turnstileToken : undefined,
    ip
  )
  if (!ts.ok) return jsonError(403, ts.reason ?? "人机验证未通过")

  // IP 限流（注册尝试含失败：10 次/小时）
  const rl = consumeRate(`register:${ip}`, 10, 3600_000)
  if (!rl.allowed) return jsonError(429, `注册尝试过于频繁，请 ${Math.ceil(rl.retryAfterSec / 60)} 分钟后再试`)

  const username = typeof body?.username === "string" ? body.username.trim() : ""
  const password = typeof body?.password === "string" ? body.password : ""
  const code = typeof body?.code === "string" ? body.code.trim() : ""

  if (!USERNAME_RE.test(username)) return jsonError(400, "用户名需为 3-24 位字母、数字、下划线或短横线")
  if (password.length < 8 || password.length > 128) return jsonError(400, "密码长度需为 8-128 位")
  if (!code) return jsonError(400, "请输入注册码")

  try {
    const user = await db.$transaction(async (tx) => {
      const clash = await tx.user.findUnique({ where: { username }, select: { id: true } })
      if (clash) throw new Error("USERNAME_TAKEN")

      // 原子消费注册码（条件自增；与用户创建同事务，失败一并回滚）
      const consumed = await consumeRegistrationCode(code, tx)
      if (!consumed.ok) throw new Error(`CODE:${consumed.message}`)

      const passwordHash = await hashPassword(password)
      const created = await tx.user.create({
        data: { username, passwordHash, role: "user", friendCode: null },
        select: { id: true, username: true, role: true, avatar: true },
      })
      return created
    })

    // 事务提交后补发星友码（失败不影响注册成功）
    await ensureFriendCode(user.id)

    return NextResponse.json({ ok: true, username: user.username }, { status: 201 })
  } catch (err) {
    const msg = err instanceof Error ? err.message : ""
    if (msg === "USERNAME_TAKEN") return jsonError(409, "用户名已被占用")
    if (msg.startsWith("CODE:")) return jsonError(403, msg.slice(5))
    console.error("[register] 注册失败:", msg)
    return jsonError(500, "注册失败，请稍后再试")
  }
}
