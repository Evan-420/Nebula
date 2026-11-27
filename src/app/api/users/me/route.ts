import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"

/**
 * 头像字段维护：
 * - ""                清除头像（回退首字母星环）
 * - https 直链        星域中转存储上的头像原图（由 /api/users/me/avatar 直传产生）
 * - data URL（旧格式）早期版本的压缩 data URL，保留兼容；仍限制 ≤160KB
 */

const MAX_AVATAR_URL_LEN = 2048
const MAX_DATA_URL_BYTES = 160 * 1024
const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/
/** 头像直链仅允许已知的星域中转存储主机，防止把任意外链当头像注入其他成员界面 */
const AVATAR_URL_RE = /^https:\/\/(tc\.qdqqd\.com|s3plus\.meituan\.net)\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/

export async function PATCH(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const body = (await req.json().catch(() => null)) as { avatar?: unknown } | null
  if (typeof body?.avatar !== "string") return jsonError(400, "缺少头像数据")

  const avatar = body.avatar
  if (avatar !== "") {
    if (DATA_URL_RE.test(avatar)) {
      if (avatar.length > MAX_DATA_URL_BYTES) return jsonError(413, "头像图片过大，请重新选择")
    } else if (AVATAR_URL_RE.test(avatar)) {
      if (avatar.length > MAX_AVATAR_URL_LEN) return jsonError(413, "头像直链无效")
    } else {
      return jsonError(400, "头像格式不正确")
    }
  }

  await db.user.update({ where: { id: auth.user.id }, data: { avatar } })
  return NextResponse.json({ avatar })
}
