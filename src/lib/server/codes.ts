import { createHash, randomBytes, timingSafeEqual } from "crypto"
import { db } from "@/lib/db"

/**
 * 注册码 / 星友码核心：
 * - 注册码仅存 SHA-256 哈希；明文只在「生成响应」中出现一次，任何表与日志都不落明文；
 * - 消费用条件自增（UPDATE ... SET uses = uses+1 WHERE uses < maxUses）保证原子性，
 *   并发双击 / 多请求同时到达也不会超用（SQLite 单写者 + Prisma updateMany 计数受影响行数）；
 * - 星友码（SX-XXXXXX）与房间码同一套易抄写字符集（去除易混淆字符）。
 */

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // 无 I O 0 1

/** 生成注册码明文：NB-XXXXX-XXXXX（2^50 级熵，离线爆破不可行） */
export function generateRegCodePlain(): string {
  const pick = (n: number) => {
    const arr = randomBytes(n)
    return Array.from(arr, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("")
  }
  return `NB-${pick(5)}-${pick(5)}`
}

/** 生成星友码明文：SX-XXXXXX */
export function generateFriendCodePlain(): string {
  const arr = randomBytes(6)
  return `SX-${Array.from(arr, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("")}`
}

/** 规范化（去空白 + 大写）后取哈希；入库与校验共用同一规范 */
export function hashCode(code: string): string {
  return createHash("sha256").update(code.replace(/\s+/g, "").toUpperCase()).digest("hex")
}

/** 常量时间哈希比较（校验接口用；查询主路径走索引等值匹配，同为恒定语义） */
export function hashEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex")
  const bb = Buffer.from(b, "hex")
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb)
}

export interface GeneratedCode {
  code: string // 明文（仅本次返回）
  maxUses: number
  expiresAt: Date | null
  hint: string
}

/**
 * 生成注册码（仅管理员令牌可触达的调用方使用）。
 * @param count    一次生成的数量（1-20）
 * @param maxUses  每码可用次数（1-500）
 * @param expiresInHours 过期时长（null = 永不过期）
 * @param hint     注册页提示语（≤80 字）
 */
export async function createRegistrationCodes(opts: {
  count?: number
  maxUses?: number
  expiresInHours?: number | null
  hint?: string
  createdBy?: string
}): Promise<GeneratedCode[]> {
  const count = Math.min(20, Math.max(1, Math.floor(opts.count ?? 1)))
  const maxUses = Math.min(500, Math.max(1, Math.floor(opts.maxUses ?? 1)))
  const hint = (opts.hint ?? "").slice(0, 80)
  const expiresAt = opts.expiresInHours
    ? new Date(Date.now() + Math.max(1, opts.expiresInHours) * 3600_000)
    : null

  const out: GeneratedCode[] = []
  for (let i = 0; i < count; i++) {
    // 极小概率撞库（同哈希）时重生成
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateRegCodePlain()
      const codeHash = hashCode(code)
      const exists = await db.registrationCode.findUnique({ where: { codeHash } })
      if (exists) continue
      await db.registrationCode.create({
        data: { codeHash, maxUses, expiresAt, hint, createdBy: opts.createdBy ?? "admin" },
      })
      out.push({ code, maxUses, expiresAt, hint })
      break
    }
  }
  return out
}

export interface ConsumeResult {
  ok: boolean
  message: string
  hint?: string
}

/**
 * 原子消费一次注册码：
 * 1) 找到哈希记录（有效、未吊销、未过期、未用尽）；
 * 2) 条件自增 uses（WHERE uses < maxUses），受影响行数 = 1 才算消费成功 ——
 *    并发请求同时通过第 1 步也只有一方能拿到那一行；
 * 3) 可传入交互事务客户端，与用户创建同事务回滚/提交。
 */
export async function consumeRegistrationCode(
  code: string,
  tx?: import("@prisma/client").Prisma.TransactionClient
): Promise<ConsumeResult> {
  const cli = tx ?? db
  const codeHash = hashCode(code)
  const rec = await cli.registrationCode.findUnique({ where: { codeHash } })
  if (!rec) return { ok: false, message: "注册码无效" }
  if (rec.revoked) return { ok: false, message: "注册码已被吊销" }
  if (rec.expiresAt && rec.expiresAt.getTime() <= Date.now()) return { ok: false, message: "注册码已过期" }
  if (rec.uses >= rec.maxUses) return { ok: false, message: "注册码可用次数已用尽" }

  const updated = await cli.registrationCode.updateMany({
    where: { id: rec.id, uses: { lt: rec.maxUses }, revoked: false },
    data: { uses: { increment: 1 } },
  })
  if (updated.count !== 1) return { ok: false, message: "注册码可用次数已用尽" }
  return { ok: true, message: "", hint: rec.hint || undefined }
}

/** 为用户生成唯一星友码（重试避开极小概率碰撞） */
export async function ensureFriendCode(userId: string): Promise<string> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { friendCode: true } })
  if (user?.friendCode) return user.friendCode
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateFriendCodePlain()
    const clash = await db.user.findUnique({ where: { friendCode: code } })
    if (clash) continue
    try {
      await db.user.update({ where: { id: userId }, data: { friendCode: code } })
      return code
    } catch {
      /* 并发下唯一约束冲突：换一个再试 */
    }
  }
  return ""
}

/** 存量用户批量补发星友码（幂等；登录种子流程顺带执行） */
export async function backfillFriendCodes(): Promise<void> {
  const missing = await db.user.findMany({ where: { friendCode: null }, select: { id: true } })
  for (const u of missing) await ensureFriendCode(u.id)
}
