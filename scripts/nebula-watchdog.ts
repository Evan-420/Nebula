#!/usr/bin/env bun
/**
 * NEBULA Watchdog —— 本地保活守护进程（沙盒适配，v2 自愈增强）
 *
 * 背景：沙盒平台会话回收/恢复时可能：
 *   a) 杀掉后台进程（端口失联）            → 直接重新拉起
 *   b) 清除生成产物/依赖（prisma client、
 *      mini-services 的 node_modules）     → 先 bun install / prisma generate 再拉起
 *   c) 进程存活但服务卡死（HTTP 非 200）   → 重启对应服务
 *
 * 每 20 秒巡检：
 *   - 主应用 :3000 —— 端口 + HTTP 健康检查（GET / 应为 200）
 *   - chat-relay :3001 —— 端口 + socket.io 握手探测
 *   - 依赖自检 —— prisma client 文件缺失则重新 generate；relay 依赖缺失则重装
 *
 * 约束：不监听网络端口；不修改源代码；绝不 kill 正常服务的进程（仅卡死时重启）。
 */
import { spawnSync } from "child_process"
import { existsSync, readFileSync, writeFileSync } from "fs"

const ROOT = "/home/z/my-project"
const RELAY_DIR = `${ROOT}/mini-services/chat-relay`
const PIDFILE = "/tmp/nebula-watchdog.pid"
const INTERVAL_MS = 20_000
const PRISMA_CLIENT = `${ROOT}/node_modules/.prisma/client/index.js`
const RELAY_DEP = `${RELAY_DIR}/node_modules/socket.io`

function log(msg: string) {
  console.log(`[watchdog ${new Date().toISOString()}] ${msg}`)
}

function sh(cmd: string): { ok: boolean; out: string } {
  const r = spawnSync("bash", ["-c", cmd], { timeout: 120_000 })
  return { ok: r.status === 0, out: String(r.stdout ?? "") }
}

/** pidfile 幂等保护：已有存活实例则退出 */
function ensureSingleInstance() {
  try {
    if (existsSync(PIDFILE)) {
      const old = Number(readFileSync(PIDFILE, "utf8").trim())
      if (old && sh(`kill -0 ${old} 2>/dev/null`).ok) {
        console.log(`[watchdog] 已有实例 pid=${old} 在运行，本次启动退出`)
        process.exit(0)
      }
    }
  } catch {
    /* pidfile 损坏则覆盖 */
  }
  writeFileSync(PIDFILE, String(process.pid))
}

function listening(port: string): boolean {
  return sh(`ss -tln | grep -q ':${port} '`).ok
}

function appHealthy(): boolean {
  // 端口在听 ≠ 服务正常（prisma 未初始化时 / 为 200，但 API 500；
  // 用一个轻量 API 探测：无 cookie 时 /api/auth/me 应返回 401 而非 500）
  const r = sh(`curl -s -o /dev/null -w '%{http_code}' --max-time 8 http://127.0.0.1:3000/api/auth/me`)
  const code = r.out.trim()
  return code === "401" || code === "200"
}

function relayHealthy(): boolean {
  return sh(`curl -s --max-time 5 'http://127.0.0.1:3001/socket.io/?EIO=4&transport=polling' | head -c 2`).out.startsWith("0{")
}

function startApp() {
  sh(`cd ${ROOT} && nohup bash -c 'bun run dev' >/dev/null 2>&1 &`)
  log("已拉起主应用(:3000)")
}

function startRelay() {
  sh(`cd ${RELAY_DIR} && nohup bun run dev >/dev/null 2>&1 &`)
  log("已拉起 chat-relay(:3001)")
}

/** 沙盒回收会清除生成产物：prisma client 缺失时重新生成 */
function ensurePrisma(): boolean {
  if (existsSync(PRISMA_CLIENT)) return true
  log("检测到 prisma client 缺失（沙盒回收清除），执行 bun run db:generate ...")
  const r = sh(`cd ${ROOT} && bun run db:generate 2>&1 | tail -1`)
  const ok = existsSync(PRISMA_CLIENT)
  log(`prisma generate ${ok ? "成功" : "失败: " + r.out}`)
  return ok
}

/** relay 依赖被清时重装 */
function ensureRelayDeps(): boolean {
  if (existsSync(RELAY_DEP)) return true
  log("检测到 relay 依赖缺失（沙盒回收清除），执行 bun install ...")
  sh(`cd ${RELAY_DIR} && bun install`)
  const ok = existsSync(RELAY_DEP)
  log(`relay bun install ${ok ? "成功" : "失败"}`)
  return ok
}

function tick() {
  try {
    /* ---- 主应用 :3000 ---- */
    if (!listening("3000")) {
      ensurePrisma()
      startApp()
    } else if (!appHealthy()) {
      log("主应用端口在听但 API 异常（疑似 prisma/模块损伤），尝试自愈...")
      if (ensurePrisma()) {
        // 重启以重新加载模块（仅在该场景下才 kill 异常进程）
        sh("pkill -f 'next-server' 2>/dev/null; pkill -f 'next dev' 2>/dev/null")
        startApp()
      }
    }

    /* ---- chat-relay :3001 ---- */
    if (!listening("3001") || !relayHealthy()) {
      if (!listening("3001")) {
        ensureRelayDeps()
        startRelay()
      } else {
        log("relay 端口在听但握手异常，重启...")
        sh("pkill -f 'bun --hot index.ts' 2>/dev/null")
        ensureRelayDeps()
        startRelay()
      }
    }
  } catch (e) {
    log(`tick 异常: ${e}`)
  }
}

ensureSingleInstance()
log("watchdog v2 启动：20s 巡检（端口 + HTTP 健康 + 依赖自愈）")
tick()
setInterval(tick, INTERVAL_MS)
