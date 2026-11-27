"use client"

import { useMemo, useState } from "react"
import { ChevronDown, Cloud, Hash, HelpCircle, Lock, LogOut, Plus, Settings2, ShieldCheck, Star, Trash2, X } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { roomDisplayName, useChatStore } from "@/lib/client/store"
import { AvatarOrb } from "./MessageList"
import { OrbitMark } from "./OrbitMark"

export function Sidebar() {
  const session = useChatStore((s) => s.session)
  const rooms = useChatStore((s) => s.rooms)
  const localRooms = useChatStore((s) => s.localRooms)
  const previews = useChatStore((s) => s.previews)
  const activeRoomId = useChatStore((s) => s.activeRoomId)
  const connection = useChatStore((s) => s.connection)
  const openRoom = useChatStore((s) => s.openRoom)
  const logout = useChatStore((s) => s.logout)
  const setSidebarOpen = useChatStore((s) => s.setSidebarOpen)
  const setCreateRoomOpen = useChatStore((s) => s.setCreateRoomOpen)
  const setCreateRoomTab = useChatStore((s) => s.setCreateRoomTab)
  const setAdminOpen = useChatStore((s) => s.setAdminOpen)
  const setSettingsOpen = useChatStore((s) => s.setSettingsOpen)
  const setNetdiskOpen = useChatStore((s) => s.setNetdiskOpen)
  const setFriendsOpen = useChatStore((s) => s.setFriendsOpen)
  const friendRequests = useChatStore((s) => s.friendRequests)
  const roomInvites = useChatStore((s) => s.roomInvites)
  const [confirmClear, setConfirmClear] = useState(false)

  const pendingSocial = friendRequests.length + roomInvites.length

  const sorted = useMemo(() => {
    return [...rooms].sort((a, b) => {
      const la = localRooms[a.id]?.lastActivityAt ?? Date.parse(a.createdAt)
      const lb = localRooms[b.id]?.lastActivityAt ?? Date.parse(b.createdAt)
      return lb - la
    })
  }, [rooms, localRooms])

  if (!session) return null

  const connText =
    connection === "online" ? "已连接 · 本地加密已启用" : connection === "connecting" ? "连接中…" : "已断线"

  return (
    <div className="sidebar-panel glass">
      {/* 品牌 */}
      <div className="flex items-center gap-3 px-2 pb-3">
        <OrbitMark size={34} />
        <div className="min-w-0">
          <div className="brand-title text-[13px]">NEBULA</div>
          <div className="brand-sub">cosmic chat</div>
        </div>
        <button
          className="icon-btn ml-auto md:hidden"
          aria-label="关闭侧栏"
          onClick={() => setSidebarOpen(false)}
        >
          <X className="size-5" />
        </button>
      </div>

      {/* 新建 / 加入房间 / 星友 / 星域网盘：2×2 网格（单行放 4 个按钮会挤压换行） */}
      <div className="grid grid-cols-2 gap-2">
        <button
          className="btn-ghost"
          onClick={() => {
            setCreateRoomTab("create")
            setCreateRoomOpen(true)
          }}
        >
          <Plus className="size-4 flex-none" aria-hidden="true" />
          新建房间
        </button>
        <button
          className="btn-ghost"
          onClick={() => {
            setCreateRoomTab("join")
            setCreateRoomOpen(true)
          }}
        >
          <Hash className="size-4 flex-none" aria-hidden="true" />
          加入房间
        </button>
        <button
          className="btn-ghost relative"
          aria-label={pendingSocial > 0 ? `星友与邀请（${pendingSocial} 项待处理）` : "星友与邀请"}
          title="星友与邀请"
          onClick={() => setFriendsOpen(true)}
        >
          <Star className="size-[18px] flex-none" aria-hidden="true" />
          星友与邀请
          {pendingSocial > 0 && (
            <span
              className="unread-badge absolute -right-1.5 -top-1.5 !px-1.5 !text-[10px]"
              aria-hidden="true"
            >
              {pendingSocial > 9 ? "9+" : pendingSocial}
            </span>
          )}
        </button>
        <button
          className="btn-ghost"
          aria-label="星域网盘"
          title="星域网盘"
          onClick={() => setNetdiskOpen(true)}
        >
          <Cloud className="size-[18px] flex-none" aria-hidden="true" />
          星域网盘
        </button>
      </div>

      {/* 房间列表 */}
      <nav
        aria-label="房间列表"
        className="cosmic-scroll mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto pb-2"
      >
        {sorted.length === 0 ? (
          <div className="t3 px-3 py-10 text-center text-[12.5px] leading-relaxed">
            还没有房间
            <br />
            创建一个，或用房间码加入
          </div>
        ) : (
          sorted.map((room) => {
            const meta = localRooms[room.id]
            const unread = meta?.unreadCount ?? 0
            const isDm = room.kind === "dm"
            const name = roomDisplayName(room, session.id)
            return (
              <button
                key={room.id}
                className={cn("room-item", room.id === activeRoomId && "active")}
                onClick={() => void openRoom(room.id)}
                aria-current={room.id === activeRoomId ? "true" : undefined}
              >
                {isDm ? (
                  <div className="relative flex-none" aria-hidden="true">
                    <AvatarOrb
                      avatar={room.members.find((m) => m.userId !== session.id)?.avatar || undefined}
                      name={name}
                      className="avatar-orb sm"
                    />
                    <span className="dm-star-badge" title="星友私人对话">
                      <Star className="size-2.5" />
                    </span>
                  </div>
                ) : (
                  <div className="avatar-orb sm" aria-hidden="true">
                    {room.name.slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="room-name">{name}</div>
                  <div className="room-preview">
                    {isDm && !previews[room.id]
                      ? "星友 · 私人对话"
                      : previews[room.id] || `${room.members.length} 名成员`}
                  </div>
                </div>
                {unread > 0 && (
                  <span className="unread-badge" aria-label={`${unread} 条未读`}>
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </button>
            )
          })
        )}
      </nav>

      {/* 底部：账户 + 连接状态（贴底，构成侧栏 footer） */}
      <div className="mt-auto space-y-2.5 border-t border-white/[0.07] pt-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="flex w-full items-center gap-3 rounded-2xl border border-transparent px-2 py-1.5 text-left transition hover:bg-white/5"
              aria-label="账户菜单"
            >
              <AvatarOrb avatar={session.avatar || undefined} name={session.username} />
              <div className="min-w-0 flex-1">
                <div className="t1 truncate text-[14px] font-semibold">{session.username}</div>
                <div className="t3 text-[11px]">{session.role === "admin" ? "管理员" : "成员"}</div>
              </div>
              <ChevronDown className="t3 size-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuLabel className="flex items-center gap-2">
              {session.username}
              {session.role === "admin" && <span className="role-badge">admin</span>}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
              <Settings2 className="size-4" /> 设置
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => useChatStore.getState().setAboutOpen(true)}>
              <HelpCircle className="size-4" /> 关于 NEBULA
            </DropdownMenuItem>
            {session.role === "admin" && (
              <DropdownMenuItem onClick={() => setAdminOpen(true)}>
                <ShieldCheck className="size-4" /> 用户管理
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => setConfirmClear(true)}
              className="text-[color:var(--danger)] focus:text-[color:var(--danger)]"
            >
              <Trash2 className="size-4" /> 清除本地数据并登出
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void logout()}>
              <LogOut className="size-4" /> 退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="flex items-center gap-2 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5">
          <span className={cn("conn-dot", connection)} aria-hidden="true" />
          <span className="t2 text-[11.5px]">{connText}</span>
          <Lock className="t3 ml-auto size-3.5" aria-hidden="true" />
        </div>
      </div>

      {/* 清除本地数据确认 */}
      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清除本地数据并登出？</AlertDialogTitle>
            <AlertDialogDescription>
              将删除此浏览器中所有 NEBULA 的 IndexedDB 数据库（包含全部聊天记录，无法找回），并清除登录
              Cookie。服务器端本就不保存任何消息副本。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void logout({ wipeLocal: true })}>
              清除并登出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
