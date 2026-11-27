import type { Metadata, Viewport } from "next"
import { headers } from "next/headers"
import { Toaster } from "sonner"
import "./globals.css"

export const metadata: Metadata = {
  title: "NEBULA · 星云加密通讯",
  description:
    "本地优先的宇宙风格加密聊天 —— 消息仅以 AES-256-GCM 加密存储于你的浏览器，服务器零留存。",
  keywords: ["NEBULA", "加密聊天", "本地优先", "IndexedDB", "AES-256-GCM"],
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#05060a",
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // 读取 proxy 注入的 CSP nonce：引导脚本与 Next 自家脚本同策略，否则会被 strict-dynamic 拦截
  const nonce = (await headers()).get("x-nonce") ?? undefined
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="antialiased">
        {/* 客户端脚本可运行的标记：boot 兜底提示据此自我隐藏（脚本被禁时 14s 后提示淡入） */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: `document.documentElement.dataset.js="1"` }}
        />
        {children}
        <Toaster position="top-center" theme="dark" toastOptions={{ className: "glass-toast" }} />
      </body>
    </html>
  )
}
