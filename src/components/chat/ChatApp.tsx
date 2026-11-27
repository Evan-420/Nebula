"use client"

import { useEffect } from "react"
import { useChatStore } from "@/lib/client/store"
import { CosmicBackground } from "./CosmicBackground"
import { LoginScreen } from "./LoginScreen"
import { MainShell } from "./MainShell"
import { OrbitMark } from "./OrbitMark"

export function ChatApp({ publicUrl = "" }: { publicUrl?: string }) {
  const status = useChatStore((s) => s.status)
  const boot = useChatStore((s) => s.boot)

  useEffect(() => {
    void boot()
  }, [boot])

  return (
    <>
      <CosmicBackground />
      {status === "boot" && <BootSplash publicUrl={publicUrl} />}
      {(status === "login" || status === "unlock") && <LoginScreen mode={status} />}
      {status === "ready" && <MainShell />}
    </>
  )
}

function BootSplash({ publicUrl }: { publicUrl: string }) {
  return (
    <div className="view-in flex h-dvh flex-col items-center justify-center gap-5 px-6" role="status" aria-label="正在加载">
      <div className="boot-pulse">
        <OrbitMark size={64} />
      </div>
      <p className="t3 text-xs tracking-[0.3em]">正在唤醒星域</p>
      {/* JS 被嵌入环境禁用/加载失败时的纯 CSS 兜底（14 秒后淡入，data-js=1 时永不出现） */}
      <div className="boot-fallback" role="alert">
        <p className="t3 text-[12px] leading-relaxed">
          若长时间停留在此界面，说明当前嵌入环境未能运行 NEBULA 脚本
          <br />
          （常见于部分发布/代理页面）。请刷新重试，或在新标签页中直接打开：
        </p>
        <p className="mt-2">
          <a
            href={publicUrl || "/"}
            target="_blank"
            rel="noreferrer"
            className="underline decoration-dotted underline-offset-4"
            style={{ color: "var(--accent-cyan)" }}
          >
            {publicUrl || "在新标签页打开 NEBULA"}
          </a>
        </p>
      </div>
      <noscript>
        <p className="t3 text-[12px]">NEBULA 需要启用 JavaScript 才能运行。</p>
      </noscript>
    </div>
  )
}
