"use client"

import { useEffect, useState, type FormEvent } from "react"
import { Check, Copy, Hash, Loader2, Search, UserPlus } from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { api } from "@/lib/client/api"
import { useChatStore, type ServerRoom } from "@/lib/client/store"
import { AvatarOrb } from "./MessageList"

type SimpleUser = { id: string; username: string; role: string; avatar: string }

/** 精确搜索状态机：输入中（防抖等待）/ 查询中 / 已出结果 */
type SearchState =
  | { phase: "idle" }
  | { phase: "typing" }
  | { phase: "loading" }
  | { phase: "done"; users: SimpleUser[] }

export function CreateRoomDialog() {
  const open = useChatStore((s) => s.createRoomOpen)
  const setOpen = useChatStore((s) => s.setCreateRoomOpen)
  const tab = useChatStore((s) => s.createRoomTab)
  const setTab = useChatStore((s) => s.setCreateRoomTab)
  const session = useChatStore((s) => s.session)
  const createRoom = useChatStore((s) => s.createRoom)
  const joinRoomByCode = useChatStore((s) => s.joinRoomByCode)

  const [name, setName] = useState("")
  const [search, setSearch] = useState("")
  const [searchState, setSearchState] = useState<SearchState>({ phase: "idle" })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  // 创建成功后展示房间码（房主可分享给他人加入）
  const [created, setCreated] = useState<ServerRoom | null>(null)

  const [code, setCode] = useState("")
  const [joining, setJoining] = useState(false)

  useEffect(() => {
    if (!open) return
    setName("")
    setSearch("")
    setSelected(new Set())
    setCreated(null)
    setCode("")
    setSearchState({ phase: "idle" })
  }, [open, session])

  // 精确搜索（防抖 400ms）：服务端只接受完整用户名等值匹配，
  // 输入部分字符不会得到任何结果 —— 防用户名枚举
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
        .then((r) => setSearchState({ phase: "done", users: r.users.filter((u) => u.id !== session?.id) }))
        .catch(() => setSearchState({ phase: "done", users: [] }))
    }, 400)
    return () => clearTimeout(t)
  }, [search, session])

  function toggle(username: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(username)) next.delete(username)
      else next.add(username)
      return next
    })
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const n = name.trim()
    if (!n) {
      toast.error("请填写房间名")
      return
    }
    setCreating(true)
    try {
      const { room, invited } = await createRoom(n, [...selected])
      setCreated(room)
      toast.success(
        invited > 0
          ? `房间「${n}」已创建，已向 ${invited} 位用户发送邀请（对方同意后入房）`
          : `房间「${n}」已创建`
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败")
    } finally {
      setCreating(false)
    }
  }

  async function onJoin(e: FormEvent) {
    e.preventDefault()
    const c = code.trim()
    if (!c) {
      toast.error("请输入房间码")
      return
    }
    setJoining(true)
    try {
      const room = await joinRoomByCode(c)
      toast.success(`已加入房间「${room.name}」`)
      setOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加入失败")
    } finally {
      setJoining(false)
    }
  }

  function copyCode(c: string) {
    void navigator.clipboard?.writeText(c).then(
      () => toast.success("房间码已复制"),
      () => toast.error("复制失败")
    )
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建 / 加入房间</DialogTitle>
          <DialogDescription>
            创建时搜索用户名邀请成员；或用系统生成的房间码加入已有房间。
          </DialogDescription>
        </DialogHeader>

        {/* 页签切换 */}
        <div className="flex gap-1 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "create"}
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition",
              tab === "create"
                ? "bg-white/10 text-[color:var(--text-1)]"
                : "t2 hover:bg-white/5"
            )}
            onClick={() => setTab("create")}
          >
            <UserPlus className="size-4" aria-hidden="true" />
            创建房间
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "join"}
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition",
              tab === "join" ? "bg-white/10 text-[color:var(--text-1)]" : "t2 hover:bg-white/5"
            )}
            onClick={() => setTab("join")}
          >
            <Hash className="size-4" aria-hidden="true" />
            加入房间
          </button>
        </div>

        {tab === "create" ? (
          created ? (
            /* 创建成功：展示房间码供分享 */
            <div className="space-y-4 py-2 text-center">
              <p className="t1 text-[14px] font-medium">房间「{created.name}」已就绪</p>
              <p className="t2 text-[12.5px]">
                把房间码分享给同伴，他们在「加入房间」页签输入即可加入（无需你逐个邀请）。
              </p>
              <div className="flex items-center justify-center">
                <button
                  type="button"
                  className="room-code-chip"
                  onClick={() => copyCode(created.joinCode)}
                  aria-label={`复制房间码 ${created.joinCode}`}
                >
                  {created.joinCode}
                  <Copy className="size-4 opacity-70" aria-hidden="true" />
                </button>
              </div>
              <div className="flex justify-center gap-2 pt-1">
                <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
                  稍后再说
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setCreated(null)
                    setName("")
                    setSearch("")
                    setSelected(new Set())
                  }}
                >
                  再建一个
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={onSubmit} className="space-y-4">
              <input
                className="field no-icon"
                placeholder="房间名（1-40 字）"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                aria-label="房间名"
              />
              <div className="relative">
                <Search
                  className="t3 pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  className="field !h-11"
                  placeholder="输入完整用户名精确查找（不支持模糊搜索）…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="搜索用户（需完整用户名）"
                  maxLength={24}
                />
              </div>
              <div className="cosmic-scroll max-h-44 overflow-y-auto">
                {searchState.phase === "idle" ? (
                  <p className="t3 py-6 text-center text-[13px]">
                    输入完整用户名查找并勾选要邀请的成员（对方同意后入房）
                  </p>
                ) : searchState.phase === "typing" ? (
                  <p className="t3 py-6 text-center text-[13px]">继续输入…（用户名至少 3 位）</p>
                ) : searchState.phase === "loading" ? (
                  /* 查询中：member-chip 同构微光占位 */
                  <div className="flex flex-wrap justify-center gap-2" aria-busy="true" role="status">
                    <span className="sr-only">正在搜索用户</span>
                    <span className="sk-shimmer h-9 w-32 rounded-full" aria-hidden="true" />
                  </div>
                ) : searchState.users.length === 0 ? (
                  <p className="t3 py-6 text-center text-[13px]">
                    没有匹配「{search.trim()}」的用户（需输入完整用户名）
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {searchState.users.map((u) => (
                      <button
                        type="button"
                        key={u.id}
                        className={cn("member-chip", selected.has(u.username) && "selected")}
                        onClick={() => toggle(u.username)}
                        aria-pressed={selected.has(u.username)}
                      >
                        <AvatarOrb avatar={u.avatar || undefined} name={u.username} className="avatar-orb sm" />
                        {selected.has(u.username) && <Check className="size-3.5" aria-hidden="true" />}
                        {u.username}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <DialogFooter>
                <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
                  取消
                </button>
                <button type="submit" className="btn-primary !h-11" disabled={creating || !name.trim()}>
                  {creating && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  {creating ? "创建中…" : "创建"}
                </button>
              </DialogFooter>
            </form>
          )
        ) : (
          <form onSubmit={onJoin} className="space-y-4">
            <div className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
              <p className="t2 text-[12.5px] leading-relaxed">
                房间码由系统在创建房间时随机生成（形如 <span className="font-mono">NB-XXXXXX</span>），
                向房主索取后在此输入即可加入。
              </p>
            </div>
            <input
              className="field no-icon text-center font-mono text-[16px] tracking-[0.18em] uppercase"
              placeholder="NB-XXXXXX"
              value={code}
              maxLength={12}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              aria-label="房间码"
              autoComplete="off"
            />
            <DialogFooter>
              <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
                取消
              </button>
              <button type="submit" className="btn-primary !h-11" disabled={joining || !code.trim()}>
                {joining && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                {joining ? "加入中…" : "加入房间"}
              </button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
