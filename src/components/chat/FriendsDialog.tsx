"use client"

import { useEffect, useState } from "react"
import {
  BadgeCheck,
  Check,
  Copy,
  DoorOpen,
  Loader2,
  MessageCircle,
  Search,
  Star,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { api } from "@/lib/client/api"
import { useChatStore } from "@/lib/client/store"
import { AvatarOrb } from "./MessageList"

/**
 * 星友与邀请（一个入口集中处理三类社交事件）：
 * 1. 我的星友码（复制分享）
 * 2. 添加星友：完整用户名（精确匹配）或 SX-星友码；需对方同意
 * 3. 收到的星友请求 / 房间邀请：同意 / 拒绝；星友列表可一键进入私人对话
 */
export function FriendsDialog() {
  const open = useChatStore((s) => s.friendsOpen)
  const setOpen = useChatStore((s) => s.setFriendsOpen)
  const friends = useChatStore((s) => s.friends)
  const friendRequests = useChatStore((s) => s.friendRequests)
  const friendOutgoing = useChatStore((s) => s.friendOutgoing)
  const friendCode = useChatStore((s) => s.friendCode)
  const roomInvites = useChatStore((s) => s.roomInvites)
  const rooms = useChatStore((s) => s.rooms)
  const openRoom = useChatStore((s) => s.openRoom)
  const loadSocial = useChatStore((s) => s.loadSocial)
  const sendFriendRequest = useChatStore((s) => s.sendFriendRequest)
  const respondFriendRequest = useChatStore((s) => s.respondFriendRequest)
  const removeFriend = useChatStore((s) => s.removeFriend)
  const respondRoomInvite = useChatStore((s) => s.respondRoomInvite)

  const [tab, setTab] = useState<"friends" | "requests">("friends")
  const [query, setQuery] = useState("")
  const [searchState, setSearchState] = useState<
    { phase: "idle" } | { phase: "typing" } | { phase: "loading" } | { phase: "done"; user?: { id: string; username: string; avatar: string } }
  >({ phase: "idle" })
  const [sending, setSending] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<{ userId: string; username: string } | null>(null)

  useEffect(() => {
    if (open) {
      setTab(friendRequests.length + roomInvites.length > 0 ? "requests" : "friends")
      setQuery("")
      setSearchState({ phase: "idle" })
      setConfirmRemove(null)
      void loadSocial()
    }
  }, [open])

  // 精确搜索（与房间选人同一模式）：星友码直接可发，用户名需完整匹配后才展示可添加项
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setSearchState({ phase: "idle" })
      return
    }
    if (/^SX-/i.test(q)) {
      setSearchState({ phase: "done" }) // 星友码模式：直接发送，无需搜索
      return
    }
    if (q.length < 3) {
      setSearchState({ phase: "typing" })
      return
    }
    setSearchState({ phase: "loading" })
    const t = setTimeout(() => {
      api<{ users: { id: string; username: string; avatar: string }[] }>(
        `/api/users?username=${encodeURIComponent(q)}`
      )
        .then((r) => setSearchState({ phase: "done", user: r.users[0] }))
        .catch(() => setSearchState({ phase: "done" }))
    }, 400)
    return () => clearTimeout(t)
  }, [query])

  const pendingCount = friendRequests.length + roomInvites.length

  async function addFriend(e: React.FormEvent) {
    e.preventDefault()
    const q = query.trim()
    if (!q || sending) return
    const isCode = /^SX-/i.test(q)
    setSending(true)
    try {
      const message = await sendFriendRequest(isCode ? { code: q.toUpperCase() } : { username: q })
      toast.success(message)
      setQuery("")
      setSearchState({ phase: "idle" })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送失败")
    } finally {
      setSending(false)
    }
  }

  async function handleFriendReq(id: string, accept: boolean) {
    if (busyId) return
    setBusyId(id)
    try {
      await respondFriendRequest(id, accept)
      toast.success(accept ? "已同意星友请求" : "已拒绝")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setBusyId(null)
    }
  }

  async function handleInvite(id: string, accept: boolean) {
    if (busyId) return
    setBusyId(id)
    try {
      await respondRoomInvite(id, accept)
      if (!accept) toast.success("已拒绝邀请")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setBusyId(null)
    }
  }

  async function handleRemoveFriend() {
    if (!confirmRemove || busyId) return
    setBusyId(confirmRemove.userId)
    try {
      await removeFriend(confirmRemove.userId)
      toast.success(`已移除星友 ${confirmRemove.username}`)
      setConfirmRemove(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setBusyId(null)
    }
  }

  function copyCode() {
    void navigator.clipboard?.writeText(friendCode).then(
      () => toast.success("星友码已复制"),
      () => toast.error("复制失败")
    )
  }

  /** 打开与星友的私人对话（不存在则刷新后重试一次；正常情况下星友必有 dm 房间） */
  async function openDm(userId: string) {
    if (busyId) return
    setBusyId(userId)
    try {
      let dm = rooms.find((r) => r.kind === "dm" && r.members.some((m) => m.userId === userId))
      if (!dm) {
        // 列表可能未刷新（如刚成为星友）：补拉一次
        await useChatStore.getState().refreshRooms()
        dm = useChatStore.getState().rooms.find(
          (r) => r.kind === "dm" && r.members.some((m) => m.userId === userId)
        )
      }
      if (dm) {
        setOpen(false)
        await openRoom(dm.id)
      } else {
        toast.error("私人对话暂不可用，请稍后重试")
      }
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Star className="size-[18px]" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
            星友与邀请
          </DialogTitle>
          <DialogDescription>
            添加星友需对方同意；房间邀请同意后立即入房。互为星友后自动开启私人对话。
          </DialogDescription>
        </DialogHeader>

        {/* 页签 */}
        <div className="flex gap-1 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "friends"}
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition",
              tab === "friends" ? "bg-white/10 text-[color:var(--text-1)]" : "t2 hover:bg-white/5"
            )}
            onClick={() => setTab("friends")}
          >
            <UserPlus className="size-4" aria-hidden="true" />
            我的星友（{friends.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "requests"}
            className={cn(
              "relative flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition",
              tab === "requests" ? "bg-white/10 text-[color:var(--text-1)]" : "t2 hover:bg-white/5"
            )}
            onClick={() => setTab("requests")}
          >
            <DoorOpen className="size-4" aria-hidden="true" />
            请求与邀请
            {pendingCount > 0 && (
              <span className="unread-badge !static !ml-1 !px-1.5 !text-[10px]">{pendingCount}</span>
            )}
          </button>
        </div>

        {tab === "friends" ? (
          <div className="space-y-4">
            {/* 我的星友码 */}
            <section className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3.5">
              <div className="min-w-0">
                <p className="t1 text-[12.5px] font-medium">我的星友码</p>
                <p className="t3 text-[11px]">分享给同伴，凭码即可向你发起星友申请</p>
              </div>
              <button type="button" className="room-code-chip !py-1.5 !text-[13px]" onClick={copyCode}>
                {friendCode || "生成中…"}
                <Copy className="size-3.5 opacity-70" aria-hidden="true" />
              </button>
            </section>

            {/* 添加星友（与房间选人同模式：完整用户名精确匹配 / SX-星友码直接发送） */}
            <section>
              <p className="t1 mb-2 text-[13px] font-medium">添加星友</p>
              <form onSubmit={addFriend} className="space-y-2">
                <div className="relative">
                  <Search
                    className="t3 pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    className="field !h-10"
                    placeholder="完整用户名 或 SX-XXXXXX"
                    value={query}
                    maxLength={24}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label="完整用户名或星友码"
                    disabled={sending}
                  />
                </div>
                {query.trim() && (searchState.phase === "typing" || searchState.phase === "loading") && (
                  <p className="t3 px-1 text-[11.5px]">
                    {searchState.phase === "typing" ? "继续输入…（用户名至少 3 位）" : "正在查找…"}
                  </p>
                )}
                {searchState.phase === "done" && (
                  <div>
                    {/^SX-/i.test(query.trim()) ? (
                      <p className="t3 px-1 text-[11.5px]">星友码已就绪，点击发送即可申请</p>
                    ) : searchState.user ? (
                      <div className="member-chip w-fit" aria-label={`找到用户 ${searchState.user.username}`}>
                        <AvatarOrb
                          avatar={searchState.user.avatar || undefined}
                          name={searchState.user.username}
                          className="avatar-orb sm"
                        />
                        <UserPlus className="size-3.5" aria-hidden="true" />
                        {searchState.user.username}
                      </div>
                    ) : (
                      <p className="t3 px-1 text-[11.5px]">
                        没有匹配「{query.trim()}」的用户（需输入完整用户名）
                      </p>
                    )}
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="btn-primary !h-9 gap-1.5 px-4 text-[12.5px]"
                    disabled={
                      sending ||
                      !query.trim() ||
                      (!/^SX-/i.test(query.trim()) &&
                        !(searchState.phase === "done" && searchState.user))
                    }
                  >
                    {sending ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <UserPlus className="size-3.5" aria-hidden="true" />
                    )}
                    发送申请
                  </button>
                </div>
              </form>
              <p className="t3 mt-1.5 text-[11px] leading-relaxed">
                用户名需完整输入（精确匹配，不支持模糊搜索）；等待对方同意后互为星友。
              </p>
            </section>

            {/* 好友列表 */}
            <section>
              <p className="t1 mb-2 text-[13px] font-medium">星友列表</p>
              {friends.length === 0 ? (
                <p className="t3 py-6 text-center text-[12.5px]">
                  还没有星友 —— 用上方搜索框或星友码添加
                </p>
              ) : (
                <ul className="cosmic-scroll max-h-56 space-y-1 overflow-y-auto pr-1">
                  {friends.map((f) => (
                    <li
                      key={f.userId}
                      className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-white/[0.04]"
                    >
                      <AvatarOrb avatar={f.avatar || undefined} name={f.username} />
                      <div className="min-w-0 flex-1">
                        <p className="t1 truncate text-[13.5px] font-medium">{f.username}</p>
                        <p className="t3 text-[11px]">
                          {new Date(f.since).toLocaleDateString()} 结为星友
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn-ghost !h-8 gap-1.5 px-3 text-[11.5px]"
                        aria-label={`与 ${f.username} 私人对话`}
                        disabled={busyId === f.userId}
                        onClick={() => void openDm(f.userId)}
                      >
                        {busyId === f.userId ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <MessageCircle className="size-3.5" aria-hidden="true" />
                        )}
                        发消息
                      </button>
                      <button
                        type="button"
                        className="icon-btn !size-8 hover:!text-[color:var(--danger)]"
                        aria-label={`移除星友 ${f.username}`}
                        disabled={busyId === f.userId}
                        onClick={() => setConfirmRemove({ userId: f.userId, username: f.username })}
                      >
                        <UserMinus className="size-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 我发出的待处理请求 */}
            {friendOutgoing.length > 0 && (
              <section>
                <p className="t1 mb-2 text-[13px] font-medium">等待对方同意</p>
                <ul className="space-y-1">
                  {friendOutgoing.map((o) => (
                    <li key={o.id} className="t2 flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2 text-[12.5px]">
                      <BadgeCheck className="t3 size-3.5" aria-hidden="true" />
                      {o.username}
                      <span className="t3 ml-auto text-[11px]">待同意</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {/* 房间邀请 */}
            <section>
              <p className="t1 mb-2 text-[13px] font-medium">房间邀请（{roomInvites.length}）</p>
              {roomInvites.length === 0 ? (
                <p className="t3 py-3 text-center text-[12.5px]">暂无待处理邀请</p>
              ) : (
                <ul className="space-y-2">
                  {roomInvites.map((inv) => (
                    <li
                      key={inv.id}
                      className="flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3"
                    >
                      <div className="avatar-orb sm" aria-hidden="true">{inv.roomName.slice(0, 1)}</div>
                      <div className="min-w-0 flex-1">
                        <p className="t1 truncate text-[13.5px] font-medium">{inv.roomName}</p>
                        <p className="t3 text-[11px]">{inv.byUsername} 邀请你加入</p>
                      </div>
                      <button
                        type="button"
                        className="btn-primary !h-8 gap-1 px-3 text-[11.5px]"
                        disabled={busyId === inv.id}
                        onClick={() => void handleInvite(inv.id, true)}
                      >
                        {busyId === inv.id ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Check className="size-3" aria-hidden="true" />
                        )}
                        同意
                      </button>
                      <button
                        type="button"
                        className="btn-ghost !h-8 px-3 text-[11.5px]"
                        disabled={busyId === inv.id}
                        onClick={() => void handleInvite(inv.id, false)}
                      >
                        <X className="size-3" aria-hidden="true" />
                        拒绝
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 星友请求 */}
            <section>
              <p className="t1 mb-2 text-[13px] font-medium">星友请求（{friendRequests.length}）</p>
              {friendRequests.length === 0 ? (
                <p className="t3 py-3 text-center text-[12.5px]">暂无待处理请求</p>
              ) : (
                <ul className="space-y-2">
                  {friendRequests.map((r) => (
                    <li
                      key={r.id}
                      className="flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3"
                    >
                      <AvatarOrb avatar={r.avatar || undefined} name={r.username} />
                      <div className="min-w-0 flex-1">
                        <p className="t1 truncate text-[13.5px] font-medium">{r.username}</p>
                        <p className="t3 text-[11px]">请求添加你为星友</p>
                      </div>
                      <button
                        type="button"
                        className="btn-primary !h-8 gap-1 px-3 text-[11.5px]"
                        disabled={busyId === r.id}
                        onClick={() => void handleFriendReq(r.id, true)}
                      >
                        {busyId === r.id ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Check className="size-3" aria-hidden="true" />
                        )}
                        同意
                      </button>
                      <button
                        type="button"
                        className="btn-ghost !h-8 px-3 text-[11.5px]"
                        disabled={busyId === r.id}
                        onClick={() => void handleFriendReq(r.id, false)}
                      >
                        <X className="size-3" aria-hidden="true" />
                        拒绝
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {/* 移除星友确认 */}
        {confirmRemove && (
          <div className="rounded-2xl border border-[color:var(--danger)]/30 bg-[color:var(--danger)]/[0.06] p-3.5">
            <p className="t1 text-[13px] font-medium">移除星友 {confirmRemove.username}？</p>
            <p className="t3 mt-1 text-[11.5px]">双方星友关系解除；对方会收到通知，可随时重新申请。</p>
            <div className="mt-2.5 flex justify-end gap-2">
              <button type="button" className="btn-ghost !h-8 px-3 text-[12px]" onClick={() => setConfirmRemove(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn-primary !h-8 px-3 text-[12px] !bg-[color:var(--danger)] hover:!bg-[color:var(--danger)]/85"
                disabled={busyId === confirmRemove.userId}
                onClick={() => void handleRemoveFriend()}
              >
                确认移除
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
