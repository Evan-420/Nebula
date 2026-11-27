import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { hashCode } from "@/lib/server/codes"
import { jsonError } from "@/lib/server/http"
import { consumeRate } from "@/lib/server/rateLimit"
import { ipOf } from "@/lib/server/turnstile"

/**
 * 注册码预检（注册页输入注册码时展示提示语/有效性）：
 * - 只返回布尔 + 提示语 + 过期时间，不暴露其余元数据；
 * - 严格限流（IP 12 次/分钟）：注册码为高熵随机串（≈2^50），
 *   有限次探测无法枚举，但仍防止接口被刷。
 */
export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  const ip = ipOf(req)
  const rl = consumeRate(`code-info:${ip}`, 12, 60_000)
  if (!rl.allowed) return jsonError(429, `查询过于频繁，请 ${rl.retryAfterSec} 秒后再试`)

  const code = (req.nextUrl.searchParams.get("code") ?? "").trim()
  if (code.length < 6 || code.length > 32) return NextResponse.json({ valid: false })

  const rec = await db.registrationCode.findUnique({ where: { codeHash: hashCode(code) } })
  if (!rec || rec.revoked) return NextResponse.json({ valid: false })
  if (rec.expiresAt && rec.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json({ valid: false, reason: "expired" })
  }
  if (rec.uses >= rec.maxUses) {
    return NextResponse.json({ valid: false, reason: "exhausted" })
  }
  return NextResponse.json({
    valid: true,
    hint: rec.hint || "",
    remainingUses: rec.maxUses - rec.uses,
  })
}
