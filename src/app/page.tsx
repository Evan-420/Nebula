import { headers } from "next/headers"
import { ChatApp } from "@/components/chat/ChatApp"

/**
 * 服务端推断"本应用对外可达的绝对地址"：
 * 用于启动屏兜底（嵌入环境无法运行客户端脚本时，仍能给用户一个可点的逃生链接）。
 * 代理链下的真实对外域名取 x-forwarded-host / host。
 */
async function resolvePublicUrl(): Promise<string> {
  try {
    const h = await headers()
    const host = h.get("x-forwarded-host") ?? h.get("host")
    if (!host) return ""
    const proto = h.get("x-forwarded-proto")?.split(",")[0] ?? "https"
    return `${proto}://${host}`
  } catch {
    return ""
  }
}

export default async function Page() {
  const publicUrl = await resolvePublicUrl()
  return <ChatApp publicUrl={publicUrl} />
}
