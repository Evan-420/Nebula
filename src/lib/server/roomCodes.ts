import { randomInt } from "crypto"
import { db } from "@/lib/db"

/**
 * 房间码工具：NB-XXXXXX（去除易混淆字符的 32 进制字母表）。
 * 服务端生成、全库唯一；成员可凭码加入房间。
 */

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

export function generateJoinCode(): string {
  let code = "NB-"
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return code
}

/** 生成一个全库唯一的房间码（碰撞概率 32^6≈10 亿，重试几次必中） */
export async function uniqueJoinCode(): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = generateJoinCode()
    const clash = await db.room.findUnique({ where: { joinCode: code }, select: { id: true } })
    if (!clash) return code
  }
  // 理论不可达：8 次全碰撞（概率 ~2^-48）时退化为 cuid 兜底，保证可用
  return `NB-${Date.now().toString(36).toUpperCase().slice(-6)}`
}

/** 归一化用户输入的房间码：去空格/连字符、大写，返回 NB-XXXXXX 形态 */
export function normalizeJoinCode(input: string): string {
  const cleaned = input.replace(/[\s-]/g, "").toUpperCase()
  if (!/^[A-Z0-9]{4,12}$/.test(cleaned)) return ""
  return cleaned.startsWith("NB") && cleaned.length === 8 ? `NB-${cleaned.slice(2)}` : `NB-${cleaned}`
}
