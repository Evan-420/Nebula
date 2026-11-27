"use client"

import { useEffect } from "react"
import { createPortal } from "react-dom"
import { Rocket, X } from "lucide-react"
import { useChatStore } from "@/lib/client/store"
import { getMeta, setMeta } from "@/lib/client/db"
import { AboutContent } from "./AboutContent"

/**
 * 关于 NEBULA 全屏弹层：
 * - 三处入口共用：首次登录引导 / 设置-关于 / 侧栏账户菜单；
 * - 首登判定存 IndexedDB meta（每账户独立，键含用户 id）；
 * - 经 createPortal 挂 body（避免嵌套 transform 造成 fixed 错位）。
 */

const seenKey = (userId: string) => `about-seen-v1:${userId}`

export function AboutDialog() {
  const open = useChatStore((s) => s.aboutOpen)
  const setOpen = useChatStore((s) => s.setAboutOpen)
  const session = useChatStore((s) => s.session)

  // 首登引导：ready 后检查本账户是否看过
  useEffect(() => {
    if (!session) return
    void (async () => {
      const seen = await getMeta<boolean>(seenKey(session.id))
      if (!seen) {
        setOpen(true)
        await setMeta(seenKey(session.id), true)
      }
    })()
    // 仅在账户切换时检查一次
     
  }, [session?.id])

  if (!open || typeof document === "undefined") return null

  return createPortal(
    <div
      className="animate-in fade-in pointer-events-auto fixed inset-0 z-[70] flex flex-col bg-black/70 backdrop-blur-md duration-200"
      role="dialog"
      aria-modal="true"
      aria-label="关于 NEBULA"
      onClick={() => setOpen(false)}
    >
      <div
        className="cosmic-scroll glass view-in relative mx-auto my-auto max-h-[88vh] w-[min(680px,94vw)] overflow-y-auto rounded-3xl p-5 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="icon-btn absolute right-4 top-4 z-10 !bg-white/10"
          aria-label="关闭关于"
          onClick={() => setOpen(false)}
        >
          <X className="size-5" />
        </button>
        <AboutContent />
        <button
          type="button"
          className="btn-primary mt-5 w-full"
          onClick={() => setOpen(false)}
        >
          <Rocket className="size-4" aria-hidden="true" />
          开始使用
        </button>
      </div>
    </div>,
    document.body
  )
}
