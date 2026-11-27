"use client"

import { useCallback, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react"
import { Loader2, Paperclip, SendHorizontal } from "lucide-react"
import { toast } from "sonner"
import { useChatStore } from "@/lib/client/store"

const MAX_LEN = 4000
const MIN_SEND_INTERVAL_MS = 200 // 客户端节流；服务端中继另有 10s/12 条滑动窗口限流
const MAX_BATCH_FILES = 6 // 单次选择/拖入的文件数上限（逐个串行处理）

export function Composer() {
  const activeRoomId = useChatStore((s) => s.activeRoomId)
  const connection = useChatStore((s) => s.connection)
  const sendMessage = useChatStore((s) => s.sendMessage)
  const sendFile = useChatStore((s) => s.sendFile)
  const emitTyping = useChatStore((s) => s.emitTyping)

  const [value, setValue] = useState("")
  const [sending, setSending] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const lastSendAt = useRef(0)

  const canSend = !!activeRoomId && connection === "online" && value.trim().length > 0 && !sending
  const canAttach = !!activeRoomId && connection === "online"

  const autosize = useCallback(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`
  }, [])

  async function submit() {
    if (!canSend) return
    const now = Date.now()
    if (now - lastSendAt.current < MIN_SEND_INTERVAL_MS) return
    lastSendAt.current = now

    const text = value
    setValue("")
    setSending(true)
    requestAnimationFrame(autosize)
    emitTyping(false)
    try {
      await sendMessage(text)
    } catch (err) {
      // 中继不可达等情形：恢复草稿并提示
      setValue(text)
      requestAnimationFrame(autosize)
      toast.error(err instanceof Error ? err.message : "发送失败")
    } finally {
      setSending(false)
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // isComposing：避免中文输入法选词回车被误判为发送
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    // 粘贴图片/文件：直接走星链发送，不落入输入框
    const files = Array.from(e.clipboardData?.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    dispatchFiles(files)
  }

  function dispatchFiles(files: File[]) {
    if (!canAttach) {
      toast.error("连接未就绪，稍后再试")
      return
    }
    if (files.length > MAX_BATCH_FILES) {
      toast.error(`单次最多发送 ${MAX_BATCH_FILES} 个文件`)
    }
    for (const f of files.slice(0, MAX_BATCH_FILES)) void sendFile(f)
  }

  return (
    <div className="border-t border-white/[0.07] p-3 sm:p-4">
      <form
        className="glass flex items-end gap-2 !rounded-[22px] p-2 pl-2"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="选择要发送的文件"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = "" // 允许连续选择同一文件
            if (files.length > 0) dispatchFiles(files)
          }}
        />
        <button
          type="button"
          className="icon-btn !h-[42px] !w-[42px] flex-none"
          disabled={!canAttach}
          aria-label="发送图片、视频或文件"
          title="发送图片 / 视频 / 文件（≤100MB）"
          onClick={() => fileRef.current?.click()}
        >
          <Paperclip className="size-[18px]" aria-hidden="true" />
        </button>
        <textarea
          ref={taRef}
          className="cosmic-scroll max-h-[148px] min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[15px] leading-relaxed text-[color:var(--text-1)] outline-none placeholder:text-[color:var(--text-3)]"
          rows={1}
          maxLength={MAX_LEN}
          value={value}
          placeholder={connection === "online" ? "发送一条讯息…" : "等待连接…"}
          disabled={!activeRoomId}
          onChange={(e) => {
            setValue(e.target.value)
            autosize()
            emitTyping(true)
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => emitTyping(false)}
          aria-label="消息输入框"
        />
        <button
          type="submit"
          className="btn-primary !h-[42px] !w-[42px] flex-none !p-0"
          disabled={!canSend}
          aria-label={sending ? "正在发送" : "发送消息"}
        >
          {sending ? (
            <Loader2 className="size-[18px] animate-spin" aria-hidden="true" />
          ) : (
            <SendHorizontal className="size-[18px]" aria-hidden="true" />
          )}
        </button>
      </form>
      <p className="t3 mt-1.5 px-2 text-[10.5px]">
        <span className="hidden sm:inline">
          Enter 发送 · Shift+Enter 换行 · 可拖入或粘贴文件 · 消息经端侧加密后存入本地
        </span>
        <span className="sm:hidden">可发送图片/视频/文件 · 端侧加密存储</span>
      </p>
    </div>
  )
}
