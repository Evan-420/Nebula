import { NextResponse } from "next/server"
import { ACCESS_COOKIE, REFRESH_COOKIE, sessionCookieOptions } from "@/lib/server/auth"

export async function POST() {
  const res = NextResponse.json({ ok: true })
  // 同时清除 access / refresh Cookie
  res.cookies.set(ACCESS_COOKIE, "", sessionCookieOptions(0))
  res.cookies.set(REFRESH_COOKIE, "", sessionCookieOptions(0))
  return res
}
