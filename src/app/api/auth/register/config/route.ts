import { NextResponse } from "next/server"
import { TURNSTILE_SITE_KEY } from "@/lib/server/secrets"

/**
 * 注册页公开配置（无需登录）：
 * - turnstileSiteKey：配置了才渲染人机验证组件（前端据此加载 CF 脚本）；
 * - 未配置（沙箱预览）时前端显示"预览模式未启用人机验证"说明，
 *   服务端在配置密钥后一律强制校验（见 turnstile.ts）。
 */
export const runtime = "nodejs"

export function GET() {
  return NextResponse.json({
    turnstileSiteKey: TURNSTILE_SITE_KEY || null,
  })
}
