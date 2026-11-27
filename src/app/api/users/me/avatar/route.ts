import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { randomBytes } from "crypto"
import { db } from "@/lib/db"
import { jsonError, requireUser } from "@/lib/server/http"
import { uploadToCarrier } from "@/lib/server/carrier"

/**
 * 头像直传：原图（不压缩）经服务端代理上传至星域中转存储，
 * 返回的 https 直链写入账户 avatar 字段并即刻生效。
 * - 与消息密文共用同一条出站通道，但头像本身为公开资料（与用户名同级），
 *   按需求不做端侧加密、不做压缩；
 * - 文件名服务端随机化（nbava-<hex>.<ext>），不泄露任何用户信息；
 * - magic bytes 嗅探校验，防止借本接口向公共存储投放任意非图片载荷。
 */

export const runtime = "nodejs"

/** 头像原图上限（与前端选择器一致） */
const MAX_AVATAR_BYTES = 12 * 1024 * 1024

/** 允许的图片扩展名 */
const EXT_RE = /^(png|jpg|jpeg|webp|gif)$/

function sniffImage(buf: Buffer, ext: string): boolean {
  if (buf.length < 12) return false
  switch (ext) {
    case "png":
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    case "jpg":
    case "jpeg":
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
    case "gif":
      return buf.subarray(0, 3).toString("ascii") === "GIF"
    case "webp":
      return buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP"
    default:
      return false
  }
}

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const ext = (req.nextUrl.searchParams.get("ext") ?? "").toLowerCase()
  if (!EXT_RE.test(ext)) return jsonError(400, "仅支持 PNG / JPG / WEBP / GIF 图片")

  const declaredLen = Number(req.headers.get("content-length") ?? "0")
  if (Number.isFinite(declaredLen) && declaredLen > MAX_AVATAR_BYTES) {
    return jsonError(413, "头像原图过大（>12MB）")
  }

  let raw: Buffer
  try {
    raw = Buffer.from(await req.arrayBuffer())
  } catch {
    return jsonError(400, "载荷读取失败")
  }
  if (raw.length === 0) return jsonError(400, "空载荷")
  if (raw.length > MAX_AVATAR_BYTES) return jsonError(413, "头像原图过大（>12MB）")
  if (!sniffImage(raw, ext)) return jsonError(400, "图片内容与格式不符")

  const result = await uploadToCarrier(`nbava-${randomBytes(10).toString("hex")}.${ext}`, raw)
  if (!result.ok) return jsonError(result.status, result.message)

  await db.user.update({ where: { id: auth.user.id }, data: { avatar: result.url } })
  return NextResponse.json({ avatar: result.url })
}
