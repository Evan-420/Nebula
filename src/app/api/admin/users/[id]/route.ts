import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireAdmin } from "@/lib/server/http"

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = requireAdmin(req)
  if (auth.response) return auth.response

  const { id } = await params
  const body = (await req.json().catch(() => null)) as { disabled?: unknown } | null
  if (typeof body?.disabled !== "boolean") return jsonError(400, "请求参数不合法")
  if (auth.user.id === id && body.disabled) return jsonError(400, "不能禁用当前登录的账户")

  const target = await db.user.findUnique({ where: { id } })
  if (!target) return jsonError(404, "用户不存在")

  const updated = await db.user.update({
    where: { id },
    data: { disabled: body.disabled },
    select: { id: true, username: true, role: true, disabled: true, createdAt: true },
  })
  return NextResponse.json({ user: updated })
}
