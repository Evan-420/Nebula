"use client"

// 前端 API 封装：统一 JSON 请求 + 401 自动续期（access 过期但 refresh 有效时重试一次）。
// 认证双通道：
//   - Bearer 令牌（优先）：iframe 嵌入（预览面板/发布页）等浏览器拦截第三方 Cookie 的场景
//   - HttpOnly Cookie（兜底）：常规同源/新标签页直开场景，令牌不落 JS
// 令牌存内存 + sessionStorage（分区存储，刷新页面后本标签页内可恢复）。
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
    this.name = "ApiError"
  }
}

/* ---------------- 令牌管理 ---------------- */

const SS_AT = "nebula_tk_at"
const SS_RT = "nebula_tk_rt"

let accessToken: string | null = null
let refreshToken: string | null = null

function ssGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null // 沙箱化 iframe / 隐私模式：存储被禁
  }
}

function ssSet(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value)
  } catch {
    /* 忽略 */
  }
}

function ssDel(key: string): void {
  try {
    sessionStorage.removeItem(key)
  } catch {
    /* 忽略 */
  }
}

export function setTokens(at: string, rt: string): void {
  accessToken = at
  refreshToken = rt
  ssSet(SS_AT, at)
  ssSet(SS_RT, rt)
}

/** 页面刷新后从 sessionStorage 恢复（仅本标签页有效；恢复失败走 Cookie 兜底） */
export function restoreTokens(): boolean {
  const at = ssGet(SS_AT)
  const rt = ssGet(SS_RT)
  if (at && rt) {
    accessToken = at
    refreshToken = rt
    return true
  }
  return false
}

export function getAccessToken(): string | null {
  return accessToken
}

export function clearTokens(): void {
  accessToken = null
  refreshToken = null
  ssDel(SS_AT)
  ssDel(SS_RT)
}

/* ---------------- 请求封装 ---------------- */

let refreshing: Promise<boolean> | null = null

/** 请求超时信号：网络悬挂时 abort，避免 boot 流程被卡死；旧浏览器自动退化为无超时 */
function timeoutSignal(ms: number): AbortSignal | undefined {
  try {
    return AbortSignal.timeout(ms)
  } catch {
    return undefined
  }
}

export async function tryRefresh(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch("/api/auth/refresh", {
      method: "POST",
      // refresh 端点接受 Bearer（refresh 令牌）或 Cookie 双通道
      ...(refreshToken ? { headers: { authorization: `Bearer ${refreshToken}` } } : {}),
      signal: timeoutSignal(10_000),
    })
      .then(async (r) => {
        if (!r.ok) return false
        const body = (await r.json().catch(() => null)) as {
          tokens?: { accessToken?: unknown; refreshToken?: unknown }
        } | null
        if (typeof body?.tokens?.accessToken === "string" && typeof body.tokens.refreshToken === "string") {
          setTokens(body.tokens.accessToken, body.tokens.refreshToken)
        }
        return true
      })
      .catch(() => false)
      .finally(() => {
        setTimeout(() => {
          refreshing = null
        }, 100)
      })
  }
  return refreshing
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const doFetch = () =>
    fetch(path, {
      ...init,
      signal: timeoutSignal(20_000),
      headers: {
        "content-type": "application/json",
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...((init?.headers as Record<string, string> | undefined) ?? {}),
      },
    })

  let res = await doFetch()
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    if (await tryRefresh()) res = await doFetch()
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null
    throw new ApiError(res.status, typeof body?.error === "string" ? body.error : `请求失败（${res.status}）`)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}
