import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { hashPassword } from "@/lib/server/auth"
import { jsonError, requireAdmin } from "@/lib/server/http"

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/

export async function GET(req: NextRequest) {
  const auth = requireAdmin(req)
  if (auth.response) return auth.response
  const users = await db.user.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, username: true, role: true, disabled: true, createdAt: true, avatar: true },
  })
  return NextResponse.json({ users })
}

export async function POST(req: NextRequest) {
  const auth = requireAdmin(req)
  if (auth.response) return auth.response

  const body = (await req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null
  const username = typeof body?.username === "string" ? body.username.trim() : ""
  const password = typeof body?.password === "string" ? body.password : ""
  if (!USERNAME_RE.test(username)) return jsonError(400, "用户名需为 3-24 位字母、数字、下划线或短横线")
  if (password.length < 8 || password.length > 72) return jsonError(400, "临时密码长度需在 8-72 位之间")

  const exists = await db.user.findUnique({ where: { username } })
  if (exists) return jsonError(409, "用户名已存在")

  const passwordHash = await hashPassword(password)
  const created = await db.user.create({
    data: { username, passwordHash, role: "user" },
    select: { id: true, username: true, role: true, disabled: true, createdAt: true },
  })
  return NextResponse.json({ user: created }, { status: 201 })
}
