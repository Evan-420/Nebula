#!/usr/bin/env bun
/**
 * NEBULA 项目打包发布：
 *   1) 源码 zip（排除依赖 / 构建产物 / 运行时数据 / 真实密钥）
 *   2) 直传中转存储（与业务上传同一签名协议：JWT(HS256) + sha256）
 *   3) 输出直链
 *
 * 用法：bun scripts/publish-bundle.ts
 */
import { spawnSync } from "child_process"
import { createHash, createHmac } from "crypto"
import { readFileSync, statSync } from "fs"
import { mkdtempSync, rmSync } from "fs"
import path from "path"

const ROOT = path.resolve(import.meta.dir, "..")

interface KeyFile {
  CARRIER_SECRET?: string
  CARRIER_UPLOAD_ENDPOINT?: string
}

const keys = JSON.parse(readFileSync(path.join(ROOT, "config", "nebula-keys.json"), "utf8")) as KeyFile
const SECRET = keys.CARRIER_SECRET ?? ""
const ENDPOINT = keys.CARRIER_UPLOAD_ENDPOINT ?? ""
if (!SECRET || !ENDPOINT) {
  console.error("!! config/nebula-keys.json 缺少 CARRIER_SECRET / CARRIER_UPLOAD_ENDPOINT")
  process.exit(1)
}

/* ---------- 1) 打包 ---------- */

const stage = mkdtempSync("/home/z/nebula-pkg-")
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)
const zipName = `nebula-source-${stamp}.zip`
const zipPath = path.join(stage, zipName)

const EXCLUDES = [
  "node_modules/*",
  "mini-services/chat-relay/node_modules/*",
  ".next/*",
  ".git/*",
  "db/custom.db",
  "db/*.db",
  "db/*.db-journal",
  "logs/*",
  "tool-results/*",
  "upload/*",
  "download/*",
  "skills/*",
  ".zscripts/*",
  ".claude/*",
  "tests/*",
  "examples/*",
  ".agent-browser/*",
  "config/nebula-keys.json",
  "mini-services/chat-relay/keys.json",
  ".env",
  "next-env.d.ts",
  "dev.log",
  "server.log",
  "tsconfig.tsbuildinfo",
  "*.log",
  ".DS_Store",
]

const zipArgs = ["-rq", zipPath, ".", ...EXCLUDES.flatMap((x) => ["-x", x])]
const zip = spawnSync("zip", zipArgs, { cwd: ROOT, encoding: "utf8" })
if (zip.status !== 0) {
  console.error("!! zip 失败:", zip.stderr)
  rmSync(stage, { recursive: true, force: true })
  process.exit(1)
}
const size = statSync(zipPath).size
console.log(`== 打包完成: ${zipName} (${(size / 1024).toFixed(1)} KB)`)

/* ---------- 2) 签名 + 上传 ---------- */

const body = readFileSync(zipPath)
const sha256Hex = createHash("sha256").update(body).digest("hex")

const b64u = (s: string) => Buffer.from(s).toString("base64url")
const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }))
const payload = b64u(JSON.stringify({ timestamp: Date.now(), sha256: sha256Hex }))
const sig = createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url")
const token = `${header}.${payload}.${sig}`

const boundary = `----nebulapub${Date.now().toString(16)}`
const head = Buffer.from(
  `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${zipName}"\r\nContent-Type: application/zip\r\n\r\n`,
  "utf8"
)
const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")

console.log("== 上传中…")
let url = ""
let lastStatus = 0
for (let attempt = 1; attempt <= 4; attempt++) {
  if (attempt > 1) {
    const waitMs = attempt === 2 ? 1500 : attempt === 3 ? 4000 : 9000
    console.log(`   重试 ${attempt}/4（退避 ${waitMs}ms）…`)
    await new Promise((r) => setTimeout(r, waitMs))
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "x-auth-token": token,
        "user-agent": "nebula-relay/1.0",
      },
      body: Buffer.concat([head, body, tail]),
      signal: AbortSignal.timeout(120_000),
    })
    lastStatus = res.status
    const text = await res.text()
    if (!res.ok) {
      // 4xx（除 408/429）为确定性失败，不再重试
      if (res.status < 500 && res.status !== 408 && res.status !== 429) {
        console.error(`!! 上传失败 HTTP ${res.status}: ${text.slice(0, 200)}`)
        rmSync(stage, { recursive: true, force: true })
        process.exit(1)
      }
      console.log(`   尝试 ${attempt} 失败 HTTP ${res.status}`)
      continue
    }
    try {
      const data = JSON.parse(text) as { data?: unknown }
      if (typeof data.data === "string") url = data.data
    } catch {
      /* 保持空 */
    }
    break
  } catch {
    console.log(`   尝试 ${attempt} 网络异常`)
  }
}

if (!/^https:\/\//.test(url)) {
  console.error(`!! 上传最终失败（HTTP ${lastStatus}）`)
  rmSync(stage, { recursive: true, force: true })
  process.exit(1)
}

console.log("== 发布成功 ==")
console.log(url)

rmSync(stage, { recursive: true, force: true })
