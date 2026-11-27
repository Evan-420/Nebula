import { createHash, createHmac, randomBytes } from "crypto"
import { CARRIER_SECRET, CARRIER_UPLOAD_ENDPOINT } from "./secrets"

/**
 * 星域中转存储（carrier）上传核心 —— 文件密文与头像原图的唯一出站通道。
 *
 * 为什么走服务端代理而不是浏览器直传：
 * 1. 中转存储的直传接口不允许跨域自定义头（预检不通过），浏览器无法携带其要求的签名头；
 * 2. 签名密钥只保留在服务端，前端 bundle 永远拿不到；
 * 3. 调用方在入口处顺带完成登录校验与载荷上限的强制约束。
 */

export type CarrierResult =
  | { ok: true; url: string }
  | { ok: false; status: number; message: string }

/** 上游中转存储要求的签名令牌：JWT(HS256)，载荷为 {timestamp, sha256(载荷)} */
export function buildCarrierToken(payloadSha256Hex: string): string {
  const b64u = (s: string) => Buffer.from(s).toString("base64url")
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }))
  const payload = b64u(JSON.stringify({ timestamp: Date.now(), sha256: payloadSha256Hex }))
  const sig = createHmac("sha256", CARRIER_SECRET).update(`${header}.${payload}`).digest("base64url")
  return `${header}.${payload}.${sig}`
}

/**
 * 上传单个载荷至中转存储（multipart 单文件字段 "file"）。
 * 上游节点偶发拥塞（边缘网关 5xx/超时）：自动重试两次（退避 0.9s/2.5s），
 * 单次尝试 90s 硬超时；重试时回带边缘节点下发的会话 Cookie 提高命中率。
 */
export async function uploadToCarrier(name: string, body: Buffer): Promise<CarrierResult> {
  if (!CARRIER_SECRET || !CARRIER_UPLOAD_ENDPOINT) {
    return { ok: false, status: 503, message: "星链中转通道未配置" }
  }

  // 上游以 SHA-256(载荷) 作为完整性校验：服务端自行计算，不信任任何客户端声明
  const sha256Hex = createHash("sha256").update(body).digest("hex")

  // 手工拼 multipart（上游接口仅接受 multipart 单文件字段 "file"）
  const boundary = `----nebula${randomBytes(12).toString("hex")}`
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    "utf8"
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")

  const carrierBody = Buffer.concat([head, body, tail])
  const carrierToken = buildCarrierToken(sha256Hex)
  let cookieJar = ""
  let upstream: Response | null = null
  let lastStatus: number | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 900 : 2500))
    try {
      const res = await fetch(CARRIER_UPLOAD_ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "x-auth-token": carrierToken,
          "user-agent": "nebula-relay/1.0",
          ...(cookieJar ? { cookie: cookieJar } : {}),
        },
        body: carrierBody,
        signal: AbortSignal.timeout(90_000),
      })
      const setc = res.headers.getSetCookie?.() ?? []
      if (setc.length) cookieJar = setc.map((c) => c.split(";")[0]).join("; ")
      if (res.ok) {
        upstream = res
        break
      }
      // 4xx（除 408/429）为确定性失败，重试无意义；5xx/超时类抖动自动重试
      if (res.status < 500 && res.status !== 408 && res.status !== 429) {
        upstream = res
        break
      }
      lastStatus = res.status
    } catch {
      lastStatus = null
    }
  }

  if (!upstream) {
    // 只透传状态量级，不回显上游细节
    return { ok: false, status: 502, message: `星链中转节点响应异常（${lastStatus ?? "不可达"}）` }
  }

  const data = (await upstream.json().catch(() => null)) as { data?: unknown } | null
  const url = typeof data?.data === "string" ? data.data : ""
  if (!/^https:\/\//.test(url)) {
    return { ok: false, status: 502, message: "星链中转节点返回了无效直链" }
  }
  return { ok: true, url }
}
