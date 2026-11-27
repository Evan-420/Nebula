import type { NextRequest } from "next/server"
import { TURNSTILE_SECRET_KEY } from "./secrets"

/**
 * Cloudflare Turnstile 服务端校验（siteverify）：
 * - 必须在服务端完成 —— 前端 widget token 不可信；
 * - 生产（Cloudflare 部署）在 Worker 内调用同一端点（见 cloudflare/DEPLOY.md）；
 * - 沙箱预览未配置 TURNSTILE_SECRET_KEY 时放行并只警告一次（否则预览无法注册），
 *   配置密钥后强制校验、失败即拒绝 —— fail-closed。
 */

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
let warnedOnce = false

export interface TurnstileVerdict {
  ok: boolean
  /** ok=false 时的可读原因 */
  reason?: string
}

export async function verifyTurnstile(token: string | undefined, remoteIp: string): Promise<TurnstileVerdict> {
  if (!TURNSTILE_SECRET_KEY) {
    if (!warnedOnce) {
      warnedOnce = true
      console.warn("[turnstile] 未配置 TURNSTILE_SECRET_KEY：注册入口跳过人机校验（仅限沙箱预览，生产必须配置）")
    }
    return { ok: true }
  }
  if (!token) return { ok: false, reason: "请完成人机验证" }
  try {
    const body = new URLSearchParams({ secret: TURNSTILE_SECRET_KEY, response: token })
    if (remoteIp && remoteIp !== "local") body.set("remoteip", remoteIp)
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(6_000),
    })
    if (!res.ok) return { ok: false, reason: "人机验证服务暂不可用，请稍后再试" }
    const data = (await res.json().catch(() => null)) as { success?: boolean } | null
    if (data?.success === true) return { ok: true }
    return { ok: false, reason: "人机验证未通过，请重试" }
  } catch {
    return { ok: false, reason: "人机验证服务暂不可用，请稍后再试" }
  }
}

export function ipOf(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for")
  return xff?.split(",")[0]?.trim() || "local"
}
