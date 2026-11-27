"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { KeyRound, Loader2, Lock, LogIn, ShieldCheck, User, UserPlus } from "lucide-react"
import { useChatStore } from "@/lib/client/store"
import { OrbitMark } from "./OrbitMark"

/**
 * 登录 / 解锁 / 注册三态：
 * - 登录/解锁：原有流程（服务端验证 + 本地 PBKDF2 派生）；
 * - 注册：用户名 + 密码 + 注册码 + Cloudflare Turnstile（站点密钥由
 *   /api/auth/register/config 下发；配置后强制渲染，服务端 siteverify 校验，
 *   前端 widget 只是门槛，绝不作为唯一校验）。
 */

interface TurnstileCfg {
  turnstileSiteKey: string | null
}

/** 动态加载 Turnstile 脚本（仅配置了站点密钥时） */
function loadTurnstile(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve()
  const w = window as typeof window & { turnstile?: unknown; __tsLoading?: Promise<void> }
  if (w.turnstile) return Promise.resolve()
  if (w.__tsLoading) return w.__tsLoading
  w.__tsLoading = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script")
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error("turnstile script failed"))
    document.head.appendChild(s)
  })
  return w.__tsLoading
}

export function LoginScreen({ mode }: { mode: "login" | "unlock" }) {
  const session = useChatStore((s) => s.session)
  const login = useChatStore((s) => s.login)
  const [username, setUsername] = useState(session?.username ?? "")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  const isUnlock = mode === "unlock"

  // —— 注册态 ——
  const [tab, setTab] = useState<"login" | "register">("login")
  const [regUsername, setRegUsername] = useState("")
  const [regPassword, setRegPassword] = useState("")
  const [regCode, setRegCode] = useState("")
  const [regBusy, setRegBusy] = useState(false)
  const [regOk, setRegOk] = useState(false)
  const [regError, setRegError] = useState("")
  const [codeHint, setCodeHint] = useState("")
  const [tsCfg, setTsCfg] = useState<TurnstileCfg>({ turnstileSiteKey: null })
  const [tsToken, setTsToken] = useState("")
  const [tsReady, setTsReady] = useState(false)
  const tsBoxRef = useRef<HTMLDivElement>(null)
  const tsWidgetId = useRef<string | null>(null)

  // 拉取注册配置（Turnstile 站点密钥）
  useEffect(() => {
    if (tab !== "register") return
    fetch("/api/auth/register/config")
      .then((r) => r.json() as Promise<TurnstileCfg>)
      .then((cfg) => setTsCfg(cfg))
      .catch(() => setTsCfg({ turnstileSiteKey: null }))
  }, [tab])

  // 渲染 / 重置 Turnstile 组件
  useEffect(() => {
    const siteKey = tsCfg.turnstileSiteKey
    if (tab !== "register" || !siteKey) {
      setTsReady(false)
      return
    }
    let cancelled = false
    void loadTurnstile()
      .then(() => {
        const w = window as typeof window & {
          turnstile?: {
            render: (el: HTMLElement, opts: Record<string, unknown>) => string
            reset: (id?: string) => void
          }
        }
        if (cancelled || !w.turnstile || !tsBoxRef.current || tsWidgetId.current !== null) return
        tsWidgetId.current = w.turnstile.render(tsBoxRef.current, {
          sitekey: siteKey,
          theme: "dark",
          callback: (t: string) => setTsToken(t),
          "expired-callback": () => setTsToken(""),
          "error-callback": () => setTsToken(""),
        })
        setTsReady(true)
      })
      .catch(() => setTsReady(false))
    return () => {
      cancelled = true
    }
  }, [tab, tsCfg.turnstileSiteKey])

  // 注册码预检（输入停止 600ms 后展示提示语）
  useEffect(() => {
    setCodeHint("")
    const code = regCode.trim()
    if (code.length < 6) return
    const t = setTimeout(() => {
      fetch(`/api/auth/register/code-info?code=${encodeURIComponent(code)}`)
        .then((r) => r.json() as Promise<{ valid: boolean; hint?: string }>)
        .then((info) => {
          if (info.valid && info.hint) setCodeHint(info.hint)
        })
        .catch(() => {})
    }, 600)
    return () => clearTimeout(t)
  }, [regCode])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (loading) return
    const name = isUnlock ? (session?.username ?? "") : username.trim()
    if (!name || !password) {
      setError("请输入用户名和密码")
      return
    }
    setError("")
    setLoading(true)
    try {
      // 服务端验证 + 客户端 PBKDF2 密钥派生（约数百毫秒）
      await login(name, password)
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请稍后再试")
    } finally {
      setLoading(false)
    }
  }

  const resetTurnstile = useCallback(() => {
    setTsToken("")
    const w = window as typeof window & { turnstile?: { reset: (id?: string) => void } }
    if (w.turnstile && tsWidgetId.current) w.turnstile.reset(tsWidgetId.current)
  }, [])

  async function onRegister(e: FormEvent) {
    e.preventDefault()
    if (regBusy) return
    const name = regUsername.trim()
    if (!name || !regPassword || !regCode.trim()) {
      setRegError("请完整填写用户名、密码与注册码")
      return
    }
    if (tsCfg.turnstileSiteKey && !tsToken) {
      setRegError("请完成人机验证")
      return
    }
    setRegError("")
    setRegBusy(true)
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: name,
          password: regPassword,
          code: regCode.trim(),
          turnstileToken: tsToken || undefined,
        }),
      })
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setRegError(body?.error ?? "注册失败，请稍后再试")
        resetTurnstile()
        return
      }
      setRegOk(true)
    } catch {
      setRegError("网络异常，请稍后再试")
      resetTurnstile()
    } finally {
      setRegBusy(false)
    }
  }

  return (
    <div className="relative flex min-h-dvh flex-col">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="view-in w-full max-w-sm">
          <div className="glass p-8 sm:p-9">
            <div className="mb-7 flex flex-col items-center gap-4 text-center">
              <OrbitMark size={52} />
              <div>
                <h1 className="brand-title">NEBULA</h1>
                <p className="t2 mt-1.5 text-[13px]">
                  {tab === "register"
                    ? "凭注册码入驻 · 端侧加密从第一条消息开始"
                    : isUnlock
                      ? "会话保持中 · 输入密码解锁本地消息库"
                      : "本地优先 · 端侧加密 · 宇宙通讯"}
                </p>
              </div>
            </div>

            {isUnlock || tab === "login" ? (
              <>
                {!isUnlock && (
                  <div className="mb-4 flex gap-1 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-1" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected="true"
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-[13px] font-medium"
                    >
                      <LogIn className="size-4" aria-hidden="true" />
                      登录
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="false"
                      className="t2 flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition hover:bg-white/5"
                      onClick={() => {
                        setTab("register")
                        setError("")
                      }}
                    >
                      <UserPlus className="size-4" aria-hidden="true" />
                      注册
                    </button>
                  </div>
                )}

                <form onSubmit={onSubmit} className="space-y-3.5" noValidate>
                  <div className="relative">
                    <User
                      className="t3 pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      className="field"
                      type="text"
                      autoComplete="username"
                      placeholder="用户名"
                      value={isUnlock ? (session?.username ?? "") : username}
                      onChange={(e) => setUsername(e.target.value)}
                      disabled={isUnlock || loading}
                      aria-label="用户名"
                      required
                    />
                  </div>
                  <div className="relative">
                    <Lock
                      className="t3 pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      className="field"
                      type="password"
                      autoComplete="current-password"
                      placeholder="密码"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={loading}
                      aria-label="密码"
                      required
                    />
                  </div>

                  {error && (
                    <p role="alert" className="px-1 text-[13px]" style={{ color: "var(--danger)" }}>
                      {error}
                    </p>
                  )}

                  <button type="submit" className="btn-primary w-full" disabled={loading}>
                    {loading ? <Loader2 className="size-[18px] animate-spin" aria-hidden="true" /> : null}
                    {loading
                      ? isUnlock
                        ? "正在派生本地密钥…"
                        : "正在验证…"
                      : isUnlock
                        ? "解锁本地数据"
                        : "进入星域"}
                  </button>
                </form>
              </>
            ) : regOk ? (
              <div className="space-y-4 py-4 text-center">
                <ShieldCheck className="mx-auto size-10" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
                <p className="t1 text-[15px] font-semibold">注册成功</p>
                <p className="t2 text-[12.5px] leading-relaxed">
                  账号 <b className="t1">{regUsername.trim()}</b> 已创建。
                  <br />
                  切换到登录页签，用刚设置的密码进入星域。
                </p>
                <button
                  type="button"
                  className="btn-primary w-full"
                  onClick={() => {
                    setTab("login")
                    setUsername(regUsername.trim())
                    setPassword("")
                  }}
                >
                  <LogIn className="size-4" aria-hidden="true" />
                  去登录
                </button>
              </div>
            ) : (
              <>
                <div className="mb-4 flex gap-1 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-1" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected="false"
                    className="t2 flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium transition hover:bg-white/5"
                    onClick={() => {
                      setTab("login")
                      setRegError("")
                    }}
                  >
                    <LogIn className="size-4" aria-hidden="true" />
                    登录
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected="true"
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-[13px] font-medium"
                  >
                    <UserPlus className="size-4" aria-hidden="true" />
                    注册
                  </button>
                </div>

                <form onSubmit={onRegister} className="space-y-3.5" noValidate>
                  <div className="relative">
                    <User
                      className="t3 pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      className="field"
                      type="text"
                      autoComplete="username"
                      placeholder="用户名（3-24 位字母 / 数字 / _ -）"
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value)}
                      disabled={regBusy}
                      aria-label="注册用户名"
                      maxLength={24}
                      required
                    />
                  </div>
                  <div className="relative">
                    <Lock
                      className="t3 pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      className="field"
                      type="password"
                      autoComplete="new-password"
                      placeholder="密码（至少 8 位）"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      disabled={regBusy}
                      aria-label="注册密码"
                      maxLength={128}
                      required
                    />
                  </div>
                  <div className="relative">
                    <KeyRound
                      className="t3 pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      className="field font-mono tracking-wide"
                      type="text"
                      placeholder="注册码 NB-XXXXX-XXXXX"
                      value={regCode}
                      onChange={(e) => setRegCode(e.target.value.toUpperCase())}
                      disabled={regBusy}
                      aria-label="注册码"
                      autoComplete="off"
                      maxLength={20}
                      required
                    />
                  </div>

                  {codeHint && (
                    <p className="t3 px-1 text-[11.5px] leading-relaxed" style={{ color: "var(--accent-cyan)" }}>
                      提示：{codeHint}
                    </p>
                  )}

                  {/* Turnstile（配置站点密钥后渲染；沙箱预览未配置时显示说明） */}
                  <div className="flex justify-center">
                    <div ref={tsBoxRef} aria-label="人机验证" />
                  </div>
                  {!tsCfg.turnstileSiteKey && (
                    <p className="t3 text-center text-[11px] leading-relaxed">
                      当前环境未配置 Turnstile 人机验证（生产部署强制启用并服务端校验）
                    </p>
                  )}

                  {regError && (
                    <p role="alert" className="px-1 text-[13px]" style={{ color: "var(--danger)" }}>
                      {regError}
                    </p>
                  )}

                  <button type="submit" className="btn-primary w-full" disabled={regBusy}>
                    {regBusy ? <Loader2 className="size-[18px] animate-spin" aria-hidden="true" /> : null}
                    {regBusy ? "正在注册…" : "创建账号"}
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      </main>

      <footer className="mt-auto px-4 pb-7 pt-2 text-center">
        <p className="t3 text-[11.5px] leading-relaxed">
          消息仅以 AES-256-GCM 加密存储于你的浏览器 · 服务器不保存任何消息
        </p>
      </footer>
    </div>
  )
}
