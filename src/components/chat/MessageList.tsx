"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowDown,
  Copy,
  Download,
  File as FileIcon,
  Film,
  ImageIcon,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { useChatStore, type DisplayMessage, type UploadItem } from "@/lib/client/store"
import { formatDayDivider, formatTime } from "@/lib/client/format"
import { isRecalledText, parseFileText } from "@/lib/client/fileTransfer"
import { RECALL_WINDOW_MS } from "@/lib/client/socket"
import { FileMessage, requestMediaDownload } from "./FileMessage"

const EMPTY: DisplayMessage[] = []
const EMPTY_UPLOADS: UploadItem[] = []

type RowItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "msg"; key: string; msg: DisplayMessage; showSender: boolean; first: boolean }

function buildRows(messages: DisplayMessage[]): RowItem[] {
  const rows: RowItem[] = []
  let lastDay = ""
  let lastSender = ""
  let lastTs = 0
  for (const m of messages) {
    const day = formatDayDivider(m.createdAt)
    const breakGroup = m.senderId !== lastSender || m.createdAt - lastTs > 5 * 60_000
    if (day !== lastDay) {
      rows.push({ kind: "day", key: `day-${m.id}`, label: day })
      lastDay = day
    }
    rows.push({ kind: "msg", key: m.id, msg: m, showSender: breakGroup, first: breakGroup })
    lastSender = m.senderId
    lastTs = m.createdAt
  }
  return rows
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/** 头像球：有自定义头像显示图片（加载失败回退首字母，加载中淡入），否则首字母 */
export function AvatarOrb({
  avatar,
  name,
  className,
}: {
  avatar?: string
  name: string
  className?: string
}) {
  // 记录加载失败的 URL：换新头像后自动重试展示（派生状态，无需 effect）
  const [brokenUrl, setBrokenUrl] = useState("")
  const [loaded, setLoaded] = useState(false)
  const src = avatar && avatar !== brokenUrl ? avatar : ""
  return (
    <div className={cn("avatar-orb", className)} aria-hidden="true">
      {src ? (
        <img
          src={src}
          alt=""
          className={cn("avatar-img transition-opacity duration-300", loaded ? "opacity-100" : "opacity-0")}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setBrokenUrl(src)
            setLoaded(false)
          }}
        />
      ) : (
        name.slice(0, 1)
      )}
    </div>
  )
}

/**
 * 父组件以 key={roomId} 渲染：切换房间即重挂载，规避“在 effect 里同步重置状态”。
 *
 * 滚动判定（修复上下滑动误判）：
 * - nearBottomRef 以几何位置为准（距底 < 120px），scroll 事件实时更新；
 * - 程序化贴底滚动（autoScrollUntil 窗口）期间忽略 scroll 事件，
 *   避免平滑滚动中途被误判为“用户上滑”而闪出按钮；
 * - 用户滚轮 / 触摸滑动立即解除抑制；
 * - 内容高度变化（媒体解密加载、气泡重排）经 ResizeObserver 检测：
 *   原本贴底则保持贴底，不误报新消息悬停按钮。
 */
export function MessageList({ roomId }: { roomId: string }) {
  const messagesMap = useChatStore((s) => s.messages)
  const messages = messagesMap[roomId] ?? EMPTY
  const session = useChatStore((s) => s.session)
  const rooms = useChatStore((s) => s.rooms)
  const loadingRoom = useChatStore((s) => s.roomLoadingId === roomId)
  const uploads = useChatStore((s) => s.uploads[roomId] ?? EMPTY_UPLOADS)

  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const autoScrollUntil = useRef(0)
  const prevCountRef = useRef(messages.length)
  const [nearBottom, setNearBottom] = useState(true)
  const [seenCount, setSeenCount] = useState(messages.length)
  const pendingCount = Math.max(0, messages.length - seenCount)
  const hasContent = messages.length > 0 || uploads.length > 0

  // 房间成员头像映射（senderId → 头像直链 / data URL）
  const memberAvatars = useMemo(() => {
    const room = rooms.find((r) => r.id === roomId)
    const map: Record<string, string> = {}
    for (const m of room?.members ?? []) map[m.userId] = m.avatar
    return map
  }, [rooms, roomId])

  // 挂载时立即贴底（无动画，避免闪跳）
  useLayoutEffect(() => {
    const el = containerRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
      autoScrollUntil.current = Date.now() + 150
    }
  }, [])

  function isNearBottomNow(el: HTMLElement): boolean {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120
  }

  function scrollToBottom(smooth: boolean): void {
    const el = containerRef.current
    if (!el) return
    nearBottomRef.current = true
    autoScrollUntil.current = Date.now() + (smooth ? 700 : 150)
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto",
    })
  }

  // 用户滚动意图（滚轮 / 触摸滑动）立即解除程序滚动抑制
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const cancel = () => {
      autoScrollUntil.current = 0
    }
    el.addEventListener("wheel", cancel, { passive: true })
    el.addEventListener("touchmove", cancel, { passive: true })
    return () => {
      el.removeEventListener("wheel", cancel)
      el.removeEventListener("touchmove", cancel)
    }
  }, [])

  // 新消息：在底部或本人发送则贴底并标记已读；否则保持位置（按钮显示 pendingCount）
  useEffect(() => {
    const el = containerRef.current
    if (!el || messages.length === 0) return
    const count = messages.length
    const last = messages[count - 1]
    const isOwn = !!session && last?.senderId === session.id
    // 批量装载（打开房间拉取历史）不做平滑动画
    const batch = count - prevCountRef.current > 3
    prevCountRef.current = count
    if (nearBottomRef.current || isOwn) {
      // rAF 回调中同步外部系统（DOM）与状态：均在本帧绘制前生效，按钮不会闪现
      requestAnimationFrame(() => {
        scrollToBottom(!batch)
        setSeenCount(count)
        setNearBottom(true)
      })
    }
  }, [messages, session])

  // 上传项出现/推进：上传气泡属于本人内容，保持贴底
  useEffect(() => {
    const el = containerRef.current
    if (!el || uploads.length === 0) return
    if (nearBottomRef.current) scrollToBottom(true)
  }, [uploads])

  // 内容高度变化：原本贴底则钉住底部（图片加载/气泡换行不再把用户“顶离”底部）
  useEffect(() => {
    const el = containerRef.current
    const content = contentRef.current
    if (!el || !content || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      if (!nearBottomRef.current) return
      autoScrollUntil.current = Math.max(autoScrollUntil.current, Date.now() + 150)
      el.scrollTop = el.scrollHeight
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [hasContent])

  function onScroll() {
    const el = containerRef.current
    if (!el) return
    // 程序化贴底滚动进行中：跳过误判
    if (Date.now() < autoScrollUntil.current) return
    const isNear = isNearBottomNow(el)
    nearBottomRef.current = isNear
    if (isNear) setSeenCount(messages.length)
    if (isNear !== nearBottom) setNearBottom(isNear)
  }

  function jumpToBottom() {
    setSeenCount(messages.length)
    setNearBottom(true)
    scrollToBottom(true)
  }

  const rows = useMemo(() => buildRows(messages), [messages])
  // 首次打开且尚未解密完成：骨架气泡（避免空态文案一闪而过）
  const showSkeleton = loadingRoom && !hasContent

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={containerRef}
        onScroll={onScroll}
        className="cosmic-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2 sm:px-5"
        role="log"
        aria-label="聊天消息"
      >
        {showSkeleton ? (
          <RoomSkeleton />
        ) : !hasContent ? (
          <div className="t3 flex h-full min-h-40 items-center justify-center text-[13px]">
            尚无讯息 —— 发送第一条，让星域亮起来
          </div>
        ) : (
          <div ref={contentRef}>
            {rows.map((row) =>
              row.kind === "day" ? (
                <div className="day-divider" key={row.key}>
                  <span>{row.label}</span>
                </div>
              ) : (
                <MessageRow
                  key={row.key}
                  row={row}
                  own={!!session && row.msg.senderId === session.id}
                  avatar={memberAvatars[row.msg.senderId]}
                />
              )
            )}
            {uploads.map((u) => (
              <UploadBubble key={u.id} item={u} roomId={roomId} />
            ))}
          </div>
        )}
      </div>

      {(pendingCount > 0 || !nearBottom) && (
        <button
          className="glass absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-[12.5px]"
          onClick={jumpToBottom}
          aria-label="跳到最新消息"
        >
          <ArrowDown className="t2 size-3.5" aria-hidden="true" />
          <span className="t2">{pendingCount > 0 ? `${pendingCount} 条新消息` : "回到最新"}</span>
        </button>
      )}
    </div>
  )
}

function MessageRow({
  row,
  own,
  avatar,
}: {
  row: Extract<RowItem, { kind: "msg" }>
  own: boolean
  avatar?: string
}) {
  const retrySendMessage = useChatStore((s) => s.retrySendMessage)
  const discardMessage = useChatStore((s) => s.discardMessage)
  const recallMessage = useChatStore((s) => s.recallMessage)

  const msg = row.msg
  const recalled = isRecalledText(msg.text)
  const file = recalled ? null : parseFileText(msg.text)
  const failed = msg.status === "failed"
  const sending = msg.status === "sending"
  // 撤回窗口：发送超过 3 分钟的消息不再展示撤回入口（点击路径另有时效拦截）
  const recallable = own && Date.now() - msg.createdAt <= RECALL_WINDOW_MS

  function copyText() {
    if (file) {
      void navigator.clipboard?.writeText(file.n).then(
        () => toast.success("已复制文件名"),
        () => toast.error("复制失败")
      )
      return
    }
    void navigator.clipboard?.writeText(msg.text).then(
      () => toast.success("已复制"),
      () => toast.error("复制失败")
    )
  }

  return (
    <div className={cn("msg-row", own && "own", row.first && "first")}>
      {/* 头像仅显示在消息组首行，与用户名平行对齐（顶部对齐） */}
      {!own && row.first && (
        <AvatarOrb avatar={avatar} name={msg.senderName} className="avatar-orb sm msg-avatar" />
      )}
      {/* 列级定宽约束：唯一宽度上限所在处（气泡自身 max-width:100% 相对本列解析） */}
      <div
        className={cn(
          "flex max-w-[min(78%,560px)] flex-col",
          own ? "items-end" : "items-start"
        )}
      >
        {!own && row.showSender && <span className="msg-sender">{msg.senderName}</span>}

        {recalled ? (
          <div className="msg-recalled" title={formatTime(msg.createdAt)}>
            {own ? "你" : msg.senderName} 撤回了一条消息
            <span className="msg-recalled-time">{formatTime(msg.createdAt)}</span>
          </div>
        ) : file ? (
          <div className={cn("msg-bubble", own && "own", "msg-media-bubble")}>
            <FileMessage msgId={msg.id} payload={file} />
            <span className="msg-time">{formatTime(msg.createdAt)}</span>
          </div>
        ) : (
          <div className={cn("msg-bubble", own && "own", failed && "failed")}>
            {msg.text}
            <span className="msg-time" title={new Date(msg.createdAt).toLocaleString()}>
              {formatTime(msg.createdAt)}
            </span>
          </div>
        )}

        {/* 状态行 + 悬浮操作（本人消息显示发送状态） */}
        {(own || !recalled) && (
          <div className={cn("msg-meta", own && "own")}>
            {own && sending && (
              <span className="msg-status">
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                发送中
              </span>
            )}
            {own && failed && (
              <>
                <span className="msg-status failed">
                  <AlertCircle className="size-3" aria-hidden="true" />
                  {msg.error ?? "发送失败"}
                </span>
                <button
                  type="button"
                  className="btn-ghost !h-6 !px-2 text-[11px]"
                  onClick={() => void retrySendMessage(msg.roomId, msg.id)}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  重发
                </button>
                <button
                  type="button"
                  className="btn-ghost !h-6 !px-2 text-[11px]"
                  onClick={() => void discardMessage(msg.roomId, msg.id)}
                >
                  <X className="size-3" aria-hidden="true" />
                  丢弃
                </button>
              </>
            )}
            {!recalled && (
              <div className="msg-actions">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="icon-btn !size-6 hover:!bg-white/10"
                      aria-label="消息操作"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <MoreHorizontal className="size-3.5" aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align={own ? "end" : "start"} className="w-40">
                    {file && (
                      <DropdownMenuItem onClick={() => requestMediaDownload(msg.id)}>
                        <Download className="size-4" />
                        {file.t === "image" ? "下载图片" : file.t === "video" ? "下载视频" : "下载文件"}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={copyText}>
                      <Copy className="size-4" /> 复制{file ? "文件名" : "文本"}
                    </DropdownMenuItem>
                    {own && recallable && (
                      <DropdownMenuItem onClick={() => void recallMessage(msg.roomId, msg.id)}>
                        <Undo2 className="size-4" /> 撤回
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      onClick={() => void discardMessage(msg.roomId, msg.id)}
                      className="text-[color:var(--danger)] focus:text-[color:var(--danger)]"
                    >
                      <Trash2 className="size-4" /> 删除（仅本机）
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** 房间历史装载骨架：模拟消息行的头像 + 气泡形态，与最终布局同构 */
function RoomSkeleton() {
  return (
    <div className="space-y-4 py-3" role="status" aria-label="正在装载房间历史" aria-busy="true">
      {[0, 1, 2, 3].map((i) => {
        const own = i === 2
        return (
          <div key={i} className={cn("msg-row", own && "own")} aria-hidden="true">
            {!own && <div className="avatar-orb sm sk-shimmer" />}
            <div className={cn("flex max-w-[min(78%,560px)] flex-col", own ? "items-end" : "items-start")}>
              {!own && <div className="sk-shimmer h-2.5 w-16 rounded-full" />}
              <div
                className={cn("sk-shimmer rounded-2xl", own ? "rounded-br-md" : "rounded-bl-md")}
                style={{ width: `${52 + ((i * 13) % 30)}%`, minWidth: 120, height: 38 + (i % 2) * 22 }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function UploadBubble({ item, roomId }: { item: UploadItem; roomId: string }) {
  const retryUpload = useChatStore((s) => s.retryUpload)
  const dismissUpload = useChatStore((s) => s.dismissUpload)
  const pct = Math.round(item.progress * 100)
  const statusText =
    item.status === "encrypting"
      ? "端侧加密中…"
      : item.status === "uploading"
        ? `星链传输 ${pct}%`
        : item.status === "finalizing"
          ? "封包发信中…"
          : (item.error ?? "传输失败")

  return (
    <div className="msg-row own first" aria-live="polite">
      <div className="flex max-w-[min(78%,560px)] flex-col items-end">
        <div
          className={cn(
            "msg-bubble own msg-media-bubble w-[min(330px,76vw)] max-w-full",
            item.status === "error" && "failed"
          )}
        >
          <div className="flex items-center gap-3">
            <div className="msg-file-icon" aria-hidden="true">
              {item.kind === "image" ? (
                <ImageIcon className="size-5" />
              ) : item.kind === "video" ? (
                <Film className="size-5" />
              ) : (
                <FileIcon className="size-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium text-[color:var(--text-1)]" title={item.name}>
                {item.name}
              </p>
              <div
                className={cn(
                  "mt-1.5 h-1 overflow-hidden rounded-full bg-white/15",
                  item.status === "error" && "bg-red-400/20"
                )}
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`上传进度 ${statusText}`}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{
                    width:
                      item.status === "error"
                        ? "100%"
                        : item.status === "encrypting"
                          ? "6%"
                          : `${Math.max(6, pct)}%`,
                    background:
                      item.status === "error"
                        ? "rgba(248,113,113,.75)"
                        : "linear-gradient(90deg, var(--accent-cyan), var(--accent-violet))",
                  }}
                />
              </div>
              <p
                className={cn(
                  "mt-1 text-[11px]",
                  item.status === "error" ? "text-red-300" : "t3"
                )}
              >
                {statusText}
              </p>
            </div>
          </div>
          {/* 失败保留：重试 / 移除（不自动消失） */}
          {item.status === "error" && (
            <div className="mt-2 flex justify-end gap-2 border-t border-white/[0.08] pt-2">
              <button
                type="button"
                className="btn-primary !h-7 gap-1 px-3 text-[11.5px]"
                onClick={() => void retryUpload(roomId, item.id)}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                重新发送
              </button>
              <button
                type="button"
                className="btn-ghost !h-7 px-3 text-[11.5px]"
                onClick={() => dismissUpload(roomId, item.id)}
              >
                移除
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
