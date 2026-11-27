import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { jsonError, requireUser } from "@/lib/server/http"

/**
 * 星链介质同源回退代理（只读）：
 * 客户端直连密文直链通常可行（CSP 已放行介质域），但当返回的直链落在
 * 未知主机、或浏览器策略拦截跨域时，回退到本端点经服务端搬运密文。
 * 仅允许 https 且命中已知介质主机白名单，避免被当作开放代理（SSRF）。
 */

export const runtime = "nodejs"

const ALLOWED_HOSTS = new Set(["s3plus.meituan.net", "tc.qdqqd.com"])

export async function GET(req: NextRequest) {
  const auth = requireUser(req)
  if (auth.response) return auth.response

  const raw = req.nextUrl.searchParams.get("u") ?? ""
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    return jsonError(400, "无效直链")
  }
  if (target.protocol !== "https:" || !ALLOWED_HOSTS.has(target.hostname)) {
    return jsonError(400, "直链主机不在允许列表")
  }

  let upstream: Response
  try {
    upstream = await fetch(target.toString(), {
      headers: { "user-agent": "nebula-relay/1.0" },
      redirect: "follow",
    })
  } catch {
    return jsonError(502, "介质节点暂时不可达")
  }
  if (!upstream.ok || !upstream.body) {
    return jsonError(502, `介质节点响应异常（${upstream.status}）`)
  }
  // 载荷上限（与上传侧一致）：防开放代理滥用带宽
  const declared = Number(upstream.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > 100 * 1024 * 1024) {
    return jsonError(413, "介质载荷超出上限")
  }

  // 密文流式回传（不落盘、不缓存到共享层）
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
    },
  })
}
