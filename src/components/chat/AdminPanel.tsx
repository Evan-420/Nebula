"use client"

import { useCallback, useEffect, useState, type FormEvent } from "react"
import { Copy, KeyRound, Loader2, Plus, ShieldCheck, Ticket, Trash2 } from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api } from "@/lib/client/api"
import { useChatStore } from "@/lib/client/store"

type AdminUser = {
  id: string
  username: string
  role: string
  disabled: boolean
  createdAt: string
}

type RegCodeRow = {
  id: string
  hint: string
  maxUses: number
  uses: number
  remaining: number
  expiresAt: string | null
  expired: boolean
  revoked: boolean
  createdAt: string
}

type GeneratedCode = { code: string; maxUses: number; expiresAt: string | null; hint: string }

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/

// 生成易抄写的临时密码（去除易混淆字符）
function genPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  const arr = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(arr, (n) => chars[n % chars.length]).join("")
}

export function AdminPanel() {
  const open = useChatStore((s) => s.adminOpen)
  const setOpen = useChatStore((s) => s.setAdminOpen)
  const session = useChatStore((s) => s.session)

  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<{ username: string; password: string } | null>(null)

  // —— 注册码管理（ADMIN_TOKEN 专用通道，与登录态无关；令牌只存组件内存） ——
  const [adminToken, setAdminToken] = useState("")
  const [regCodes, setRegCodes] = useState<RegCodeRow[] | null>(null)
  const [regBusy, setRegBusy] = useState(false)
  const [genCount, setGenCount] = useState(1)
  const [genMaxUses, setGenMaxUses] = useState(1)
  const [genExpiryHours, setGenExpiryHours] = useState(48)
  const [genHint, setGenHint] = useState("")
  const [generated, setGenerated] = useState<GeneratedCode[] | null>(null)

  const refresh = useCallback(async () => {
    try {
      const r = await api<{ users: AdminUser[] }>("/api/admin/users")
      setUsers(r.users)
    } catch {
      setUsers([])
    }
  }, [])

  useEffect(() => {
    if (open) {
      setCreated(null)
      void refresh()
      // 令牌变更/弹窗重开时重置注册码区
      setRegCodes(null)
      setGenerated(null)
    }
  }, [open, refresh])

  async function callCodesApi<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(path, {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken.trim()}`,
        ...(init?.headers as Record<string, string> | undefined),
      },
    })
    const body = (await res.json().catch(() => null)) as { error?: string } & T | null
    if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `请求失败（${res.status}）`)
    return body as T
  }

  function loadRegCodes() {
    if (!adminToken.trim() || regBusy) return
    setRegBusy(true)
    callCodesApi<{ codes: RegCodeRow[] }>("/api/admin/registration-codes")
      .then((r) => setRegCodes(r.codes))
      .catch((err) => {
        setRegCodes([])
        toast.error(err instanceof Error ? err.message : "加载失败（检查 ADMIN_TOKEN）")
      })
      .finally(() => setRegBusy(false))
  }

  function generateRegCodes(e: FormEvent) {
    e.preventDefault()
    if (!adminToken.trim() || regBusy) return
    setRegBusy(true)
    setGenerated(null)
    callCodesApi<{ codes: GeneratedCode[] }>("/api/admin/registration-codes", {
      method: "POST",
      body: JSON.stringify({
        count: genCount,
        maxUses: genMaxUses,
        expiresInHours: genExpiryHours > 0 ? genExpiryHours : null,
        hint: genHint.trim(),
      }),
    })
      .then((r) => {
        setGenerated(r.codes)
        toast.success(`已生成 ${r.codes.length} 个注册码（明文仅本次展示）`)
        loadRegCodes()
      })
      .catch((err) => toast.error(err instanceof Error ? err.message : "生成失败"))
      .finally(() => setRegBusy(false))
  }

  function revokeRegCode(id: string) {
    if (regBusy) return
    setRegBusy(true)
    callCodesApi("/api/admin/registration-codes?id=" + encodeURIComponent(id), { method: "DELETE" })
      .then(() => {
        toast.success("已吊销")
        loadRegCodes()
      })
      .catch((err) => toast.error(err instanceof Error ? err.message : "吊销失败"))
      .finally(() => setRegBusy(false))
  }

  function copyText(text: string, label: string) {
    void navigator.clipboard?.writeText(text).then(
      () => toast.success(`${label}已复制`),
      () => toast.error("复制失败")
    )
  }

  async function createUser(e: FormEvent) {
    e.preventDefault()
    const name = username.trim()
    if (!USERNAME_RE.test(name)) {
      toast.error("用户名需为 3-24 位字母、数字、下划线或短横线")
      return
    }
    if (password.length < 8) {
      toast.error("临时密码至少 8 位")
      return
    }
    setBusy(true)
    try {
      await api("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ username: name, password }),
      })
      setCreated({ username: name, password })
      setUsername("")
      setPassword("")
      toast.success(`用户 ${name} 已创建`)
      await refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败")
    } finally {
      setBusy(false)
    }
  }

  async function toggleDisabled(u: AdminUser) {
    try {
      await api(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ disabled: !u.disabled }),
      })
      toast.success(u.disabled ? `已启用 ${u.username}` : `已禁用 ${u.username}`)
      await refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck
              className="size-[18px]"
              style={{ color: "var(--accent-cyan)" }}
              aria-hidden="true"
            />
            用户管理
          </DialogTitle>
          <DialogDescription>
            仅管理员可见；角色校验同时在服务端 API 层强制执行（不依赖界面隐藏）。
          </DialogDescription>
        </DialogHeader>

        {/* 创建用户 */}
        <form onSubmit={createUser} className="glass space-y-3 p-4">
          <p className="t2 text-[12.5px] font-medium">创建用户（密码哈希后写入数据库，明文不留存）</p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              className="field no-icon !h-11 flex-1"
              placeholder="用户名"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              aria-label="新用户名"
              maxLength={24}
            />
            <div className="relative flex-1">
              <KeyRound
                className="t3 pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                className="field !h-11"
                placeholder="临时密码（≥8 位）"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-label="临时密码"
                maxLength={72}
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-ghost !h-9 !text-[12.5px]"
              onClick={() => setPassword(genPassword())}
            >
              生成密码
            </button>
            <button
              type="submit"
              className="btn-primary !h-9 flex-1 !text-[13px] sm:ml-auto sm:flex-none"
              disabled={busy}
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="size-4" aria-hidden="true" />
              )}
              创建
            </button>
          </div>
          {created && (
            <div
              className="flex items-center gap-2 rounded-xl border px-3 py-2.5"
              style={{ borderColor: "rgba(126,184,218,0.35)", background: "rgba(126,184,218,0.08)" }}
            >
              <div className="min-w-0 flex-1 text-[13px]">
                <span className="t2">已创建 </span>
                <span className="font-semibold" style={{ color: "var(--accent-cyan)" }}>
                  {created.username}
                </span>
                <span className="t2"> / 临时密码 </span>
                <code className="t1">{created.password}</code>
              </div>
              <button
                type="button"
                className="icon-btn !size-8"
                aria-label="复制凭据"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(`${created.username} / ${created.password}`)
                    .then(() => toast.success("已复制到剪贴板"))
                    .catch(() => toast.error("复制失败"))
                }}
              >
                <Copy className="size-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </form>

        {/* 注册码管理（ADMIN_TOKEN 专用 Bearer 通道；本面板登录态不可替代令牌） */}
        <form onSubmit={generateRegCodes} className="glass space-y-3 p-4">
          <p className="t2 flex items-center gap-1.5 text-[12.5px] font-medium">
            <Ticket className="size-4" aria-hidden="true" />
            注册码（仅存哈希 · 明文只显示一次）
          </p>
          <input
            className="field no-icon !h-10 font-mono !text-[12px]"
            type="password"
            placeholder="粘贴 ADMIN_TOKEN（服务端 config/环境变量中配置）"
            value={adminToken}
            onChange={(e) => {
              setAdminToken(e.target.value)
              setRegCodes(null)
              setGenerated(null)
            }}
            aria-label="ADMIN_TOKEN"
            autoComplete="off"
          />
          <div className="grid grid-cols-3 gap-2">
            <label className="t3 flex flex-col gap-1 text-[11px]">
              数量
              <input
                className="field no-icon !h-9"
                type="number"
                min={1}
                max={20}
                value={genCount}
                onChange={(e) => setGenCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                disabled={!adminToken.trim() || regBusy}
                aria-label="生成数量"
              />
            </label>
            <label className="t3 flex flex-col gap-1 text-[11px]">
              每码可用人数
              <input
                className="field no-icon !h-9"
                type="number"
                min={1}
                max={500}
                value={genMaxUses}
                onChange={(e) => setGenMaxUses(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
                disabled={!adminToken.trim() || regBusy}
                aria-label="每码可用人数"
              />
            </label>
            <label className="t3 flex flex-col gap-1 text-[11px]">
              有效期（小时，0 永久）
              <input
                className="field no-icon !h-9"
                type="number"
                min={0}
                max={87600}
                value={genExpiryHours}
                onChange={(e) => setGenExpiryHours(Math.max(0, Number(e.target.value) || 0))}
                disabled={!adminToken.trim() || regBusy}
                aria-label="有效期小时数"
              />
            </label>
          </div>
          <input
            className="field no-icon !h-9"
            placeholder="提示语（选填，注册页输入该码时展示，≤80 字）"
            value={genHint}
            maxLength={80}
            onChange={(e) => setGenHint(e.target.value)}
            disabled={!adminToken.trim() || regBusy}
            aria-label="注册码提示语"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-ghost !h-9 !text-[12.5px]"
              disabled={!adminToken.trim() || regBusy}
              onClick={loadRegCodes}
            >
              {regBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              查看已有
            </button>
            <button
              type="submit"
              className="btn-primary !h-9 flex-1 gap-1.5 !text-[12.5px]"
              disabled={!adminToken.trim() || regBusy}
            >
              {regBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Plus className="size-3.5" aria-hidden="true" />}
              生成注册码
            </button>
          </div>

          {generated && (
            <div className="space-y-1.5 rounded-xl border px-3 py-2.5" style={{ borderColor: "rgba(126,184,218,0.35)", background: "rgba(126,184,218,0.08)" }}>
              <p className="t3 text-[11px]">明文仅本次展示，请立即分发保存：</p>
              {generated.map((g) => (
                <div key={g.code} className="flex items-center gap-2">
                  <code className="t1 min-w-0 flex-1 truncate font-mono text-[12.5px]">{g.code}</code>
                  <span className="t3 flex-none text-[11px]">
                    {g.maxUses} 人{g.expiresAt ? ` · ${new Date(g.expiresAt).toLocaleString("zh-CN")} 过期` : " · 永久"}
                  </span>
                  <button
                    type="button"
                    className="icon-btn !size-7 flex-none"
                    aria-label={`复制 ${g.code}`}
                    onClick={() => copyText(g.code, "注册码")}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {regCodes !== null && (
            <div className="cosmic-scroll max-h-40 space-y-1 overflow-y-auto pr-1">
              {regCodes.length === 0 ? (
                <p className="t3 py-2 text-center text-[12px]">暂无注册码</p>
              ) : (
                regCodes.map((c) => (
                  <div key={c.id} className="t2 flex items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[12px]">
                    <div className="min-w-0 flex-1">
                      <p className="t1 truncate text-[12px]">
                        {c.hint ? `「${c.hint}」` : "（无提示语）"}
                      </p>
                      <p className="t3 text-[10.5px]">
                        剩余 {c.remaining}/{c.maxUses}
                        {c.expiresAt ? ` · ${c.expired ? "已过期" : new Date(c.expiresAt).toLocaleString("zh-CN") + " 过期"}` : " · 永久"}
                      </p>
                    </div>
                    {c.revoked ? (
                      <span className="flex-none text-[11px]" style={{ color: "var(--danger)" }}>已吊销</span>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn !size-7 flex-none hover:!text-[color:var(--danger)]"
                        aria-label="吊销此注册码"
                        disabled={regBusy}
                        onClick={() => revokeRegCode(c.id)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </form>

        {/* 用户列表 */}
        <div className="cosmic-scroll max-h-64 overflow-y-auto pr-1">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="t3 text-[11px] uppercase tracking-wider">
                <th className="px-2 py-2 font-medium">用户名</th>
                <th className="px-2 py-2 font-medium">角色</th>
                <th className="px-2 py-2 font-medium">状态</th>
                <th className="px-2 py-2 font-medium">创建</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {users === null ? (
                /* 加载骨架：与表格行同构的微光占位 */
                <>
                  {[0, 1, 2, 3].map((i) => (
                    <tr key={`sk-${i}`} className="border-t border-white/[0.06]" aria-hidden="true">
                      <td className="px-2 py-3">
                        <div className="sk-shimmer h-3.5 w-24 rounded-full" />
                      </td>
                      <td className="px-2 py-3">
                        <div className="sk-shimmer h-3.5 w-10 rounded-full" />
                      </td>
                      <td className="px-2 py-3">
                        <div className="sk-shimmer h-3.5 w-12 rounded-full" />
                      </td>
                      <td className="px-2 py-3">
                        <div className="sk-shimmer h-3.5 w-16 rounded-full" />
                      </td>
                      <td className="px-2 py-3" />
                    </tr>
                  ))}
                  <tr className="sr-only">
                    <td colSpan={5}>正在加载用户列表</td>
                  </tr>
                </>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="border-t border-white/[0.06]">
                    <td className="t1 px-2 py-2.5 font-medium">{u.username}</td>
                    <td className="px-2 py-2.5">
                      {u.role === "admin" ? (
                        <span className="role-badge">admin</span>
                      ) : (
                        <span className="t2">user</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5">
                      {u.disabled ? (
                        <span style={{ color: "var(--danger)" }}>已禁用</span>
                      ) : (
                        <span style={{ color: "#7fd8a8" }}>正常</span>
                      )}
                    </td>
                    <td className="t2 px-2 py-2.5">
                      {new Date(u.createdAt).toLocaleDateString("zh-CN")}
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      {session && u.id === session.id ? (
                        <span className="t3 text-[11px]">当前账户</span>
                      ) : (
                        <button
                          className="btn-ghost !h-8 !px-3 !text-[12px]"
                          onClick={() => void toggleDisabled(u)}
                        >
                          {u.disabled ? "启用" : "禁用"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  )
}
