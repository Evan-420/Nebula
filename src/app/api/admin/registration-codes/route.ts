import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { timingSafeEqual } from "crypto"
import { db } from "@/lib/db"
import { createRegistrationCodes } from "@/lib/server/codes"
import { jsonError } from "@/lib/server/http"
import { consumeRate } from "@/lib/server/rateLimit"
import { ADMIN_TOKEN } from "@/lib/server/secrets"
import { ipOf } from "@/lib/server/turnstile"

/**
 * 注册码管理（仅环境变量 ADMIN_TOKEN 可用，不接受会话鉴权 —— 双通道中的
 * 「管理员登录态」被刻意排除，令牌泄露面最小化）：
 * - POST：批量生成 { count, maxUses, expiresInHours, hint } → 明文只出现一次
 * - GET ：列出现有注册码（哈希不可逆，仅展示元数据与剩余次数）
 * - 全程限流（IP 10 次/分钟），令牌为空 = 端点整体禁用（fail-closed）。
 */
export const runtime = "nodejs"

function tokenOk(req: NextRequest): boolean {
  if (!ADMIN_TOKEN) return false
  const h = req.headers.get("authorization") ?? ""
  if (!h.startsWith("Bearer ")) return false
  const provided = Buffer.from(h.slice(7).trim(), "utf8")
  const expected = Buffer.from(ADMIN_TOKEN, "utf8")
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

export async function POST(req: NextRequest) {
  if (!ADMIN_TOKEN) return jsonError(503, "注册码管理未配置 ADMIN_TOKEN，端点已关闭")
  const ip = ipOf(req)
  const rl = consumeRate(`admin-codes:${ip}`, 10, 60_000)
  if (!rl.allowed) return jsonError(429, `操作过于频繁，请 ${rl.retryAfterSec} 秒后再试`)
  if (!tokenOk(req)) return jsonError(401, "ADMIN_TOKEN 无效")

  const body = (await req.json().catch(() => null)) as {
    count?: unknown
    maxUses?: unknown
    expiresInHours?: unknown
    hint?: unknown
  } | null

  const count = typeof body?.count === "number" ? body.count : 1
  const maxUses = typeof body?.maxUses === "number" ? body.maxUses : 1
  const expiresInHours =
    typeof body?.expiresInHours === "number" && body.expiresInHours > 0 ? body.expiresInHours : null
  const hint = typeof body?.hint === "string" ? body.hint.slice(0, 80) : ""

  const codes = await createRegistrationCodes({ count, maxUses, expiresInHours, hint })
  if (codes.length === 0) return jsonError(500, "生成失败，请重试")
  return NextResponse.json({ codes }, { status: 201 })
}

export async function GET(req: NextRequest) {
  if (!ADMIN_TOKEN) return jsonError(503, "注册码管理未配置 ADMIN_TOKEN，端点已关闭")
  const ip = ipOf(req)
  const rl = consumeRate(`admin-codes:${ip}`, 10, 60_000)
  if (!rl.allowed) return jsonError(429, `操作过于频繁，请 ${rl.retryAfterSec} 秒后再试`)
  if (!tokenOk(req)) return jsonError(401, "ADMIN_TOKEN 无效")

  const rows = await db.registrationCode.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      hint: true,
      maxUses: true,
      uses: true,
      expiresAt: true,
      revoked: true,
      createdAt: true,
      createdBy: true,
    },
  })
  return NextResponse.json({
    codes: rows.map((r) => ({
      id: r.id,
      hint: r.hint,
      maxUses: r.maxUses,
      uses: r.uses,
      remaining: Math.max(0, r.maxUses - r.uses),
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      expired: !!r.expiresAt && r.expiresAt.getTime() <= Date.now(),
      revoked: r.revoked,
      createdAt: r.createdAt.toISOString(),
    })),
  })
}

/** DELETE ?id=：吊销注册码（剩余次数立即作废；已注册的账号不受影响） */
export async function DELETE(req: NextRequest) {
  if (!ADMIN_TOKEN) return jsonError(503, "注册码管理未配置 ADMIN_TOKEN，端点已关闭")
  const ip = ipOf(req)
  const rl = consumeRate(`admin-codes:${ip}`, 10, 60_000)
  if (!rl.allowed) return jsonError(429, `操作过于频繁，请 ${rl.retryAfterSec} 秒后再试`)
  if (!tokenOk(req)) return jsonError(401, "ADMIN_TOKEN 无效")

  const id = req.nextUrl.searchParams.get("id") ?? ""
  if (!id) return jsonError(400, "缺少 id")
  const updated = await db.registrationCode.updateMany({ where: { id }, data: { revoked: true } })
  if (updated.count !== 1) return jsonError(404, "注册码不存在")
  return NextResponse.json({ ok: true })
}
