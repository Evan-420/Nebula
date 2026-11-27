/**
 * ChatRoom —— NEBULA 实时消息中继的 Durable Object 参考实现
 * （SQLite 后端 + WebSocket Hibernation API，可作为 Workers/Pages Functions
 * 体系里直接使用的骨架。复制到 SvelteKit 工程 src/lib/server/chat-room.ts。）
 *
 * ---------------------------------------------------------------------------
 * 【为什么是 DO】
 * 沙箱里的实时中继是 mini-services/chat-relay（本机 socket.io，端口 3001）。
 * Cloudflare 免费版没有常驻进程，用 DO 模拟"每房间一个小中继"：
 * SvelteKit 端点用 env.CHAT_ROOM.idFromName(roomId) 取实例，同名 roomId
 * 永远落在同一实例上，天然形成房间广播域，等价于沙箱里"一个 chat-relay 进程"。
 *
 * 【免费额度要点（不绑卡的账）】
 * - DO 免费版：10 万请求/天，SQLite 后端（账号共享 5 GB 存储池）；
 * - 计量方式：每条"入站"WebSocket 消息计 1 次请求，出站广播不计；
 *   WebSocket 握手另计 1 次 Functions 请求；
 * - Hibernation API：socket 空闲时 DO 休眠，空闲时长不占用
 *   "时长（GB-秒）"配额——免费版能跑起来的关键，务必用
 *   ctx.acceptWebSocket(...) 而不是自己持有 socket 引用；
 * - 配额耗尽（资源超限、storage 报错等）时，向客户端 emit 可读的 error
 *   事件（见 webSocketMessage 的 catch 与 handleSend 的 storage catch），
 *   绝不静默失败。
 *
 * 【为什么这样是安全的】
 * 1) 双重门禁：升级完成前先验 JWT（jose，HS256 + env.AUTH_SECRET，
 *    typ 必须为 access），失败 401；再用 D1 参数化查询确认"该用户是该房间
 *    成员且未被禁用"，非成员 403——绝不让匿名或越权 socket 进入房间；
 * 2) 消息正文不写任何持久存储：绝不写 D1/KV/R2。唯一落盘是本 DO
 *    ctx.storage 里的离线暂存队列——这是规格明确允许的
 *    "DO 短期暂存 + 客户端拉取"（每用户 300 条上限、24h TTL、投递即删）；
 * 3) 每条消息做白名单式字段校验 + 每 socket 速率限制（10 秒 12 条）+
 *    typing 节流（2 秒 1 条），防滥用、防刷爆免费配额；
 * 4) 内部通知接口 /notify 用 x-internal-key 与 env.INTERNAL_KEY 的
 *    恒定时间比较，防时序侧信道。
 *
 * 【依赖与类型】
 * - 运行时依赖：jose（纯 WebCrypto，Workers 原生可用）；
 * - 开发依赖：@cloudflare/workers-types（tsconfig 的 types 里加入）；
 * - DurableObject 基类来自运行时内置模块 cloudflare:workers。
 *
 * 【放置与接线】见 cloudflare/wrangler.toml 的"重要说明 1"与 DEPLOY.md 步骤 0。
 *
 * 【消息信封】双向均为 JSON 文本帧：{ "event": <事件名>, "data": <载荷对象> }
 * 事件协议（与客户端及沙箱实现保持一致）：
 *   客户端 → 服务端：
 *     room:join   { roomId }
 *     room:leave  { roomId }
 *     message:send { id, roomId, text, createdAt }
 *     typing      { roomId, isTyping }
 *   服务端 → 客户端：
 *     room:joined { roomId, queued }                      // queued = 暂存消息数组
 *     message:new { id, roomId, senderId, senderName, text, createdAt }
 *     typing      { roomId, userId, username, isTyping }
 *     notify      { type: "rooms_updated" }
 *     error       { code, message }
 */

import { DurableObject } from 'cloudflare:workers'
import { jwtVerify } from 'jose'

/** wrangler.toml 注入的绑定与密钥 */
export interface Env {
  /** JWT HS256 签名密钥（npx wrangler pages secret put AUTH_SECRET） */
  AUTH_SECRET: string
  /** D1：账户与房间元数据（users / rooms / room_members） */
  DB: D1Database
  /** POST /notify 的内部密钥（可选；未配置时 /notify 一律 404，通道关闭） */
  INTERNAL_KEY?: string
}

// ---------------------------------------------------------------------------
// 常量（集中放一处，便于按需调整）
// ---------------------------------------------------------------------------
const RATE_WINDOW_MS = 10_000 // 速率限制窗口：10 秒
const RATE_MAX_MESSAGES = 12 // 窗口内每 socket 最多 12 条消息
const TYPING_THROTTLE_MS = 2_000 // typing 事件节流：每 socket 每 2 秒至多转发 1 次
const MAX_TEXT_LENGTH = 4_000 // 单条消息正文字符上限（字段校验）
const MAX_ID_LENGTH = 64 // 客户端消息 id 长度上限
const QUEUE_MAX_PER_USER = 300 // 离线暂存：每用户最多 300 条
const QUEUE_TTL_MS = 24 * 60 * 60 * 1000 // 离线暂存：24 小时过期
const MEMBERS_CACHE_MS = 60_000 // 房间成员列表缓存 60 秒（只用于判离线；进房校验永远实时查 D1）

/** 随 socket 序列化的元数据（Hibernation 唤醒后仍在；单条上限约 2 KB） */
interface SocketMeta {
  userId: string
  username: string
  /** room:join 后 true；room:leave 后 false（tag 不可变，用标记位代替摘除，见 fetch 内权衡说明） */
  active: boolean
  /** 速率限制计数（存 attachment 而不是内存：休眠唤醒后计数不丢） */
  rateCount: number
  rateWindowStart: number
}

/** 离线暂存的消息（shape 与 message:new 一致，另加过期时间） */
interface QueuedMessage {
  id: string
  roomId: string
  senderId: string
  senderName: string
  text: string
  createdAt: string
  /** 服务器写入时间 + 24h，到期由闹钟/读写过滤清理 */
  expiresAt: number
}

const DEFAULT_META: SocketMeta = {
  userId: '',
  username: '',
  active: false,
  rateCount: 0,
  rateWindowStart: 0,
}

// ---------------------------------------------------------------------------
// 小工具函数
// ---------------------------------------------------------------------------

/** 向单个 socket 发送事件（send 失败只吞掉：socket 可能正在关闭，close 回调会做清理） */
function emit(ws: WebSocket, event: string, data: unknown): void {
  try {
    ws.send(JSON.stringify({ event, data }))
  } catch {
    /* 已在关闭途中，无需处理 */
  }
}

/** 统一的 JSON 错误响应（HTTP 阶段用；WebSocket 阶段用 emit(ws, 'error', ...)） */
function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * 恒定时间字符串比较。
 * 为什么不用 ===：普通比较在第一个不同的字节就返回，攻击者可借响应时间
 * 逐字节猜出密钥前缀。这里先把两个串编码为字节，再逐位 XOR 累加，
 * 长度不同也把比对跑满，任何分支都不提前退出。
 * （nodejs_compat 下也可改用 node:crypto 的 timingSafeEqual，此处为零依赖实现。）
 */
function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ba = enc.encode(a)
  const bb = enc.encode(b)
  const n = Math.max(ba.length, bb.length)
  let diff = ba.length ^ bb.length
  for (let i = 0; i < n; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0)
  }
  return diff === 0
}

/** 从 Cookie 头取指定名字的值（不引入 cookie 解析依赖；解码百分号转义） */
function readCookie(header: string | null, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return part.slice(idx + 1).trim()
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// ChatRoom Durable Object
// ---------------------------------------------------------------------------

export class ChatRoom extends DurableObject<Env> {
  /** 本实例对应的房间（idFromName(roomId) 保证一实例一房间），首个请求进入时确定 */
  private roomId: string | null = null

  /**
   * typing 节流用的内存表（socket → 上次转发时间戳）。
   * 休眠唤醒后清空是可接受的：typing 是瞬时状态，最坏情况多转发一条，
   * 不影响正确性；若要跨休眠保持，可挪进 attachment（见 SocketMeta 注释）。
   */
  private lastTypingAt = new Map<WebSocket, number>()

  /**
   * 房间成员 userId 列表缓存（TTL 60 秒）。
   * 只用于"谁是离线成员、需要暂存"的判断；连接时的成员资格校验
   * 永远实时查 D1，不受此缓存影响，因此成员被移除后最多 60 秒内
   * 不再为其暂存新消息，但绝不可能再建立新连接。
   */
  private membersCache: { ids: string[]; at: number } | null = null

  /**
   * 入口 1：WebSocket 升级。
   * 说明：Workers 运行时里 DO 的 fetch 只接收一个 request 参数，env 通过
   * 构造函数注入（即任务描述中的 fetch(request, env) 里的 env）。
   * SvelteKit 端点（src/routes/ws/[roomId]/+server.ts）把浏览器的升级请求
   * 重写为 https://chat-room/<roomId> 后原样转发进来（Cookie 头随请求保留）。
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    // 约定路径：/<roomId>（升级）或 /<roomId>/notify（内部通知）
    const segments = url.pathname.split('/').filter(Boolean)
    const roomId = segments[0] ?? ''

    if (!roomId) return jsonError(404, 'not_found', '缺少 roomId')

    // 额外路由：POST /<roomId>/notify（仅内部密钥可调，见 handleNotify）
    if (segments[1] === 'notify') {
      if (request.method !== 'POST') {
        return jsonError(405, 'method_not_allowed', 'notify 仅接受 POST')
      }
      return this.handleNotify(request)
    }
    if (request.method !== 'GET') {
      return jsonError(405, 'method_not_allowed', '仅接受 GET（WebSocket 升级）')
    }

    this.roomId = roomId

    // ---- 第 1 道门：JWT（Cookie nebula_at 优先，其次 Authorization: Bearer）----
    const authHeader = request.headers.get('authorization')
    const token =
      readCookie(request.headers.get('cookie'), 'nebula_at') ??
      (authHeader && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : null)
    if (!token) return jsonError(401, 'unauthorized', '缺少访问令牌')

    let payload: Record<string, unknown>
    try {
      // jose 是纯 WebCrypto 实现，Workers 原生可用。
      // algorithms 白名单只放 HS256：拒绝算法混淆（例如拿 RS256 公钥当
      // HMAC 密钥的经典漏洞——算法不固定时验签可被伪造绕过）。
      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(this.env.AUTH_SECRET),
        { algorithms: ['HS256'] },
      )
      // typ 必须为 access：拒绝用刷新令牌（typ=refresh）建立消息连接。
      // 兼容签发端把 typ 放在 payload 或 protected header 的两种写法。
      const typ = (verified.payload.typ ?? verified.protectedHeader.typ) as
        | string
        | undefined
      if (typ !== 'access') return jsonError(401, 'unauthorized', '令牌类型错误')
      payload = verified.payload as Record<string, unknown>
    } catch {
      // 签名错误/过期/格式损坏一律同样的 401，不区分原因，避免给攻击者探针信息
      return jsonError(401, 'unauthorized', '令牌无效或已过期')
    }

    const userId = typeof payload.sub === 'string' ? payload.sub : ''
    const username = typeof payload.username === 'string' ? payload.username : ''
    if (!userId) return jsonError(401, 'unauthorized', '令牌缺少用户标识')

    // ---- 第 2 道门：房间成员资格（D1 参数化查询，绝不拼接 SQL）----
    const member = await this.env.DB.prepare(
      'SELECT 1 FROM room_members rm JOIN users u ON u.id = rm.user_id ' +
        'WHERE rm.room_id = ?1 AND rm.user_id = ?2 AND u.disabled = 0 LIMIT 1',
    )
      .bind(roomId, userId)
      .first()
    if (!member) return jsonError(403, 'forbidden', '你不是该房间成员')

    // ---- 升级 WebSocket 并进入 Hibernation 模式 ----
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)

    // 【socket 与房间的关联：两种方案二选一，本实现选 tag 方案】
    // A. accept 时打两个 tag ["user:<id>", "room:<id>"]（本实现）：
    //    tag 随 socket 一起序列化，休眠唤醒后 getWebSockets(tag) 照常可用，
    //    广播零存储读写、零清理成本。代价：tag 一旦 accept 就不可变，
    //    一个 socket 只能绑一个房间——本项目"每房间一个 DO、每连接一个房间"
    //    的模型下恰好够用；"离开房间"用 attachment.active 标记位代替摘除。
    // B. ctx.storage 记 socketId→roomId 映射：支持一连接多房间/动态换房，
    //    但每次进出房多 1 次存储写，webSocketClose 里必须清理映射，休眠后
    //    还得兜底防孤儿数据。对本项目是纯开销，故不采用。
    this.ctx.acceptWebSocket(server, ['user:' + userId, 'room:' + roomId])

    // 附加元数据（随 socket 序列化，休眠后仍在；单条约 2 KB 上限，够用）
    this.ctx.serializeAttachment(server, {
      userId,
      username,
      active: false, // 等 room:join 握手后才激活
      rateCount: 0,
      rateWindowStart: 0,
    } satisfies SocketMeta)

    // 把 101 + 客户端半边交还运行时完成升级；此后消息走 webSocketMessage 回调
    return new Response(null, { status: 101, webSocket: client })
  }

  /**
   * 入口 2：POST /<roomId>/notify —— Pages Functions 在房间元数据变化后
   * （建房/改成员）调用，让正在本房间的某个用户刷新房间列表。
   * 仅允许持有 x-internal-key 的内部调用方访问。
   */
  private async handleNotify(request: Request): Promise<Response> {
    const key = this.env.INTERNAL_KEY
    // 未配置密钥时直接 404：既关闭通道，又不暴露"该接口存在"
    if (!key) return jsonError(404, 'not_found', '通知通道未开放')
    const provided = request.headers.get('x-internal-key') ?? ''
    if (!timingSafeEqualStr(provided, key)) {
      return jsonError(401, 'unauthorized', '内部密钥错误')
    }

    let body: { userId?: unknown; type?: unknown }
    try {
      body = await request.json()
    } catch {
      return jsonError(400, 'invalid_payload', '请求体必须是 JSON')
    }
    const userId = typeof body.userId === 'string' ? body.userId : ''
    if (!userId) return jsonError(400, 'invalid_payload', '缺少 userId')
    const type = typeof body.type === 'string' ? body.type : 'rooms_updated'

    // 只通知本 DO（本房间）里该用户的 socket；用户若也在其他房间，
    // 由调用方对相应房间的 DO 重复调用（调用方掌握房间 id）。
    for (const ws of this.ctx.getWebSockets('user:' + userId)) {
      emit(ws, 'notify', { type }) // 客户端约定：notify { type: "rooms_updated" } → 重新拉取房间列表
    }
    return new Response(null, { status: 204 })
  }

  // -------------------------------------------------------------------------
  // Hibernation 回调：每条入站消息计 1 次 DO 请求（免费额度 10 万/天）
  // -------------------------------------------------------------------------

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      emit(ws, 'error', { code: 'invalid_payload', message: '仅支持文本帧（JSON）' })
      return
    }
    let parsed: { event?: unknown; data?: unknown }
    try {
      parsed = JSON.parse(message)
    } catch {
      emit(ws, 'error', { code: 'invalid_payload', message: '消息必须是合法 JSON' })
      return
    }
    const event = typeof parsed.event === 'string' ? parsed.event : ''
    const data = (parsed.data ?? {}) as Record<string, unknown>

    try {
      switch (event) {
        case 'room:join':
          await this.handleJoin(ws, data)
          return
        case 'room:leave':
          await this.handleLeave(ws, data)
          return
        case 'message:send':
          await this.handleSend(ws, data)
          return
        case 'typing':
          this.handleTyping(ws, data)
          return
        default:
          emit(ws, 'error', { code: 'unknown_event', message: `未知事件：${event}` })
      }
    } catch (err) {
      // 兜底：任何未预期异常都不能静默，更不能把堆栈透传给客户端。
      // 配额/资源类错误（storage 超限、资源耗尽等）映射成可读提示，
      // 让前端能告诉用户"稍后再试"而不是表现为掉线。
      const raw = err instanceof Error ? err.message : String(err)
      const quota = /exceed|exhaust|limit|quota|resource|storage/i.test(raw)
      emit(ws, 'error', {
        code: quota ? 'quota_exceeded' : 'internal_error',
        message: quota
          ? '服务资源额度暂时不可用，请稍后再试'
          : '服务器内部错误，请稍后再试',
      })
    }
  }

  /** 连接关闭：清理内存节流表。tag 由运行时自动回收，无需删任何存储（选 tag 方案的收益之一） */
  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    this.lastTypingAt.delete(ws)
  }

  /** 连接出错：与关闭同样清理；异常不向外抛，避免刷爆日志 */
  async webSocketError(ws: WebSocket, _err: unknown): Promise<void> {
    this.lastTypingAt.delete(ws)
    try {
      ws.close(1011, 'connection error')
    } catch {
      /* 可能已关闭 */
    }
  }

  // -------------------------------------------------------------------------
  // 事件处理
  // -------------------------------------------------------------------------

  /** room:join { roomId }：激活 socket 并投递离线暂存队列（投递即删） */
  private async handleJoin(ws: WebSocket, data: Record<string, unknown>): Promise<void> {
    const roomId = this.requireRoom(ws, data)
    if (!roomId) return
    const meta = this.meta(ws)

    meta.active = true
    this.ctx.serializeAttachment(ws, meta)

    // 取该用户的暂存队列：过滤过期 → 通过 room:joined 一次性带回 → 删除。
    // 这是规格明确允许的"DO 短期暂存 + 客户端拉取"路径，绝不写 D1/KV/R2。
    const key = 'q:' + meta.userId
    let queued: Array<Omit<QueuedMessage, 'expiresAt'>> = []
    try {
      const stored = (await this.ctx.storage.get<QueuedMessage[]>(key)) ?? []
      const now = Date.now()
      const alive = stored.filter((m) => m.expiresAt > now)
      queued = alive.map(({ expiresAt: _drop, ...rest }) => rest)
      if (stored.length > 0) await this.ctx.storage.delete(key) // 投递即删
    } catch {
      // 队列读不出来不应挡住入房：照常回 joined，只是 queued 为空
      emit(ws, 'error', {
        code: 'storage_unavailable',
        message: '离线消息暂不可用，实时消息不受影响',
      })
    }
    emit(ws, 'room:joined', { roomId, queued })
  }

  /**
   * room:leave { roomId }：tag 不可变（见 fetch 内权衡说明），因此"离开"
   * 的实现是把 attachment.active 置 false——之后本房间的广播都会跳过它。
   * 客户端随后可以：直接 close() 断开；或再次 room:join 重新激活。
   */
  private async handleLeave(ws: WebSocket, data: Record<string, unknown>): Promise<void> {
    const roomId = this.requireRoom(ws, data)
    if (!roomId) return
    const meta = this.meta(ws)
    meta.active = false
    this.ctx.serializeAttachment(ws, meta)
    this.lastTypingAt.delete(ws)
  }

  /**
   * message:send { id, roomId, text, createdAt }：
   * 字段校验 → 速率限制 → 向房间其他成员广播 message:new。
   * 【消息正文不写任何持久存储】——绝不写 D1/KV/R2；
   * 唯一落盘是离线成员的 DO 暂存队列（见方法末尾，规格允许）。
   */
  private async handleSend(ws: WebSocket, data: Record<string, unknown>): Promise<void> {
    const roomId = this.requireRoom(ws, data)
    if (!roomId) return
    const meta = this.meta(ws)
    if (!meta.active) {
      emit(ws, 'error', { code: 'not_joined', message: '请先发送 room:join 加入房间' })
      return
    }

    // ---- 字段校验（白名单式：只认这 4 个字段，类型与长度受限，多余字段忽略）----
    const id = typeof data.id === 'string' ? data.id : ''
    const text = typeof data.text === 'string' ? data.text : ''
    const createdAt = typeof data.createdAt === 'string' ? data.createdAt : ''
    if (!id || id.length > MAX_ID_LENGTH || !text.trim() || text.length > MAX_TEXT_LENGTH || !createdAt) {
      emit(ws, 'error', {
        code: 'invalid_payload',
        message: `消息字段不合法（text 非空且不超过 ${MAX_TEXT_LENGTH} 字符，id 不超过 ${MAX_ID_LENGTH} 字符）`,
      })
      return
    }

    // ---- 每 socket 速率限制：10 秒 12 条 ----
    // 计数存在 socket attachment 里：休眠唤醒后计数仍在，限流不被重置绕过
    const now = Date.now()
    if (now - meta.rateWindowStart > RATE_WINDOW_MS) {
      meta.rateWindowStart = now
      meta.rateCount = 0
    }
    if (meta.rateCount >= RATE_MAX_MESSAGES) {
      emit(ws, 'error', { code: 'rate_limited', message: '发送太频繁，请稍后再试' })
      return
    }
    meta.rateCount += 1
    this.ctx.serializeAttachment(ws, meta)

    // ---- 广播给房间其他成员 ----
    // 不回发给发送者：本地优先架构下，发送方浏览器里已有本地回显与加密存储
    const envelope = {
      id,
      roomId,
      senderId: meta.userId,
      senderName: meta.username,
      text,
      createdAt,
    }
    const onlineUserIds = new Set<string>([meta.userId])
    for (const peer of this.ctx.getWebSockets('room:' + roomId)) {
      if (peer === ws) continue
      const peerMeta = this.meta(peer)
      if (!peerMeta.active) continue
      onlineUserIds.add(peerMeta.userId)
      emit(peer, 'message:new', envelope)
    }

    // ---- 离线成员：写入 DO 暂存队列（每用户 300 条上限、24h TTL、投递即删）----
    try {
      const members = await this.getRoomMembers(roomId)
      const offline = members.filter((uid) => uid !== meta.userId && !onlineUserIds.has(uid))
      if (offline.length > 0) {
        const expiresAt = now + QUEUE_TTL_MS
        for (const uid of offline) {
          const key = 'q:' + uid
          const list = ((await this.ctx.storage.get<QueuedMessage[]>(key)) ?? [])
            .filter((m) => m.expiresAt > now) // 写入时顺手清掉过期项
            .concat({ ...envelope, expiresAt })
            .slice(-QUEUE_MAX_PER_USER) // 每用户上限 300 条，超出丢最旧
          await this.ctx.storage.put(key, list)
        }
        // 兜底闹钟：即使该用户再也没上线，过期队列也会被定时清理
        await this.ensureAlarm(now + QUEUE_TTL_MS)
      }
    } catch {
      // 暂存失败不影响实时投递（上面的广播已经完成），只是离线者拿不到补发；
      // 同样不能静默：告知发送方，便于前端提示
      emit(ws, 'error', {
        code: 'storage_unavailable',
        message: '离线暂存暂时不可用（实时消息不受影响）',
      })
    }
  }

  /** typing { roomId, isTyping }：节流后向其他人广播 typing { roomId, userId, username, isTyping } */
  private handleTyping(ws: WebSocket, data: Record<string, unknown>): void {
    const roomId = this.requireRoom(ws, data)
    if (!roomId) return
    const isTyping = data.isTyping === true
    const meta = this.meta(ws)
    if (!meta.active) return

    // 节流：isTyping=true 每 2 秒至多转发 1 次；isTyping=false（停止输入）
    // 不节流、立刻转发，否则别人界面上的"正在输入"状态会挂住不消失
    const now = Date.now()
    if (isTyping) {
      const last = this.lastTypingAt.get(ws) ?? 0
      if (now - last < TYPING_THROTTLE_MS) return
      this.lastTypingAt.set(ws, now)
    } else {
      this.lastTypingAt.delete(ws)
    }

    for (const peer of this.ctx.getWebSockets('room:' + roomId)) {
      if (peer === ws) continue
      const peerMeta = this.meta(peer)
      if (!peerMeta.active) continue
      emit(peer, 'typing', {
        roomId,
        userId: meta.userId,
        username: meta.username,
        isTyping,
      })
    }
  }

  // -------------------------------------------------------------------------
  // 兜底闹钟：清理过期的离线暂存队列
  // -------------------------------------------------------------------------

  /**
   * DO storage 没有 per-key TTL，靠三重机制保证 24h TTL 生效：
   * 写入时过滤 + 读取时过滤 + 定时闹钟兜底（即使该用户再也没上线，
   * 存储也不会无限堆积，保护免费版存储配额）。
   */
  async alarm(): Promise<void> {
    const now = Date.now()
    let nextExpiry: number | null = null
    const entries = await this.ctx.storage.list<QueuedMessage[]>({ prefix: 'q:' })
    for (const [key, list] of entries) {
      const alive = list.filter((m) => m.expiresAt > now)
      if (alive.length === 0) {
        await this.ctx.storage.delete(key)
      } else if (alive.length !== list.length) {
        await this.ctx.storage.put(key, alive)
      }
      for (const m of alive) {
        nextExpiry = nextExpiry === null ? m.expiresAt : Math.min(nextExpiry, m.expiresAt)
      }
    }
    if (nextExpiry !== null) await this.ctx.storage.setAlarm(nextExpiry)
  }

  /** 保证存在一个不晚于 at 的闹钟（已有更早的闹钟则不动） */
  private async ensureAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm()
    if (current === null || at < current) await this.ctx.storage.setAlarm(at)
  }

  // -------------------------------------------------------------------------
  // 内部辅助
  // -------------------------------------------------------------------------

  /** 校验 data.roomId 与本 DO 房间一致（防跨房间串扰）；失败时已回 error 并返回 null */
  private requireRoom(ws: WebSocket, data: Record<string, unknown>): string | null {
    const roomId = typeof data.roomId === 'string' ? data.roomId : ''
    if (!roomId || roomId !== this.roomId) {
      emit(ws, 'error', { code: 'room_mismatch', message: 'roomId 与当前连接的房间不一致' })
      return null
    }
    return roomId
  }

  /** 读取 socket 附件元数据（未设置/损坏时回退缺省值，纯防御） */
  private meta(ws: WebSocket): SocketMeta {
    try {
      const m = this.ctx.deserializeAttachment(ws) as Partial<SocketMeta> | null
      if (m && typeof m.userId === 'string') {
        return { ...DEFAULT_META, ...m }
      }
    } catch {
      /* 从未 serialize 过：走缺省值 */
    }
    return { ...DEFAULT_META }
  }

  /** 房间全部成员 userId（60 秒缓存；仅用于判断谁离线需要暂存） */
  private async getRoomMembers(roomId: string): Promise<string[]> {
    if (this.membersCache && Date.now() - this.membersCache.at < MEMBERS_CACHE_MS) {
      return this.membersCache.ids
    }
    const result = await this.env.DB.prepare(
      'SELECT user_id AS uid FROM room_members WHERE room_id = ?1',
    )
      .bind(roomId)
      .all<{ uid: string }>()
    const ids = (result.results ?? []).map((r) => r.uid)
    this.membersCache = { ids, at: Date.now() }
    return ids
  }
}
