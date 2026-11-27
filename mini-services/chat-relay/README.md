# chat-relay —— NEBULA 实时中继服务

独立 bun + socket.io 服务，监听 **3001** 端口（硬编码，不读 `PORT`），承担"房间消息中继"角色。
浏览器侧一律通过网关接入：`io("/?XTransformPort=3001")`，socket.io `path` 固定为 `"/"`。

## 启动

```bash
cd mini-services/chat-relay
bun install
bun run dev        # bun --hot index.ts
```

环境变量见同目录 `.env`：`AUTH_SECRET`（与主应用共享的 JWT HS256 密钥）、`INTERNAL_KEY`（内部接口密钥）、`APP_ORIGIN_URL`（主应用地址）。

## 架构：与 Cloudflare 版的对应关系

| Cloudflare 版（见 cloudflare/wrangler.toml） | 本服务 |
| --- | --- |
| 每房间一个 Durable Object（`idFromName(roomId)`，WebSocket Hibernation API） | socket.io room `room:{roomId}`，单进程内存房间表 |
| DO 休眠不占 CPU / 唤醒后恢复 | 断线即出房间；离线消息短期内存暂存，客户端重新 join 时一次拉取 |
| DO storage（SQLite 后端）持久化 | **零磁盘写入**：消息只在内存中继 + 离线暂存（每用户 ≤ 300 条 / 24h TTL / 惰性清理） |
| 免费额度：DO / Functions 每天 10 万请求 | 对主应用鉴权做缓存（allowed 5min / denied 60s）+ 并发去重，压低跨服务请求量 |

## 协议

### WebSocket 认证（io.use 中间件，fail-closed）

- 令牌优先级：`handshake.auth.token` > cookie `nebula_at`
- jose HS256 验签（算法白名单），要求 `typ === "access"`（refresh 令牌拒绝）
- claims：`{ sub, username, role, typ, iat, exp }`

### 客户端 → 服务端

| 事件 | 载荷 | 行为 |
| --- | --- | --- |
| `room:join` | `{ roomId }` | 先调主应用 `POST /api/internal/authorize`（5s 超时，失败重试 1 次）；allowed 才 `socket.join`，合并成员表，下发离线消息；denied → `forbidden`，主应用不可达 → `authz_unavailable`（均不加入房间） |
| `room:leave` | `{ roomId }` | 离开房间 |
| `message:send` | `{ id, roomId, text, createdAt }` | 校验（id/roomId ≤ 64 字符、text trim 非空 ≤ 4000、createdAt 有限数字）→ 必须已加入 → 限流（10s 内 12 条，超限丢弃，连续 3 次违规断开）→ 广播给房间其他 socket + 为离线成员入队 |
| `typing` | `{ roomId, isTyping }` | 每 socket 每 2 秒最多转发 1 次（超频静默丢弃），绝不持久化 |

### 服务端 → 客户端

| 事件 | 载荷 |
| --- | --- |
| `room:joined` | `{ roomId, queued: Message[] }`（离线消息取走即清空） |
| `message:new` | `{ id, roomId, senderId, senderName, text, createdAt }`（不含发送者自己的 socket，客户端本地乐观存储） |
| `typing` | `{ roomId, userId, username, isTyping }` |
| `error` | `{ code, message }`：`forbidden` / `authz_unavailable` / `invalid_message` / `not_joined` / `rate_limited` |
| `notify` | 由内部 HTTP 触发透传，如 `{ type: "rooms_updated" }` |

### HTTP 端点（与 socket.io 同一个 http server）

| 端点 | 说明 |
| --- | --- |
| `GET /health` | 200 纯文本 `ok` |
| `POST /internal/notify` | 校验 header `x-internal-key`（timingSafeEqual 恒定时间比较，长度不等直接 403）；body `{ userIds: string[], event: object }`，解析失败 400；对每个 userId 的全部在线 socket emit `notify`，返回 204 |

> 实现说明：engine.io 在 `path:"/"` 下会前缀接管所有 HTTP 请求，因此本服务在 attach
> 之后重排了 request 监听器：`/health` 与 `/internal/notify` 优先自行处理，其余请求
> 原样交回 engine.io，socket.io 行为不受影响（详见 index.ts 中的"关键接线"注释）。

## 安全红线

1. **消息正文绝不落盘**（本服务零磁盘写入）；唯一暂存是内存离线队列：每用户 ≤ 300 条（超出丢最旧）、24h TTL（读取时惰性清理）。
2. **日志绝不打印消息正文**，只含消息 id / 房间 id / 用户名 / 计数。
3. 端口硬编码 3001；`path` 固定 `"/"`；`maxHttpBufferSize` 100KB。
4. 一切鉴权路径 fail-closed：JWT 无效 / 非.access 令牌直接拒绝连接；房间鉴权 denied 或主应用不可达都不加入房间。
5. 主应用侧密钥比较用 `node:crypto` 的 `timingSafeEqual`，先判长度防抛异常。

## 主应用对接清单

1. 实现 `POST /api/internal/authorize`：校验 header `x-internal-key`，body `{ userId, roomId }`，返回 `{ allowed: boolean, members: { userId, username }[] }`（房间成员全量列表，用于离线投递）。
2. 房间/成员变更后调用 `POST http://127.0.0.1:3001/internal/notify`（服务端直连，带 `x-internal-key`），body `{ userIds, event: { type: "rooms_updated" } }`。
3. 前端连接：`io("/?XTransformPort=3001", { auth: { token } })`（或依赖 cookie `nebula_at`）。
4. JWT access 令牌需含 `{ sub, username, role, typ: "access" }`，HS256，密钥与本服务 `.env` 的 `AUTH_SECRET` 一致。

## 已知取舍（免费版降级）

- 离线队列仅内存态：中继服务重启即清空（客户端本地库才是消息持久层，中继只补"离线期间漏掉的消息"）。
- `roomMembersCache` / `authzCache` 为惰性过期（无后台定时器），长期不活跃的房间条目会驻留内存，规模受房间数约束，属可接受范围。
