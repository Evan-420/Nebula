# NEBULA · Cloudflare 免费版部署与架构说明

> **目标**：在不绑定信用卡的 Cloudflare 免费版上跑通 NEBULA（本地优先、消息仅存
> 浏览器 IndexedDB 并以 AES-256-GCM 加密、服务端只做中继不存消息正文）。
>
> **目标形态**：SvelteKit + `@sveltejs/adapter-cloudflare` 部署到 **Cloudflare Pages
> + Pages Functions**；**D1**（SQLite at edge）存用户表/房间元数据；**Durable
> Objects**（SQLite 后端）+ **WebSocket Hibernation API** 做实时消息中继（每房间
> 一个 DO 实例，空闲休眠以契合免费额度）。
>
> **本目录交付物**：`schema.sql`（D1 建表）、`wrangler.toml`（Pages 配置参考）、
> `durable-objects/chat-room.ts`（实时中继 DO 参考实现）、本文档。
> 本目录是"部署参考包"，不包含 SvelteKit 工程本身；下述命令均在迁移后的
> SvelteKit 工程根目录执行。

---

## 一、架构映射表（沙箱实现 ↔ Cloudflare 实现）

| 能力 | 沙箱实现（Next.js） | Cloudflare 实现 | 迁移要点 |
|---|---|---|---|
| 登录 / 登出 / 刷新令牌 | Next.js `src/app/api/auth/*` 路由 | SvelteKit `+server.ts` 端点（如 `src/routes/api/auth/[action]/+server.ts`） | 逻辑直接移植 `src/lib/server/auth.ts`：端点只换"路由壳"，验证/签发/Cookie 处理原样保留 |
| JWT 双令牌 + PBKDF2 310k + 常量时间比较 | `src/lib/server/auth.ts` | 同逻辑（jose + PBKDF2 在 Workers 运行时直接可用） | jose 是纯 WebCrypto 实现；PBKDF2 可用 WebCrypto `subtle` 或 `nodejs_compat` 下的 `node:crypto`；常量时间比较见 `chat-room.ts` 的 `timingSafeEqualStr` |
| 管理员用户管理（服务端角色校验） | `src/app/api/admin/*` | Pages Functions（`+server.ts`）+ D1 | 每个端点先读 JWT 验 `role === 'admin'`，再操作 D1；错误统一走 `http.ts` 同款响应 |
| 房间元数据 | `src/app/api/rooms/*` + Prisma/SQLite | D1 参数化查询（`platform.env.DB.prepare(...).bind(...)`） | 表结构一一对应（`schema.sql` 的 users / rooms / room_members ↔ `prisma/schema.prisma`）；Prisma 不兼容 Workers，全部改写为 D1 prepared statements |
| 实时中继 | `mini-services/chat-relay`（本机 socket.io，端口 3001） | `cloudflare/durable-objects/chat-room.ts`（每房间一个 DO 实例 + Hibernation） | 客户端 socket.io-client 换原生 WebSocket；事件协议不变（信封 `{event, data}`，事件名见 chat-room.ts 头注释） |
| 本地加密存储（纯浏览器端，部署不变） | `src/lib/client/crypto.ts`、`src/lib/client/db.ts` | 原样移植（WebCrypto + IndexedDB 与托管平台无关） | 零改动；这是"服务端零消息存储"架构的根本 |
| CSP | `src/proxy.ts`（Next 16 中间件） | Pages `_headers` 文件或 `hooks.server.ts` | `_headers` 是静态文件，无法生成每请求 nonce；SvelteKit 场景用 nonce 方案（见下） |

**CSP 落地细节（三选一/组合）**：

1. **`hooks.server.ts`（推荐，与 `src/proxy.ts` 同构，支持 nonce）**：

```ts
// src/hooks.server.ts —— 等价于沙箱 src/proxy.ts 的 CSP 逻辑
import type { Handle } from '@sveltejs/kit'

export const handle: Handle = async ({ event, resolve }) => {
  const nonce = crypto.randomUUID()
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",   // 与沙箱一致：框架运行时样式；上线可收紧为 hash
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",                 // 同源 API 与 wss://（WebSocket 升级）一并覆盖
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
  // 把 nonce 传给页面渲染（app.d.ts 的 App.Locals 里需声明 nonce?: string），
  // 供 app.html 里 %sveltekit.nonce% 之外的自有内联脚本使用
  event.locals.nonce = nonce
  const response = await resolve(event)
  response.headers.set('Content-Security-Policy', csp)
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  return response
}
```

2. **SvelteKit 内建 CSP**（`svelte.config.js` 的 `kit.csp.directives`，`mode: 'auto'`
   时 SvelteKit 自动为自家脚本加 nonce，`app.html` 中可用 `%sveltekit.nonce%`）。
3. **`_headers` 文件**（放在 `static/` 目录随构建上传）：只能写**不含 nonce** 的
   固定响应头，适合 `X-Content-Type-Options`、`Referrer-Policy` 等安全头：

```
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
```

---

## 二、部署步骤（每步完整命令）

### 第 0 步（一次性）：SvelteKit 工程接线

以下文件/配置是 DO 与 Pages 协作的前提，做完再执行后续部署步骤。

```bash
# 0.1 安装适配器与类型（SvelteKit 工程内）
npm install -D @sveltejs/adapter-cloudflare @cloudflare/workers-types
npm install jose

# 0.2 svelte.config.js 使用 cloudflare 适配器
#    import adapter from '@sveltejs/adapter-cloudflare'
#    // kit.adapter 改为 adapter()，输出目录即 .sveltekit/cloudflare
```

```bash
# 0.3 复制交付物
cp cloudflare/wrangler.toml .                 # Pages 配置（含逐项中文注释）
cp cloudflare/durable-objects/chat-room.ts src/lib/server/chat-room.ts
```

```bash
# 0.4 tsconfig.json 的 compilerOptions.types 加入：
#    "@cloudflare/workers-types"
```

**0.5 让运行时找到 ChatRoom 类（方式 A，postbuild 注入导出）**

`@sveltejs/adapter-cloudflare` 不会把自定义类导出到 `_worker.js`（官方文档明示
Durable Objects 暂不被支持），而 wrangler 部署时要求入口模块导出
`[[migrations]]` 注册的类。用构建后脚本补上（社区插件
`sveltekit-cloudflare-durable-objects` 做的是同一件事）：

```js
// scripts/attach-do.mjs —— 构建后把 ChatRoom 类导出附加到 Pages 的 _worker.js
import { build } from 'esbuild'
import { appendFileSync } from 'node:fs'

await build({
  entryPoints: ['src/lib/server/chat-room.ts'],
  outfile: '.sveltekit/cloudflare/chat-room.js',
  bundle: true,                    // 把 jose 等依赖打进单文件
  format: 'esm',
  target: 'es2022',
  platform: 'neutral',
  conditions: ['workerd', 'browser'],
  external: ['cloudflare:workers'], // 运行时内置模块保持原样导入
})
// 追加具名导出：Workers 运行时据此发现 wrangler.toml 里注册的 DO 类
appendFileSync('.sveltekit/cloudflare/_worker.js', '\nexport { ChatRoom } from "./chat-room.js";\n')
console.log('[attach-do] 已附加 ChatRoom 导出（对应 wrangler.toml migrations tag=v1）')
```

```bash
npm install -D esbuild
# package.json 的 build 脚本改为：
#   "build": "vite build && node scripts/attach-do.mjs"
```

> 备选**方式 B**（Pages 官方文档推荐路径）：把 ChatRoom 放在独立 Worker
> （`nebula-chat-relay`）里部署，Pages 端 `[[durable_objects.bindings]]` 加
> `script_name = "nebula-chat-relay"` 并删去 `[[migrations]]`（迁移放该 Worker
> 自己的 wrangler.toml）。若方式 A 在你的 wrangler 版本上被拒绝，改用 B，
> 业务代码不用改。详见 `wrangler.toml` 内"重要说明 1"。

**0.6 WebSocket 转发端点（把浏览器的升级请求转给 DO）**

```ts
// src/routes/ws/[roomId]/+server.ts
// 浏览器连接：new WebSocket(`wss://${location.host}/ws/rooms/${roomId}`)
// 同源 WebSocket 握手自动携带 Cookie（nebula_at）；CSP connect-src 'self' 覆盖同源 wss
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ params, request, platform }) => {
  if (!platform?.env?.CHAT_ROOM) {
    return new Response('CHAT_ROOM binding missing', { status: 500 })
  }
  // 每个房间一个 DO 实例：同名 roomId 永远路由到同一实例（房间广播域）
  const id = platform.env.CHAT_ROOM.idFromName(params.roomId)
  const stub = platform.env.CHAT_ROOM.get(id)
  // 重写为 DO 内部约定的 URL（首段 = roomId），保留原请求头（含 Cookie）
  const doUrl = new URL(request.url)
  doUrl.pathname = '/' + encodeURIComponent(params.roomId)
  return stub.fetch(new Request(doUrl, request)) // DO 内完成 JWT 验证与成员校验
}
```

```ts
// src/app.d.ts —— 声明 platform.env 的绑定类型（+server.ts 里用 platform.env.DB 等）
import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types'

declare global {
  namespace App {
    interface Platform {
      env?: {
        DB: D1Database
        CHAT_ROOM: DurableObjectNamespace
        AUTH_SECRET: string
        ADMIN_PASSWORD_HASH?: string
        ADMIN_PASSWORD?: string
        INTERNAL_KEY?: string
      }
    }
  }
}
export {}
```

**0.7（可选）房间元数据变更后通知在线用户**：在 rooms/admin 的 `+server.ts`
完成 D1 写入后调用（`INTERNAL_KEY` 与 DO 端恒定时间比较）：

```ts
// 摘要：通知某用户刷新房间列表（完整鉴权与错误处理沿用 http.ts 风格）
const stub = platform.env.CHAT_ROOM.get(platform.env.CHAT_ROOM.idFromName(roomId))
await stub.fetch(`https://chat-room/${encodeURIComponent(roomId)}/notify`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-internal-key': platform.env.INTERNAL_KEY },
  body: JSON.stringify({ userId, type: 'rooms_updated' }),
})
```

### 第 1 步：登录 Cloudflare 并安装依赖

```bash
npx wrangler login   # 打开浏览器授权（免费账户即可，无需绑卡）
npm install
```

### 第 2 步：创建 D1 数据库并回填 database_id

```bash
npx wrangler d1 create nebula
# 输出形如：database_id = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
# 把它填入 wrangler.toml：database_id = "<部署时用 wrangler d1 create 输出替换>"
```

### 第 3 步：执行 schema.sql 建表

```bash
# 远程（生产库）
npx wrangler d1 execute nebula --remote --file=cloudflare/schema.sql
# 本地开发（可选，写入 .wrangler/state 本地 SQLite，不碰远程）
npx wrangler d1 execute nebula --local --file=cloudflare/schema.sql
```

### 第 4 步：生成管理员密码哈希并种子建号

```bash
# 4.1 本地生成哈希（PBKDF2-SHA256、310000 次迭代、16 字节随机 salt、32 字节 key、
#     base64url 编码；输出格式严格为 pbkdf2$310000$<salt>$<hash>）：
node -e "const c=require('crypto');const s=c.randomBytes(16);const h=c.pbkdf2Sync(process.argv[1],s,310000,32,'sha256');console.log('pbkdf2$310000$'+s.toString('base64url')+'$'+h.toString('base64url'))" '你的密码'

# 4.2 把上一步输出的整串哈希替换 <上面生成的哈希>，注入管理员（Evan420）：
npx wrangler d1 execute nebula --remote --command "INSERT INTO users(id, username, password_hash, role, created_at) VALUES(lower(hex(randomblob(16))), 'Evan420', '<上面生成的哈希>', 'admin', datetime('now'))"

# 4.3 验证（只回显哈希长度，不回显哈希本体）：
npx wrangler d1 execute nebula --remote --command "SELECT id, username, role, length(password_hash) AS hash_len, created_at FROM users WHERE username = 'Evan420'"
```

> 安全红线：哈希只在你本机终端与远程 D1 之间流转，绝不写进仓库/文档/工单
> （`schema.sql` 文末注释同款说明）。

### 第 5 步：注入密钥（不写进 wrangler.toml）

Pages 的 secret 属于项目，项目不存在时先创建（已存在则跳过；也可在 Dashboard
手动创建，生产分支按需填写，默认 `main`）：

```bash
npx wrangler pages project create nebula-chat --production-branch main
```

```bash
npx wrangler pages secret put AUTH_SECRET         # 必填：JWT HS256 签名密钥（>=32 位随机串）
npx wrangler pages secret put ADMIN_PASSWORD_HASH # 可选：管理员初始密码哈希（首次启动建号用）
npx wrangler pages secret put ADMIN_PASSWORD      # 可选：管理员初始密码明文（优先用哈希）
npx wrangler pages secret put INTERNAL_KEY        # 可选：DO /notify 内部密钥
```

本地开发在工程根目录建 `.dev.vars`（每行 `KEY=VALUE`，加入 `.gitignore`）。

### 第 6 步：构建

```bash
npm run build   # vite build && node scripts/attach-do.mjs（见第 0 步 0.5）
```

### 第 7 步：部署

```bash
npx wrangler pages deploy    # 读取 wrangler.toml（项目已在第 5 步创建；未创建时会交互式询问）
```

### 第 8 步：验证

```bash
# 8.1 打开 https://nebula-chat.<你的子域>.pages.dev，能登录（Evan420）即 D1 种子生效
# 8.2 WebSocket 冒烟：无令牌握手必须被 401 拒绝（curl 收到 HTTP/1.1 401 即通过）
curl -i -N https://nebula-chat.<你的子域>.pages.dev/ws/rooms/<某房间id> \
  -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="
# 8.3 登录后建立 WebSocket，发 {"event":"room:join","data":{"roomId":"<房间id>"}}
#     应收到 {"event":"room:joined","data":{"roomId":"...","queued":[]}}
```

> 日常更新：重复第 6、7 步即可；表结构变更用新的 `.sql` 文件
> （`npx wrangler d1 execute nebula --remote --file=xxx.sql`）或
> `npx wrangler d1 migrations` 管理，已执行的 `[[migrations]]` tag 永不修改。

---

## 三、免费版额度表与降级策略

| 组件 | 免费额度（不绑卡） | 计量方式 | 本项目降级策略 |
|---|---|---|---|
| Pages 静态资源 | 请求与带宽均不限量 | 静态资产由 CDN 直接返回，不计 Functions | 前端全部静态化走 CDN，零消耗 |
| Pages Functions（同 Workers 免费档） | 10 万请求/天 | 每次动态路由/API 调用、每次 WebSocket 握手计 1 次 | 聊天历史在客户端 IndexedDB，服务端只剩登录/刷新/房间元数据等低频 API |
| Durable Objects | 10 万请求/天；时长约 13,000 GB-秒/天；SQLite 后端存储 5 GB（账号共享） | 每条入站 WS 消息计 1 次请求（出站广播不计） | 每房间一个 DO + Hibernation 空闲休眠（空闲不计时长）；广播用 tag 零存储；超限返回可读 error |
| D1 | 500 万行读/天、10 万行写/天；单库上限 500 MB | 按扫描行数计 | 只存账户与房间元数据（无消息正文），全部参数化查询，读多写少 |
| KV（本项目未使用） | 10 万读/天、1 千写/天 | — | 不引入 KV，从架构上杜绝消息正文误入服务端存储 |
| R2 | 免费层需绑定付款方式 | — | 不做文件上传（见"已知限制"） |
| Web Push | 需自建 VAPID 与端到端加密 | — | 离线消息改为 DO 短期暂存 + 客户端重连拉取 |

**降级策略逐条说明**：

1. **聊天历史仅在客户端 IndexedDB**：服务端（D1/DO storage）不存任何消息正文，
   存储类额度（D1 500 MB、DO SQLite 5 GB）只承载元数据与 24h 内的离线暂存，
   永远跑不到上限。
2. **离线消息走 DO 短期暂存而非 Web Push**：Web Push 需要 VAPID 密钥对、
   订阅管理、Service Worker，且推送载荷要端到端加密（否则明文经过推送服务），
   复杂度高，规格选择暂缓。替代实现：DO 内每用户 300 条、24h TTL、投递即删的
   暂存队列，用户重连 `room:join` 时通过 `room:joined { queued }` 一次带回。
3. **额度耗尽返回可读错误**：`chat-room.ts` 在 `webSocketMessage` 的兜底 catch
   与 storage catch 里把配额/资源类错误映射为 `error { code, message }` 事件
   （如 `quota_exceeded`），前端可直接提示用户"稍后再试"，不会表现为无提示掉线。

---

## 四、安全自查清单（已落实 + 证据位置）

| # | 检查项 | 已落实 | 证据位置 |
|---|---|---|---|
| 1 | HTTPS + Cookie `Secure`/`HttpOnly`/`SameSite=Lax` | 全站强制 HTTPS（Pages 默认并带 HSTS）；会话 Cookie 三属性集中在统一选项对象 | `src/lib/server/auth.ts` 的 `sessionCookieOptions`（移植后保持不变） |
| 2 | 本地 AES-256-GCM、每条消息唯一 12 字节随机 IV、GCM 认证失败静默拒绝 | 纯浏览器端 WebCrypto 实现，认证失败不落库不展示 | `src/lib/client/crypto.ts` |
| 3 | PBKDF2 派生密钥仅存内存、登出显式丢弃、salt 存 IndexedDB meta | 密钥不进 localStorage/任何持久层；登出流程置空引用 | `src/lib/client/crypto.ts`、`src/lib/client/db.ts` |
| 4 | 服务端密码慢哈希：PBKDF2-SHA256 310k 迭代 + 每用户随机 salt + 常量时间比较 | Workers 无原生 Argon2id，按规格降级为 PBKDF2；哈希格式 `pbkdf2$310000$<salt>$<hash>`，生成命令见 `schema.sql` | `src/lib/server/auth.ts`；`cloudflare/schema.sql` 文末注释 |
| 5 | 严格 CSP：`script-src` 禁 `unsafe-inline`、nonce + `strict-dynamic`、`connect-src` 限自身 | 沙箱与 Cloudflare 两侧策略一致；Cloudflare 等价物为 `hooks.server.ts`（nonce 方案）或 `kit.csp` + `_headers` | `src/proxy.ts`；本文档第一节 CSP 落地细节 |
| 6 | 前端默认转义渲染、无 `dangerouslySetInnerHTML`、消息不支持可执行标记 | React/Svelte 模板默认转义（`{text}`），全仓库无 `dangerouslySetInnerHTML`；Svelte 移植同样禁用 `{@html ...}` | 各页面组件（沙箱）+ Svelte 移植规范 |
| 7 | 登录速率限制（IP+用户名指数退避）+ 消息发送限流 | 登录限流随 auth 逻辑移植；消息限流在 DO 内每 socket 10 秒 12 条，计数存 socket attachment（休眠唤醒不丢失） | `src/lib/server/auth.ts`；`cloudflare/durable-objects/chat-room.ts` `handleSend` |
| 8 | 数据库全部参数化查询 | 沙箱走 Prisma；Cloudflare 端一律 `prepare(...).bind(...)`，文件级声明禁止拼接 | `prisma/schema.prisma` + `src/lib/db.ts`；`cloudflare/schema.sql` 头部红线、`chat-room.ts` 全部查询 |
| 9 | 统一 401/403 错误、不返回堆栈或 SQL 细节 | 错误响应只含固定 code 与可读文案；DO 兜底 catch 只做分类映射，不透传 `err.message` | `src/lib/server/http.ts`；`chat-room.ts` `jsonError` 与 `webSocketMessage` catch |
| 10 | "清除本地数据并登出"删除 IndexedDB 库与 Cookie | 先整库删除本地数据（含加密消息与密钥 salt），再请求登出接口清 Cookie | `src/lib/client/db.ts` 的 `wipeAllLocalData` + 登出流程 |

### 免费版已知限制

1. **无 R2（免费层需绑卡），不做文件上传**：消息仅纯文本（DO 侧上限 4000 字符），
   全链路无附件/图片传输需求。
2. **Web Push 暂缓**：需要 VAPID 密钥对、订阅存储、推送载荷端到端加密（否则
   明文暴露给推送服务），复杂度高；已用 DO 短期暂存（300 条/人、24h TTL、
   投递即删）+ 重连拉取替代，覆盖"短暂离线"场景。
3. **内存版登录限流在多实例下应换成 DO 计数器**：Workers/Pages Functions 可能
   多实例并发，内存 Map 的 IP+用户名指数退避只对单实例生效；上线后建议改为
   专用的限流 DO（每用户名一个实例，storage 计数 + TTL），保证全局限流一致。
4. **adapter-cloudflare 不支持直接导出 DO 类**：官方文档明示 Durable Objects
   暂不被支持，需要 postbuild 脚本（步骤 0.5）或社区插件注入 `_worker.js` 导出；
   若被 wrangler 拒绝则切换独立 Worker + `script_name` 绑定（方式 B）。
5. **每次部署重置内存态**：DO 内存缓存（成员列表 60 秒 TTL、typing 节流表）随
   重新调度清空，属可接受降级（详见 `chat-room.ts` 相关注释）。

---

## 附：开放注册 · Turnstile · 限流 · 注册码（新模块的部署要求）

对应沙箱实现：`src/app/api/auth/register/*`、`src/app/api/admin/registration-codes/route.ts`、`src/lib/server/turnstile.ts`、`src/lib/server/codes.ts`、`src/lib/server/rateLimit.ts`、`mini-services/chat-relay`（按 user_id 限流）。

### 1) Cloudflare Turnstile（人机验证，生产必配）

- 前端：站点密钥经 `GET /api/auth/register/config` 下发（见 `LoginScreen.tsx` 动态加载
  `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit`）；未配置时前端
  显示"预览模式"说明并放行（仅限沙箱/本地）。
- 服务端（强制）：注册接口内调用 siteverify，**绝不只做前端校验**：

```ts
// +server.ts 内（Workers 运行时原生 fetch）
const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
  method: "POST",
  body: new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY,   // wrangler secret，绝不进仓库
    response: turnstileToken,
    remoteip: event.request.headers.get("CF-Connecting-IP") ?? "",
  }),
})
const { success } = await res.json<{ success: boolean }>()
if (!success) return jsonError(403, "人机验证未通过")
```

- 密钥注入：`wrangler pages secret put TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`。
  **只配置了站点密钥而未配置密钥时必须拒绝注册（fail-closed）**，沙箱版
  （`src/lib/server/turnstile.ts`）在两者皆缺时放行并警告，生产不得沿用该行为。

### 2) 聊天消息限流（Workers Rate Limiting API，不用 WAF 规则）

- 主维度 `user_id`（登录后唯一可信标识），IP 作兜底（未认证路径与多账号同 IP 场景）。
- wrangler.toml 绑定（免费版可用）：

```toml
[[unsafe.bindings]]
name = "USER_RATE_LIMITER"
type = "ratelimit"
namespace_id = "1001"
simple = { limit = 12, period = 10 }      # 与沙箱 relay 同参：12 条 / 10 秒

[[unsafe.bindings]]
name = "IP_RATE_LIMITER"
type = "ratelimit"
namespace_id = "1002"
simple = { limit = 60, period = 10 }      # IP 兜底：60 条 / 10 秒
```

```ts
// 消息发送路径（DO 或 Pages Function）
const u = await env.USER_RATE_LIMITER.limit({ key: senderId })
if (!u.success) return jsonError(429, "发送过于频繁，请稍候")
const i = await env.IP_RATE_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })
if (!i.success) return jsonError(429, "发送过于频繁，请稍候")
```

- 沙箱等价实现：`mini-services/chat-relay/index.ts` 的 `userSendLog`（user_id 滑动窗口
  12/10s）+ `ipSendLog`（IP 聚合 60/10s），连续 3 次违规强制断开。
  注意：Workers Rate Limiting API 是**固定窗口**语义，迁移时无需改参数，只需接受
  窗口边界的轻微突刺。

### 3) 注册码（准入制开放注册）

- 生成：`POST /api/admin/registration-codes`，**仅认环境变量 ADMIN_TOKEN 的 Bearer**
  （`wrangler pages secret put ADMIN_TOKEN`），带 IP 限流（10 次/分钟），
  **不接受管理员登录态**（防止会话被钓鱼后直接产码）。
- 存储：D1 `registration_codes` 表只存 `sha256(code)`；明文仅在生成响应中出现一次。
- 消费（注册接口内，与建号同一 D1 batch 原子完成）：

```sql
UPDATE registration_codes
   SET uses = uses + 1
 WHERE id = ?1 AND uses < max_uses AND revoked = 0
   AND (expires_at IS NULL OR expires_at > datetime('now'));
-- 受影响行数 = 1 才继续创建用户；否则整体回滚（并发双请求只有一个能成功）
```

- 建号 batch 必须同包：`[消费注册码, INSERT INTO users]`，任一失败一并不生效
  （对应沙箱 `db.$transaction`，见 `src/app/api/auth/register/route.ts`）。

### 4) 用户搜索（防枚举）

- `GET /api/users?username=<完整用户名>` 只做**等值匹配**，最多返回 1 条；
  禁止实现前缀 / 包含匹配（防用户名枚举拖库）。星友与房间选人共用此模式。
