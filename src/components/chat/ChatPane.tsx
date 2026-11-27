"use client"

import { useMemo, useRef, useState, type DragEvent } from "react"
import { Megaphone, PanelLeft, Plus, Settings2, Sparkles, Star, Users } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { roomDisplayName, useChatStore } from "@/lib/client/store"
import { Composer } from "./Composer"
import { AvatarOrb, MessageList } from "./MessageList"
import { OrbitMark } from "./OrbitMark"

export function ChatPane() {
  const activeRoomId = useChatStore((s) => s.activeRoomId)
  const rooms = useChatStore((s) => s.rooms)
  const typing = useChatStore((s) => s.typing)
  const session = useChatStore((s) => s.session)
  const connection = useChatStore((s) => s.connection)
  const sendFile = useChatStore((s) => s.sendFile)
  const setSidebarOpen = useChatStore((s) => s.setSidebarOpen)
  const setCreateRoomOpen = useChatStore((s) => s.setCreateRoomOpen)
  const setCreateRoomTab = useChatStore((s) => s.setCreateRoomTab)
  const setRoomManageOpen = useChatStore((s) => s.setRoomManageOpen)

  // 拖拽上传：dragenter/leave 计数器法，避免子元素抖动闪烁
  const [dragOver, setDragOver] = useState(false)
  const dragDepth = useRef(0)

  const room = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? null,
    [rooms, activeRoomId]
  )
  const typingUsers = activeRoomId ? Object.values(typing[activeRoomId] ?? {}) : []
  const isOwner = !!room && !!session && room.creatorId === session.id
  const isDm = room?.kind === "dm"
  const dmPeerUser = room && session ? room.members.find((m) => m.userId !== session.id) : null

  function onDragEnter(e: DragEvent<HTMLDivElement>) {
    if (!room || connection !== "online") return
    if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return
    e.preventDefault()
    dragDepth.current += 1
    setDragOver(true)
  }

  function onDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragOver(false)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    dragDepth.current = 0
    setDragOver(false)
    if (!room) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    if (files.length > 6) {
      // 逐个发送，超出部分提示
      for (const f of files.slice(0, 6)) void sendFile(f)
      return
    }
    for (const f of files) void sendFile(f)
  }

  if (!room) {
    return (
      <div className="relative flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
        <button
          className="icon-btn absolute left-2 top-2 md:hidden"
          aria-label="打开房间列表"
          onClick={() => setSidebarOpen(true)}
        >
          <PanelLeft className="size-5" />
        </button>
        <div className="opacity-70">
          <OrbitMark size={88} />
        </div>
        <div>
          <h2 className="t1 text-[17px] font-semibold">选择一个星域开始对话</h2>
          <p className="t2 mt-1.5 text-[13px]">从左侧选择房间，或创建 / 加入一个新的房间</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            className="btn-primary h-11"
            onClick={() => {
              setCreateRoomTab("create")
              setCreateRoomOpen(true)
            }}
          >
            <Plus className="size-4" aria-hidden="true" />
            创建房间
          </button>
          <button
            className="btn-ghost h-11"
            onClick={() => {
              setCreateRoomTab("join")
              setCreateRoomOpen(true)
            }}
          >
            加入房间
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault()
      }}
      onDrop={onDrop}
    >
      <header className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2.5 sm:px-5 sm:py-3">
        <button
          className="icon-btn md:hidden"
          aria-label="打开房间列表"
          onClick={() => setSidebarOpen(true)}
        >
          <PanelLeft className="size-5" />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {isDm && dmPeerUser ? (
            <AvatarOrb
              avatar={dmPeerUser.avatar || undefined}
              name={dmPeerUser.username}
              className="avatar-orb sm flex-none"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <h2 className="t1 truncate text-[15.5px] font-semibold">
              {room ? roomDisplayName(room, session?.id) : ""}
            </h2>
            <p className="t2 flex h-4 items-center gap-1 text-[12px]" aria-live="polite">
              {typingUsers.length > 0 ? (
                <span style={{ color: "var(--accent-cyan)" }}>
                  <span className="typing-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {typingUsers.length === 1
                    ? `${typingUsers[0].username} 正在输入`
                    : `${typingUsers.length} 人正在输入`}
                </span>
              ) : isDm ? (
                <span className="inline-flex items-center gap-1">
                  <Star className="size-3" aria-hidden="true" />
                  星友 · 私人对话
                </span>
              ) : (
                `${room.members.length} 名成员${isOwner ? " · 你是房主" : ""}`
              )}
            </p>
          </div>
        </div>

        {/* 房间管理入口（dm：对话信息与星友管理） */}
        <button
          className="icon-btn"
          aria-label={isDm ? "对话信息与星友管理" : "房间设置与管理"}
          title={isDm ? "对话信息与星友管理" : "房间设置与管理"}
          onClick={() => setRoomManageOpen(true)}
        >
          <Settings2 className="size-[18px]" />
        </button>

        {!isDm && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="icon-btn" aria-label="查看房间成员">
                <Users className="size-[18px]" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>房间成员（{room.members.length}）</DropdownMenuLabel>
              <div className="cosmic-scroll max-h-64 overflow-y-auto">
                {room.members.map((m) => (
                  <div
                    key={m.userId}
                    className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px]"
                  >
                    <AvatarOrb avatar={m.avatar || undefined} name={m.username} className="avatar-orb sm" />
                    <span className="t1">{m.username}</span>
                    {session && m.userId === session.id ? (
                      <span className="t3 ml-auto text-[10.5px]">你</span>
                    ) : m.userId === room.creatorId ? (
                      <span className="t3 ml-auto text-[10.5px]">房主</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>

      {/* 房间公告栏（dm 无公告） */}
      {!isDm && room.announcement && (
        <div className="room-announcement" role="note" aria-label="房间公告">
          <Megaphone className="mt-0.5 size-4 flex-none" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
          <div className="min-w-0">
            <p>{room.announcement}</p>
            {room.announcementBy && (
              <p className="ann-meta">由 {room.announcementBy} 发布</p>
            )}
          </div>
        </div>
      )}

      <MessageList key={room.id} roomId={room.id} />
      <Composer />
      {dragOver && (
        <div
          className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed backdrop-blur-sm"
          style={{
            borderColor: "rgba(126, 184, 218, 0.55)",
            background: "rgba(10, 16, 30, 0.55)",
          }}
          role="status"
          aria-label="拖拽上传"
        >
          <Sparkles className="size-7" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
          <p className="t1 text-[15px] font-semibold">松手即发送</p>
          <p className="t3 text-[12px]">图片 / 视频 / 文件 · 单个 ≤ 100 MB · 离开前完成端侧加密</p>
        </div>
      )}
    </div>
  )
}
