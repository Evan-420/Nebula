/**
 * 通用内存限流器（固定窗口计数）：
 * - 与 Cloudflare Workers Rate Limiting API 的语义对齐（固定窗口 + 简单计数），
 *   沙箱单实例内存实现；多实例部署换 CF 原生绑定（见 cloudflare/DEPLOY.md）。
 * - key 维度由调用方决定：user_id 为主、IP 兜底（注册/登录/注册码等敏感接口）。
 */

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()
const MAX_KEYS = 20_000

/** 惰性清理过期桶，防止内存无界增长 */
function prune(now: number): void {
  if (buckets.size < MAX_KEYS) return
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(k)
  }
}

export interface RateVerdict {
  allowed: boolean
  /** 下次可重试需等待的秒数（allowed=true 时为 0） */
  retryAfterSec: number
}

/**
 * 检查并计数（通过即消耗 1 个配额）。
 * @param key      限流维度键（如 "reg:1.2.3.4"、"code-info:1.2.3.4"、"uid:xxx"）
 * @param limit    窗口内允许的最大次数
 * @param windowMs 窗口长度（毫秒）
 */
export function consumeRate(key: string, limit: number, windowMs: number): RateVerdict {
  const now = Date.now()
  prune(now)
  const b = buckets.get(key)
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { allowed: true, retryAfterSec: 0 }
  }
  if (b.count >= limit) {
    return { allowed: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) }
  }
  b.count += 1
  return { allowed: true, retryAfterSec: 0 }
}
