"use client"

import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Check,
  Copy,
  Hash,
  Loader2,
  LogOut,
  Megaphone,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  UserMinus,
  UserPlus,
} from "lucide-react"
import { toast } from "sonner"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { api } from "@/lib/client/api"
import { useChatStore, type ServerRoom } from "@/lib/client/store"
import { AvatarOrb } from "./MessageList"

type SimpleUser = { id: string; username: string; role: string; avatar: string }

/**
 * 房间管理面板（全员可看；管理操作仅房主）：
 * - 房间码展示与复制（全员）
 * - 修改房间名 / 发布与清除公告 / 添加与移除成员 / 解散房间（房主）
 * - 退出房间（普通成员；仅剔除房间关系，不影响任何账号）
 */
export function RoomManageDialog() {
  const open = useChatStore((s) => s.roomManageOpen)
  const setOpen = useChatStore((s) => s.setRoomManageOpen)
  const session = useChatStore((s) => s.session)
  const rooms = useChatStore((s) => s.rooms)
  const activeRoomId = useChatStore((s) => s.activeRoomId)
  const renameRoom = useChatStore((s) => s.renameRoom)
  const setRoomAnnouncement = useChatStore((s) => s.setRoomAnnouncement)
  const addRoomMembers = useChatStore((s) => s.addRoomMembers)
  const removeRoomMember = useChatStore((s) => s.removeRoomMember)
  const leaveRoom = useChatStore((s) => s.leaveRoom)
  const dissolveRoom = useChatStore((s) => s.dissolveRoom)
  const removeFriend = useChatStore((s) => s.removeFriend)

  const room: ServerRoom | null = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? null,
    [rooms, activeRoomId]
  )
  const isOwner = !!room && !!session && room.creatorId === session.id
  const isDm = room?.kind === "dm"
  const dmPeerUser = room && session ? (room.members.find((m) => m.userId !== session.id) ?? null) : null

  const [nameDraft, setNameDraft] = useState("")
  const [annDraft, setAnnDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirmDissolve, setConfirmDissolve] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState<{ userId: string; username: string } | null>(null)
  const [confirmDmRemove, setConfirmDmRemove] = useState(false)

  // 添加成员搜索（精确匹配：防抖 400ms 后调服务端等值查询）
  const [search, setSearch] = useState("")
  const [searchState, setSearchState] = useState<
    { phase: "idle" } | { phase: "typing" } | { phase: "loading" } | { phase: "done"; users: SimpleUser[] }
  >({ phase: "idle" })

  useEffect(() => {
    if (!open) {
      setSearchState({ phase: "idle" })
      return
    }
    setNameDraft(room?.name ?? "")
    setAnnDraft(room?.announcement ?? "")
    setSearch("")
    setSearchState({ phase: "idle" })
    setConfirmDissolve(false)
    setConfirmRemove(null)
    setConfirmDmRemove(false)
  }, [open, activeRoomId, room?.name, room?.announcement])

  useEffect(() => {
    const q = search.trim()
    if (!q) {
      setSearchState({ phase: "idle" })
      return
    }
    if (q.length < 3) {
      setSearchState({ phase: "typing" })
      return
    }
    setSearchState({ phase: "loading" })
    const t = setTimeout(() => {
      api<{ users: SimpleUser[] }>(`/api/users?username=${encodeURIComponent(q)}`)
        .then((r) => setSearchState({ phase: "done", users: r.users }))
        .catch(() => setSearchState({ phase: "done", users: [] }))
    }, 400)
    return () => clearTimeout(t)
  }, [search])

  const candidates = useMemo(() => {
    if (!room || searchState.phase !== "done") return []
    const memberIds = new Set(room.members.map((m) => m.userId))
    return searchState.users.filter((u) => !memberIds.has(u.id) && u.id !== session?.id)
  }, [searchState, room, session])

  function copyCode() {
    if (!room) return
    void navigator.clipboard?.writeText(room.joinCode).then(
      () => toast.success("房间码已复制"),
      () => toast.error("复制失败")
    )
  }

  async function submitRename(e: FormEvent) {
    e.preventDefault()
    if (!room) return
    const n = nameDraft.trim()
    if (!n || n === room.name) return
    setBusy(true)
    try {
      await renameRoom(room.id, n)
      toast.success("房间名已更新")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改失败")
    } finally {
      setBusy(false)
    }
  }

  async function submitAnnouncement(e: FormEvent) {
    e.preventDefault()
    if (!room) return
    setBusy(true)
    try {
      await setRoomAnnouncement(room.id, annDraft.trim() || null)
      toast.success(annDraft.trim() ? "公告已发布" : "公告已清除")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布失败")
    } finally {
      setBusy(false)
    }
  }

  async function addMember(username: string) {
    if (!room) return
    setBusy(true)
    try {
      // toast 由 store.addRoomMembers 统一给出（区分直接加入 / 已发邀请）
      await addRoomMembers(room.id, [username])
      setSearch("")
      setSearchState({ phase: "idle" })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加失败")
    } finally {
      setBusy(false)
    }
  }

  async function doRemoveMember() {
    if (!room || !confirmRemove) return
    setBusy(true)
    try {
      await removeRoomMember(room.id, confirmRemove.userId)
      toast.success(`已将 ${confirmRemove.username} 移出房间（账号不受影响）`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除失败")
    } finally {
      setBusy(false)
      setConfirmRemove(null)
    }
  }

  async function doLeave() {
    if (!room) return
    setBusy(true)
    try {
      await leaveRoom(room.id)
      toast.success("已退出房间")
      setOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "退出失败")
    } finally {
      setBusy(false)
    }
  }

  async function doDissolve() {
    if (!room) return
    setBusy(true)
    try {
      await dissolveRoom(room.id)
      toast.success("房间已解散")
      setConfirmDissolve(false)
      setOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解散失败")
    } finally {
      setBusy(false)
    }
  }

  async function doRemoveDmFriend() {
    if (!dmPeerUser) return
    setBusy(true)
    try {
      await removeFriend(dmPeerUser.userId)
      toast.success(`已移除星友 ${dmPeerUser.username}，私人对话已关闭`)
      setConfirmDmRemove(false)
      setOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除失败")
    } finally {
      setBusy(false)
    }
  }

  if (!room) return null

  /* ---- 星友私人对话：独立面板（无房间码/公告/成员管理） ---- */
  if (isDm) {
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Star className="size-4" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
              <span className="truncate">{dmPeerUser?.username ?? room.name}</span>
              <span className="role-badge">星友</span>
            </DialogTitle>
            <DialogDescription>
              与星友的一对一私人对话：消息仅以密文经中继转发，只存在你们双方的浏览器里。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <section className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3.5">
              {dmPeerUser ? (
                <>
                  <AvatarOrb avatar={dmPeerUser.avatar || undefined} name={dmPeerUser.username} />
                  <div className="min-w-0 flex-1">
                    <p className="t1 truncate text-[14px] font-semibold">{dmPeerUser.username}</p>
                    <p className="t3 text-[11.5px]">星友 · 私人对话仅你们两人可见</p>
                  </div>
                  <ShieldCheck className="t3 size-5 flex-none" aria-hidden="true" />
                </>
              ) : (
                <p className="t3 text-[12.5px]">对方信息暂不可用</p>
              )}
            </section>

            <section className="t2 space-y-2 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3.5 text-[12.5px] leading-relaxed">
              <p className="flex gap-2"><span aria-hidden="true">·</span><span>对话随星友关系存在：移除星友即关闭对话，双方列表同时移除。</span></p>
              <p className="flex gap-2"><span aria-hidden="true">·</span><span>消息支持文字 / 图片 / 文件（≤ 100MB），3 分钟内可撤回，与房间消息一致。</span></p>
              <p className="flex gap-2"><span aria-hidden="true">·</span><span>历史记录仅存本地浏览器，可用「设置 → 导出数据」备份迁移。</span></p>
            </section>

            <section className="border-t border-white/[0.07] pt-4">
              <button
                type="button"
                className="btn-ghost w-full !border-[color:var(--danger)]/30 text-[color:var(--danger)] hover:!bg-[color:var(--danger)]/10"
                disabled={busy || !dmPeerUser}
                onClick={() => setConfirmDmRemove(true)}
              >
                <UserMinus className="size-4" aria-hidden="true" />
                移除星友并关闭对话
              </button>
            </section>
          </div>

          <AlertDialog open={confirmDmRemove} onOpenChange={setConfirmDmRemove}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>移除星友 {dmPeerUser?.username ?? ""}？</AlertDialogTitle>
                <AlertDialogDescription>
                  双方星友关系解除，私人对话将同时关闭（本机对话历史一并移除）。对方会收到通知，可随时重新申请。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction
                  className={cn("!bg-[color:var(--danger)] !text-white hover:!bg-[color:var(--danger)]/85")}
                  onClick={() => void doRemoveDmFriend()}
                >
                  确认移除
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="truncate">{room.name}</span>
            <span className="role-badge">{isOwner ? "房主" : "成员"}</span>
          </DialogTitle>
          <DialogDescription>
            {isOwner
              ? "你是房主：可修改房间名、发布公告、管理成员或解散房间。"
              : "查看房间信息与成员；可随时退出房间（不影响你的账号）。"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-1">
          {/* 房间码 */}
          <section className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3.5">
            <div className="min-w-0">
              <p className="t1 text-[12.5px] font-medium">房间码</p>
              <p className="t3 text-[11px]">分享给同伴即可加入本房间</p>
            </div>
            <button type="button" className="room-code-chip !py-1.5 !text-[13px]" onClick={copyCode}>
              <Hash className="size-3.5 opacity-70" aria-hidden="true" />
              {room.joinCode}
              <Copy className="size-3.5 opacity-70" aria-hidden="true" />
            </button>
          </section>

          {/* 房间名（房主） */}
          {isOwner && (
            <section>
              <p className="t1 mb-2 text-[13px] font-medium">房间名</p>
              <form onSubmit={submitRename} className="flex gap-2">
                <input
                  className="field no-icon !h-10 flex-1"
                  value={nameDraft}
                  maxLength={40}
                  onChange={(e) => setNameDraft(e.target.value)}
                  aria-label="房间名"
                  disabled={busy}
                />
                <button
                  type="submit"
                  className="btn-primary !h-10 gap-1.5 px-4 text-[12.5px]"
                  disabled={busy || !nameDraft.trim() || nameDraft.trim() === room.name}
                >
                  {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                  保存
                </button>
              </form>
            </section>
          )}

          {/* 公告（房主编辑；全员可见当前值） */}
          <section>
            <p className="t1 mb-2 flex items-center gap-1.5 text-[13px] font-medium">
              <Megaphone className="size-3.5" aria-hidden="true" />
              房间公告
            </p>
            {isOwner ? (
              <form onSubmit={submitAnnouncement} className="space-y-2">
                <textarea
                  className="field no-icon cosmic-scroll min-h-[64px] resize-none !py-2.5"
                  placeholder="发布一条全体成员可见的公告（最长 500 字，留空清除）"
                  value={annDraft}
                  maxLength={500}
                  onChange={(e) => setAnnDraft(e.target.value)}
                  aria-label="房间公告"
                  disabled={busy}
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="btn-primary !h-9 px-4 text-[12.5px]"
                    disabled={busy || annDraft.trim() === (room.announcement ?? "")}
                  >
                    {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {annDraft.trim() ? "发布公告" : "清除公告"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-3.5">
                {room.announcement ? (
                  <>
                    <p className="t1 whitespace-pre-wrap text-[13px] leading-relaxed">
                      {room.announcement}
                    </p>
                    {room.announcementBy && (
                      <p className="t3 mt-2 text-[11px]">由 {room.announcementBy} 发布</p>
                    )}
                  </>
                ) : (
                  <p className="t3 text-[12.5px]">暂无公告</p>
                )}
              </div>
            )}
          </section>

          {/* 成员管理 */}
          <section>
            <p className="t1 mb-2 text-[13px] font-medium">
              成员（{room.members.length}）
              {isOwner && <span className="t3 ml-2 text-[11px]">移出仅剔除房间关系，不会删除账号</span>}
            </p>

            {isOwner && (
              <div className="mb-2.5">
                <div className="relative">
                  <Search
                    className="t3 pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    className="field !h-10"
                    placeholder="输入完整用户名精确查找（不支持模糊）…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="搜索用户（需完整用户名）"
                    disabled={busy}
                    maxLength={24}
                  />
                </div>
                {search.trim() &&
                  (searchState.phase === "typing" ? (
                    <p className="t3 py-3 text-center text-[12px]">继续输入…（用户名至少 3 位）</p>
                  ) : searchState.phase === "loading" ? (
                    <div className="flex flex-wrap justify-center gap-2 py-3" aria-busy="true" role="status">
                      <span className="sr-only">正在搜索用户</span>
                      <span className="sk-shimmer h-9 w-32 rounded-full" aria-hidden="true" />
                    </div>
                  ) : candidates.length === 0 ? (
                    <p className="t3 py-3 text-center text-[12px]">
                      没有可添加的匹配用户（需输入完整用户名）
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {candidates.map((u) => (
                        <button
                          type="button"
                          key={u.id}
                          className="member-chip"
                          disabled={busy}
                          onClick={() => void addMember(u.username)}
                        >
                          <AvatarOrb avatar={u.avatar || undefined} name={u.username} className="avatar-orb sm" />
                          <UserPlus className="size-3.5" aria-hidden="true" />
                          {u.username}
                        </button>
                      ))}
                    </div>
                  ))}
              </div>
            )}

            <ul className="cosmic-scroll max-h-48 space-y-1 overflow-y-auto pr-1">
              {room.members.map((m) => {
                const isSelf = m.userId === session?.id
                const isRoomOwner = m.userId === room.creatorId
                return (
                  <li
                    key={m.userId}
                    className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-white/[0.04]"
                  >
                    <AvatarOrb avatar={m.avatar || undefined} name={m.username} />
                    <div className="min-w-0 flex-1">
                      <p className="t1 truncate text-[13.5px] font-medium">{m.username}</p>
                      <p className="t3 text-[11px]">
                        {isSelf ? "你" : isRoomOwner ? "房主" : "成员"}
                      </p>
                    </div>
                    {isOwner && !isSelf && !isRoomOwner && (
                      <button
                        type="button"
                        className="icon-btn !size-8 hover:!text-[color:var(--danger)]"
                        aria-label={`移出 ${m.username}`}
                        disabled={busy}
                        onClick={() => setConfirmRemove({ userId: m.userId, username: m.username })}
                      >
                        <UserMinus className="size-4" aria-hidden="true" />
                      </button>
                    )}
                    {isRoomOwner && !isSelf && <Check className="t3 size-3.5" aria-hidden="true" />}
                  </li>
                )
              })}
            </ul>
          </section>

          {/* 危险区 */}
          <section className="space-y-2 border-t border-white/[0.07] pt-4">
            {!isOwner && (
              <button
                type="button"
                className="btn-ghost w-full !border-white/10"
                disabled={busy}
                onClick={() => void doLeave()}
              >
                <LogOut className="size-4" aria-hidden="true" />
                退出房间
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                className="btn-ghost w-full !border-[color:var(--danger)]/30 text-[color:var(--danger)] hover:!bg-[color:var(--danger)]/10"
                disabled={busy}
                onClick={() => setConfirmDissolve(true)}
              >
                <Trash2 className="size-4" aria-hidden="true" />
                解散房间
              </button>
            )}
          </section>
        </div>

        {/* 移出成员确认 */}
        <AlertDialog open={!!confirmRemove} onOpenChange={(v) => !v && setConfirmRemove(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>移出成员 {confirmRemove?.username}？</AlertDialogTitle>
              <AlertDialogDescription>
                仅将其移出本房间（剔除房间成员关系），其账号与在其他房间的数据不受任何影响。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction onClick={() => void doRemoveMember()}>确认移出</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* 解散确认 */}
        <AlertDialog open={confirmDissolve} onOpenChange={setConfirmDissolve}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>解散房间「{room.name}」？</AlertDialogTitle>
              <AlertDialogDescription>
                解散后所有成员的房间列表将移除该房间；各成员浏览器内已同步的本地消息仍在各自设备上，
                服务器不保存任何消息。此操作不可撤销。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                className={cn(
                  "!bg-[color:var(--danger)] !text-white hover:!bg-[color:var(--danger)]/85"
                )}
                onClick={() => void doDissolve()}
              >
                确认解散
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
