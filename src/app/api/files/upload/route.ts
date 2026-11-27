import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { jsonError, requireUser } from "@/lib/server/http"
import { uploadToCarrier } from "@/lib/server/carrier"

/**
 * 星链中转上传代理（文件密文的唯一出站通道）：
 * 端到端保证：文件在浏览器内已完成 AES-256-GCM 加密，
 * 本服务自始至终只搬运密文（连文件名都是 nebula-xxxx.bin 随机名），
 * 解密密钥从不经过本接口。
 */

export const runtime = "nodejs"

/** 与中转存储一致的单文件上限 */
const MAX_CIPHER_BYTES = 100 * 1024 * 1024
/** 密文文件名（客户端生成的随机短名，仅此格式被接受） */
const NAME_RE = /^nebula-[0-9a-f]{1,32}\.bin$/

export async function POST(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const name = req.nextUrl.searchParams.get("name") ?? ""
  if (!NAME_RE.test(name)) return jsonError(400, "载荷名无效")

  const declaredLen = Number(req.headers.get("content-length") ?? "0")
  if (Number.isFinite(declaredLen) && declaredLen > MAX_CIPHER_BYTES) {
    return jsonError(413, "文件超过 100 MB 星链载荷上限")
  }

  let cipher: Buffer
  try {
    cipher = Buffer.from(await req.arrayBuffer())
  } catch {
    return jsonError(400, "载荷读取失败")
  }
  if (cipher.length === 0) return jsonError(400, "空载荷")
  if (cipher.length > MAX_CIPHER_BYTES) return jsonError(413, "文件超过 100 MB 星链载荷上限")

  const result = await uploadToCarrier(name, cipher)
  if (!result.ok) return jsonError(result.status, result.message)
  return NextResponse.json({ url: result.url })
}
