import { NextRequest, NextResponse } from "next/server"

/**
 * CSP（Next 16 proxy，原 middleware）：
 * - script-src 禁止 unsafe-inline，采用 nonce + strict-dynamic；Next 会读取请求头中的
 *   CSP 自动为自家脚本附加相同 nonce。layout 中的引导小脚本同样以 x-nonce 标注。
 * - connect-src 限制为自身（socket.io 经由同源网关转发）+ 星链介质直链域
 *   （文件密文拉取；域外直链失败时客户端自动回退到同源代理 /api/files/fetch）；
 *   开发模式额外放开本地 ws/http（HMR 与本机中继联调）。
 * - media-src 显式允许 blob:（解密后的视频/音频 objectURL），避免落入 default-src 'self'。
 * - 不设置 frame-ancestors，避免阻断沙箱预览面板的 iframe 嵌入。
 * - Cloudflare Pages 部署时等价物是 _headers / hooks.server.ts，见 cloudflare/DEPLOY.md。
 */
export default function proxy(request: NextRequest) {
  // 诊断：记录非本机来源主机，用于区分预览面板 / 发布页 / 其他域名的路由是否到达沙盒
  const host = request.headers.get("host") ?? ""
  if (host && !host.startsWith("localhost") && !host.startsWith("127.0.0.1")) {
    console.log(`[origin] host=${host} path=${request.nextUrl.pathname}`)
  }
  const nonce = crypto.randomUUID()
  const isDev = process.env.NODE_ENV !== "production"
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'", // Tailwind 运行时样式；上线可收紧为 hash
    // img-src 额外放行星域中转存储直链（头像原图以直链形式展示）；
    // frame-src 放行 blob:（PDF 文档在气泡内经 objectURL 预览）
    "img-src 'self' data: blob: https://s3plus.meituan.net https://tc.qdqqd.com",
    "media-src 'self' blob:",
    "frame-src 'self' blob:",
    "font-src 'self' data:",
    // blob:：允许对解密结果 objectURL 发起 fetch（历史教训：图片下载曾因缺它被拦截）
    `connect-src 'self' blob: https://s3plus.meituan.net https://tc.qdqqd.com${isDev ? " ws://localhost:3000 ws://127.0.0.1:3000 http://127.0.0.1:3001 ws://127.0.0.1:3001" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ")

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set("Content-Security-Policy", csp)
  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin")
  return response
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
