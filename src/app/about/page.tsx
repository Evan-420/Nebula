import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { CosmicBackground } from "@/components/chat/CosmicBackground"
import { AboutContent } from "@/components/chat/AboutContent"

export const metadata = {
  title: "关于 NEBULA · 星云加密通讯",
  description:
    "NEBULA 平台完整介绍：安全模型、隐私承诺、功能导览与操作提示 —— 端侧加密、本地优先、服务端零知识。",
}

/**
 * 独立介绍页（/about）：与站内首登引导同源内容；未登录也可访问（不含任何账户数据）。
 *
 * 滚动结构说明：全局 body 为应用壳固定布局（overflow:hidden，供主界面 100dvh 网格使用），
 * 因此本页自带内部滚动容器（h-dvh + overflow-y-auto），长内容在此容器内滚动；
 * sticky 头部相对该容器吸附；min-h-full 内列保证短内容时页脚贴底、长内容时自然下推。
 */
export default function AboutPage() {
  return (
    <div className="cosmic-scroll relative h-dvh overflow-y-auto overscroll-contain">
      <CosmicBackground />
      <div className="relative flex min-h-full flex-col">
        <header className="sticky top-0 z-10 border-b border-white/[0.06] bg-black/25 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
            <Link
              href="/"
              className="btn-ghost !h-9 gap-1.5 px-3 text-[12.5px]"
              aria-label="返回 NEBULA"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              返回星域
            </Link>
            <p className="t3 ml-auto pl-2 text-[11.5px]">NEBULA · 关于</p>
          </div>
        </header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:py-8">
          <AboutContent />
        </main>
        <footer className="mt-auto px-4 pb-6 pt-2 text-center">
          <p className="t3 text-[11px]">NEBULA · 本地优先的宇宙风格加密通讯 · 服务端零留存</p>
        </footer>
      </div>
    </div>
  )
}
