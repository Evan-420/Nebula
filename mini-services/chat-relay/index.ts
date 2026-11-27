/**
 * chat-relay —— NEBULA 房间消息中继服务（免费版 Durable Object 替身）
 *
 * 架构对应关系（Cloudflare 版 → 本服务）：
 * - Cloudflare 版：每个房间一个 Durable Object（CHAT_ROOM 绑定，idFromName(roomId)
 *   天然形成房间广播域），DO 内用 WebSocket Hibernation API 收发消息。
 * - 本服务：单个 socket.io 进程承载全部房间，`io.sockets.adapter.rooms` 即房间表，
 *   `room:{roomId}` 即广播域。
 * - DO 的"休眠不占 CPU、唤醒后恢复状态"在这里降级为：断线即出房间（无任何心跳保号），
 *   消息为离线成员做短期内存暂存，客户端重新 join 时一次性拉走（见 offlineQueue）。
 * - 免费额度设计（DO/Workers 免费版每天 10 万请求）：
 *   1) 消息只走内存中继，本服务零磁盘写入；
 *   2) 对主应用的成员鉴权做缓存（allowed 5min / denied 60s）+ 并发去重，
 *      尽量压低跨服务请求量；
 *   3) 离线暂存每用户至多 300 条、24h TTL、读取时惰性清理，避免定时器与全表扫描开销。
 *
 * 安全红线（不可违反）：
 * - 端口硬编码 3001；socket.io path 固定 "/"（Caddy 网关按 ?XTransformPort=3001 转发）；
 * - 消息正文绝不写磁盘、绝不进日志（日志只含消息 id / 房间 id / 用户名 / 计数）；
 * - 认证或房间鉴权失败一律 fail-closed（鉴权服务不可达 = 不可加入）。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { Server, type DefaultEventsMap } from "socket.io";
import { jwtVerify } from "jose";

/* ========================= 硬性配置 ========================= */

/** 端口硬编码，不读 PORT 环境变量（网关按 XTransformPort=3001 转发） */
const PORT = 3001;

/**
 * 密钥加载：优先环境变量（生产）；否则按候选顺序找密钥文件。
 * 不用 .env 文件：沙箱平台在会话恢复时会重置/删除 .env* 文件，keys.json 不受影响。
 *
 * 候选文件（为什么有两个）：
 * 1. ./keys.json —— 沙箱 dev：源码目录 mini-services/chat-relay/keys.json（与本文件同目录）。
 * 2. ../next-service-dist/config/nebula-keys.json —— 发布包布局：本服务被平台构建脚本
 *    编译为 mini-services-dist/mini-service-chat-relay.js，源目录的 keys.json 不会随包
 *    分发；而主应用的密钥文件会被 Next standalone 构建追踪进 next-service-dist/config/，
 *    与本服务同根部署，直接复用（两文件的 AUTH_SECRET / INTERNAL_KEY 保持同值）。
 */
const KEY_FILE_CANDIDATES: URL[] = [
  new URL("./keys.json", import.meta.url),
  new URL("../next-service-dist/config/nebula-keys.json", import.meta.url),
];

function loadKeys(): { AUTH_SECRET: string; INTERNAL_KEY: string; APP_ORIGIN_URL: string } {
  const file: Record<string, string> = {};
  for (const candidate of KEY_FILE_CANDIDATES) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        // 先找到的候选优先；已拿到的键不被后续候选覆盖
        if (typeof value === "string" && file[key] === undefined) file[key] = value;
      }
    } catch {
      /* 候选缺失或不可解析时跳过，继续尝试下一个 */
    }
  }
  return {
    AUTH_SECRET: process.env.AUTH_SECRET || file.AUTH_SECRET || "",
    INTERNAL_KEY: process.env.INTERNAL_KEY || file.INTERNAL_KEY || "",
    APP_ORIGIN_URL: (process.env.APP_ORIGIN_URL || file.APP_ORIGIN_URL || "http://127.0.0.1:3000").replace(/\/+$/, ""),
  };
}

const { AUTH_SECRET, INTERNAL_KEY, APP_ORIGIN_URL } = loadKeys();

if (!AUTH_SECRET || !INTERNAL_KEY) {
  // fail-fast：密钥缺失说明配置有误，宁可拒绝启动
  console.error("[chat-relay] 缺少 AUTH_SECRET / INTERNAL_KEY（keys.json 或环境变量），拒绝启动");
  process.exit(1);
}

/* ========================= 限额常量 ========================= */

const OFFLINE_QUEUE_MAX_PER_USER = 300;               // 离线队列：每用户上限（超出丢最旧）
const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;     // 队列条目 24h 过期（读取时惰性清理）

const AUTHZ_ALLOWED_TTL_MS = 5 * 60 * 1000;           // 鉴权缓存：allowed 5 分钟
const AUTHZ_DENIED_TTL_MS = 60 * 1000;                //             denied 60 秒

const RATE_LIMIT_WINDOW_MS = 10_000;                  // 发消息滑动窗口：10 秒
const RATE_LIMIT_MAX = 12;                            // 窗口内最多 12 条（按 user_id 主限流）
const RATE_LIMIT_IP_MAX = 60;                         // IP 兜底限流：同 IP 窗口内最多 60 条
                                                     // （对应生产版 Workers Rate Limiting API：
                                                     //   主绑定 key=user_id，兜底绑定 key=IP）
const RATE_LIMIT_BAN_STRIKES = 3;                     // 连续 3 次违规 → 强制断开

const RECALL_WINDOW_MS = 3 * 60 * 1000;               // 撤回窗口：发送后 3 分钟内
const RECALL_CLOCK_SKEW_MS = 60 * 1000;               // 客户端时钟偏移容忍

const TYPING_MIN_INTERVAL_MS = 2_000;                 // typing：每 socket 每 2 秒最多转发 1 次

const AUTHORIZE_TIMEOUT_MS = 5_000;                   // 调主应用鉴权：单次超时 5 秒
const AUTHORIZE_MAX_ATTEMPTS = 2;                     // 失败重试 1 次（共 2 次）

const MAX_ID_LEN = 64;                                // 消息 id / roomId 最大长度
const MAX_TEXT_LEN = 4000;                            // 消息正文最大长度
const HTTP_BODY_LIMIT_BYTES = 100_000;                // HTTP body 上限（与 maxHttpBufferSize 对齐）

/* ========================= 类型定义 ========================= */

interface AuthUser {
  userId: string;
  username: string;
  role: string;
}

interface RoomMember {
  userId: string;
  username: string;
}

/** 聊天消息：内存中继的唯一载荷，绝不落盘、绝不进日志 */
interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: number;
}

/** 撤回通知：不携带正文，仅凭 id 定位各端本地消息；at = 撤回发起时刻 */
interface RecallNotice {
  id: string;
  roomId: string;
  byUserId: string;
  byUsername: string;
  at: number;
}

/** 离线队列信封：普通消息与撤回通知共用一个队列 */
type QueuedEvent =
  | { k: "msg"; message: ChatMessage }
  | ({ k: "recall" } & RecallNotice);

interface RelayErrorPayload {
  code: string;
  message: string;
}

/** message:send 的 ack 回执（客户端据此标记 已送达/失败） */
interface SendAck {
  ok: boolean;
  code?: string;
  message?: string;
}

/** 事件协议：客户端 → 服务端（载荷仍需运行时校验，类型仅作约束） */
interface ClientToServerEvents {
  "room:join": (payload: { roomId: string }) => void;
  "room:leave": (payload: { roomId: string }) => void;
  "message:send": (
    payload: { id: string; roomId: string; text: string; createdAt: number },
    ack?: (r: SendAck) => void,
  ) => void;
  "message:recall": (
    payload: { id: string; roomId: string; createdAt?: number },
    ack?: (r: SendAck) => void,
  ) => void;
  typing: (payload: { roomId: string; isTyping: boolean }) => void;
}

/** 事件协议：服务端 → 客户端 */
interface ServerToClientEvents {
  "room:joined": (payload: { roomId: string; queued: QueuedEvent[] }) => void;
  "message:new": (message: ChatMessage) => void;
  "message:recalled": (notice: RecallNotice) => void;
  typing: (payload: { roomId: string; userId: string; username: string; isTyping: boolean }) => void;
  error: (err: RelayErrorPayload) => void;
  notify: (event: Record<string, unknown>) => void;
}

/** 挂在 socket.data 上的每连接状态 */
interface SocketData {
  user: AuthUser;
  lastTypingAt: number;     // 上次转发 typing 的时刻
  lastRecallAt: number;     // 上次转发撤回的时刻（防滥用单独节流）
  ip: string;              // 客户端 IP（限流兜底维度）
}

/* ================= 运行时状态（全部内存态，重启即清空） ================= */

/** socketId → userId（连接登记表） */
const socketUser = new Map<string, string>();
/** userId → 在线 socketId 集合（同一用户允许多端登录） */
const userSockets = new Map<string, Set<string>>();
/** roomId → (userId → member)：房间成员表（来自主应用鉴权响应，按 userId 合并式更新） */
const roomMembersCache = new Map<string, Map<string, RoomMember>>();
/**
 * 离线队列：userId → roomId →（事件 + 入队时间戳）[]。
 * 唯一允许的消息暂存（内存）；对应 DO 版的"短期暂存 + 客户端重连拉取"免费版降级方案。
 * 信封 QueuedEvent 同时承载普通消息与撤回通知（保证离线期间的撤回也能追上）。
 */
const offlineQueue = new Map<string, Map<string, Array<{ ev: QueuedEvent; ts: number }>>>();
/** 房间成员鉴权结果缓存 */
const authzCache = new Map<string, { allowed: boolean; members: RoomMember[]; expiresAt: number }>();
/** 进行中的鉴权请求（同 key 并发去重，防止重复打主应用） */
const authzInflight = new Map<string, Promise<AuthzOutcome>>();

/* —— 发消息限流（按 user_id 主限流 + IP 兜底，滑动窗口内存实现） —— */
/** userId → 窗口内成功发送时间戳 */
const userSendLog = new Map<string, number[]>();
/** userId → 连续限流违规次数（成功发送即清零） */
const userViolations = new Map<string, number>();
/** ip → 窗口内成功发送时间戳（多账号同 IP 聚合兜底） */
const ipSendLog = new Map<string, number[]>();

function slidingWindow(log: Map<string, number[]>, key: string, now: number): number[] {
  const kept = (log.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  log.set(key, kept);
  return kept;
}

/** 取客户端 IP：网关注入的 X-Forwarded-For 优先，无则回退 socket 地址 */
function socketIp(handshake: { headers: Record<string, string | string[] | undefined>; address?: string }): string {
  const xff = handshake.headers["x-forwarded-for"];
  const first = Array.isArray(xff) ? xff[0] : xff;
  if (typeof first === "string" && first.length > 0) return first.split(",")[0].trim();
  return handshake.address ?? "unknown";
}

/* ========================= HTTP 服务与 socket.io ========================= */

const httpServer = createServer();

const io = new Server<ClientToServerEvents, ServerToClientEvents, DefaultEventsMap, SocketData>(httpServer, {
  // Caddy 网关按查询参数 XTransformPort 转发，路径必须是 "/"
  path: "/",
  cors: { origin: true },
  pingTimeout: 60000,
  pingInterval: 25000,
  maxHttpBufferSize: 100000, // 单包上限 100KB，防大包滥用
  connectTimeout: 10000,
  serveClient: false, // 不托管客户端脚本
});

/**
 * 关键接线：engine.io 的 attach 用「前缀匹配」拦截请求（path === req.url.slice(0, path.length)），
 * 在 path:"/" 下它会接管【全部】HTTP 请求。因此这里重排 request 监听器：
 * 先命中本服务的两个内部端点（/health、/internal/notify），其余原样交回 engine.io
 * 的包装监听器——socket.io 的行为完全不受影响。
 */
const engineRequestListeners = httpServer.listeners("request").slice(0);
httpServer.removeAllListeners("request");
httpServer.on("request", (req: IncomingMessage, res: ServerResponse) => {
  const pathname = (req.url ?? "/").split("?")[0];
  if (pathname === "/health" || pathname === "/internal/notify") {
    handleHttpRequest(req, res).catch((err: unknown) => {
      console.error("[chat-relay] HTTP 处理异常:", err instanceof Error ? err.message : String(err));
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          res.end("internal error");
        } catch {
          /* 连接已被客户端断开时忽略 */
        }
      }
    });
    return;
  }
  for (const listener of engineRequestListeners) {
    listener.call(httpServer, req, res);
  }
});

/* ========================= WebSocket 认证（io.use） ========================= */

/**
 * 取访问令牌，优先级：handshake.auth.token > cookie 中的 nebula_at。
 * 两个通道都覆盖：浏览器端显式传 auth.token，或依赖主应用种下的同源 cookie。
 */
function extractToken(auth: unknown, cookieHeader: string | undefined): string | null {
  if (typeof auth === "object" && auth !== null) {
    const token = (auth as Record<string, unknown>).token;
    if (typeof token === "string" && token.length > 0) return token;
  }
  if (typeof cookieHeader === "string") {
    for (const part of cookieHeader.split(";")) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() === "nebula_at") {
        const value = part.slice(eq + 1).trim();
        if (value.length > 0) return value;
      }
    }
  }
  return null;
}

io.use(async (socket, next) => {
  try {
    const token = extractToken(socket.handshake.auth, socket.request.headers.cookie);
    if (!token) return next(new Error("unauthorized"));

    // HS256 验签；算法白名单防 alg 混淆攻击（与主应用 /api/auth 一套密钥）
    const { payload } = await jwtVerify(token, new TextEncoder().encode(AUTH_SECRET), {
      algorithms: ["HS256"],
    });

    // 只接受 access 令牌：refresh 令牌不得用于实时通道
    if (payload.typ !== "access") return next(new Error("unauthorized"));
    // 防御：缺 sub / username 的令牌直接拒绝（主应用签发的令牌必含这两项）
    if (typeof payload.sub !== "string" || payload.sub.length === 0) return next(new Error("unauthorized"));
    if (typeof payload.username !== "string" || payload.username.length === 0) return next(new Error("unauthorized"));

    socket.data.user = {
      userId: payload.sub,
      username: payload.username,
      role: typeof payload.role === "string" ? payload.role : "",
    };
    socket.data.lastTypingAt = 0;
    socket.data.lastRecallAt = 0;
    socket.data.ip = socketIp(socket.handshake);
    next();
  } catch {
    // 验签失败 / 过期 / 格式错误，一律拒绝
    next(new Error("unauthorized"));
  }
});

/* ================= 房间成员鉴权（调主应用，缓存 + 并发去重 + 重试） ================= */

type AuthzOutcome =
  | { status: "allowed"; members: RoomMember[] }
  | { status: "denied" }
  | { status: "unavailable" };

/** 清洗主应用返回的 members 数组，剔除形状不对的条目 */
function sanitizeMembers(raw: unknown): RoomMember[] {
  if (!Array.isArray(raw)) return [];
  const list: RoomMember[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const m = item as { userId?: unknown; username?: unknown };
    if (typeof m.userId === "string" && m.userId.length > 0 && typeof m.username === "string") {
      list.push({ userId: m.userId, username: m.username });
    }
  }
  return list;
}

/** 单次鉴权调用：POST /api/internal/authorize，超时 5s，失败重试 1 次 */
async function requestAuthorize(userId: string, roomId: string): Promise<AuthzOutcome> {
  const url = `${APP_ORIGIN_URL}/api/internal/authorize`;

  for (let attempt = 1; attempt <= AUTHORIZE_MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTHORIZE_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-internal-key": INTERNAL_KEY,
        },
        body: JSON.stringify({ userId, roomId }),
        signal: controller.signal,
      });
      if (!res.ok) continue; // 非正常响应视为本次失败，进入重试
      const data: unknown = await res.json();
      if (typeof data !== "object" || data === null) continue;
      const { allowed } = data as { allowed?: unknown };
      if (typeof allowed !== "boolean") continue;
      if (allowed) {
        return {
          status: "allowed",
          members: sanitizeMembers((data as { members?: unknown }).members),
        };
      }
      return { status: "denied" };
    } catch {
      // 网络错误 / 超时 / JSON 解析失败 → 重试一次；仍失败则由调用方 fail-closed
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: "unavailable" };
}

/** 鉴权入口：缓存（allowed 5min / denied 60s）+ 同 key 并发去重 */
function authorize(userId: string, roomId: string): Promise<AuthzOutcome> {
  const key = `${userId}:${roomId}`;

  const cached = authzCache.get(key);
  if (cached) {
    if (Date.now() < cached.expiresAt) {
      return Promise.resolve(
        cached.allowed ? { status: "allowed", members: cached.members } : { status: "denied" },
      );
    }
    authzCache.delete(key); // 过期条目惰性清除
  }

  const inflight = authzInflight.get(key);
  if (inflight) return inflight;

  const task = requestAuthorize(userId, roomId)
    .then((outcome) => {
      // 只缓存确定性结果；unavailable 不缓存，下次 join 立即重试上游
      if (outcome.status === "allowed") {
        authzCache.set(key, {
          allowed: true,
          members: outcome.members,
          expiresAt: Date.now() + AUTHZ_ALLOWED_TTL_MS,
        });
      } else if (outcome.status === "denied") {
        authzCache.set(key, { allowed: false, members: [], expiresAt: Date.now() + AUTHZ_DENIED_TTL_MS });
      }
      return outcome;
    })
    .finally(() => {
      authzInflight.delete(key);
    });

  authzInflight.set(key, task);
  return task;
}

/* ================= 离线队列（唯一暂存，内存态，绝不落盘） ================= */

function countUserQueue(userId: string): number {
  const rooms = offlineQueue.get(userId);
  if (!rooms) return 0;
  let total = 0;
  for (const list of rooms.values()) total += list.length;
  return total;
}

/** 丢该用户入队时间最早的一条（跨其所有房间；每个房间内部按 push 顺序天然有序） */
function dropOldestQueued(userId: string): void {
  const rooms = offlineQueue.get(userId);
  if (!rooms) return;
  let targetRoom: string | null = null;
  let targetTs = Infinity;
  for (const [roomId, list] of rooms) {
    if (list.length > 0 && list[0].ts < targetTs) {
      targetTs = list[0].ts;
      targetRoom = roomId;
    }
  }
  if (targetRoom === null) return;
  const list = rooms.get(targetRoom)!;
  list.shift();
  if (list.length === 0) rooms.delete(targetRoom);
  if (rooms.size === 0) offlineQueue.delete(userId);
}

function enqueueOffline(userId: string, ev: QueuedEvent): void {
  let rooms = offlineQueue.get(userId);
  if (!rooms) {
    rooms = new Map();
    offlineQueue.set(userId, rooms);
  }
  const roomId = ev.k === "msg" ? ev.message.roomId : ev.roomId;
  const list = rooms.get(roomId) ?? [];
  list.push({ ev, ts: Date.now() });
  rooms.set(roomId, list);

  // 每用户 300 条上限：超出丢最旧（免费版"短期暂存"的容量约束）
  let overflow = countUserQueue(userId) - OFFLINE_QUEUE_MAX_PER_USER;
  while (overflow-- > 0) dropOldestQueued(userId);
}

/** 取走 (userId, roomId) 的离线事件：清空该队列并返回未过期内容（24h TTL 惰性清理） */
function takeQueuedEvents(userId: string, roomId: string): QueuedEvent[] {
  const rooms = offlineQueue.get(userId);
  if (!rooms) return [];
  const list = rooms.get(roomId);
  if (!list) return [];
  rooms.delete(roomId); // 取走即清空
  if (rooms.size === 0) offlineQueue.delete(userId);

  const now = Date.now();
  return list
    .filter((entry) => now - entry.ts <= OFFLINE_QUEUE_TTL_MS)
    .map((entry) => entry.ev);
}

/* ================= 房间成员表与在线判定 ================= */

/** 合并成员：按 userId 去重、刷新用户名（多端 join 会反复触发，必须可重入） */
function mergeRoomMembers(roomId: string, members: RoomMember[]): void {
  let map = roomMembersCache.get(roomId);
  if (!map) {
    map = new Map();
    roomMembersCache.set(roomId, map);
  }
  for (const m of members) map.set(m.userId, m);
}

/** 该用户当前是否有任何 socket 在指定房间（多端登录时一端在线即算在线） */
function isUserInRoom(userId: string, roomId: string): boolean {
  const roomSocketIds = io.sockets.adapter.rooms.get(`room:${roomId}`);
  if (!roomSocketIds) return false;
  const sockets = userSockets.get(userId);
  if (!sockets) return false;
  for (const sid of sockets) {
    if (roomSocketIds.has(sid)) return true;
  }
  return false;
}

/* ========================= 载荷校验 ========================= */

function isValidRoomId(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= MAX_ID_LEN;
}

function isValidMessagePayload(
  p: unknown,
): p is { id: string; roomId: string; text: string; createdAt: number } {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.id.length >= 1 &&
    o.id.length <= MAX_ID_LEN &&
    isValidRoomId(o.roomId) &&
    typeof o.text === "string" &&
    o.text.trim().length > 0 &&
    o.text.length <= MAX_TEXT_LEN &&
    typeof o.createdAt === "number" &&
    Number.isFinite(o.createdAt)
  );
}

function isValidTypingPayload(p: unknown): p is { roomId: string; isTyping: boolean } {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return isValidRoomId(o.roomId) && typeof o.isTyping === "boolean";
}

function isValidRecallPayload(p: unknown): p is { id: string; roomId: string } {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.id.length >= 1 &&
    o.id.length <= MAX_ID_LEN &&
    isValidRoomId(o.roomId)
  );
}

/* ========================= 连接生命周期与事件处理 ========================= */

io.on("connection", (socket) => {
  const user = socket.data.user; // io.use 已保证存在且已通过验证

  // 登记在线状态表
  socketUser.set(socket.id, user.userId);
  let sockets = userSockets.get(user.userId);
  if (!sockets) {
    sockets = new Set();
    userSockets.set(user.userId, sockets);
  }
  sockets.add(socket.id);
  console.log(
    `[chat-relay] 连接建立 socket=${socket.id} 用户=${user.username}(${user.userId}) 该用户在线socket数=${sockets.size}`,
  );

  /* ---------- room:join ---------- */
  socket.on("room:join", async (payload: { roomId: string }) => {
    try {
      if (!isValidRoomId(payload?.roomId)) {
        // 载荷非法：无从鉴权，fail-closed 直接拒绝
        socket.emit("error", { code: "forbidden", message: "无权加入该房间" });
        return;
      }
      const roomId = payload.roomId;

      const outcome = await authorize(user.userId, roomId);
      if (outcome.status === "unavailable") {
        // 主应用不可达：fail-closed，绝不带病放行
        socket.emit("error", { code: "authz_unavailable", message: "鉴权服务暂不可用" });
        return;
      }
      if (outcome.status === "denied") {
        socket.emit("error", { code: "forbidden", message: "无权加入该房间" });
        return;
      }

      // 加入房间 & 合并成员表（离线投递依赖此表）
      socket.join(`room:${roomId}`);
      mergeRoomMembers(roomId, outcome.members);

      // 下发离线暂存事件（取走即清空；对应 DO 版"客户端重连后拉取"）
      const queued = takeQueuedEvents(user.userId, roomId);
      socket.emit("room:joined", { roomId, queued });
      console.log(
        `[chat-relay] 加入房间 room=${roomId} 用户=${user.username}(${user.userId}) 下发离线消息=${queued.length}条`,
      );
    } catch (err) {
      console.error(
        "[chat-relay] room:join 处理异常:",
        err instanceof Error ? err.message : String(err),
      );
      // 兜底也按 fail-closed 处理
      socket.emit("error", { code: "authz_unavailable", message: "鉴权服务暂不可用" });
    }
  });

  /* ---------- room:leave ---------- */
  socket.on("room:leave", (payload: { roomId: string }) => {
    if (!isValidRoomId(payload?.roomId)) return; // 非法载荷静默忽略
    socket.leave(`room:${payload.roomId}`);
    console.log(`[chat-relay] 离开房间 room=${payload.roomId} 用户=${user.username}(${user.userId})`);
  });

  /* ---------- message:send（带 ack 回执：客户端据此标记已送达/失败并支持重发） ---------- */
  socket.on("message:send", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : undefined;
    try {
      // 1) 载荷校验（协议规定顺序：格式 → 是否已加入 → 限流）
      if (!isValidMessagePayload(payload)) {
        reply?.({ ok: false, code: "invalid_message", message: "消息格式不合法" });
        return;
      }
      const { id, roomId, text, createdAt } = payload;

      // 2) 发送者必须已加入该房间
      if (!socket.rooms.has(`room:${roomId}`)) {
        reply?.({ ok: false, code: "not_joined", message: "请先加入房间" });
        return;
      }

      // 3) 限流（双维度滑动窗口）：user_id 主限流（12 条/10s，同一用户多端合并计数），
      //    IP 兜底（60 条/10s，多账号同 IP 聚合）；超限丢弃，连续 3 次违规强制断开
      const now = Date.now();
      const userLog = slidingWindow(userSendLog, user.userId, now);
      const ipLog = slidingWindow(ipSendLog, socket.data.ip, now);
      if (userLog.length >= RATE_LIMIT_MAX || ipLog.length >= RATE_LIMIT_IP_MAX) {
        const strikes = (userViolations.get(user.userId) ?? 0) + 1;
        userViolations.set(user.userId, strikes);
        const msg = "发送过于频繁，请稍候";
        reply?.({ ok: false, code: "rate_limited", message: msg });
        socket.emit("error", { code: "rate_limited", message: msg });
        if (strikes >= RATE_LIMIT_BAN_STRIKES) {
          console.log(
            `[chat-relay] 限流强制断开 用户=${user.username}(${user.userId}) 连续违规=${strikes}`,
          );
          userViolations.delete(user.userId);
          socket.disconnect(true);
        }
        return; // 超限消息直接丢弃
      }
      userLog.push(now);
      ipLog.push(now);
      userViolations.delete(user.userId); // 正常发送重置连续违规计数

      // 4) 构造消息（正文只存在于内存：中继 → 丢弃/暂存，绝不落盘、绝不进日志）
      const message: ChatMessage = {
        id,
        roomId,
        senderId: user.userId,
        senderName: user.username,
        text,
        createdAt,
      };

      // 5) 广播给房间内其他 socket（不含发送者：客户端本地已乐观存储）
      socket.to(`room:${roomId}`).emit("message:new", message);

      // 6) 离线暂存：房间已知成员中，当前无任何 socket 在线于该房间的 → 入队
      let queuedFor = 0;
      const members = roomMembersCache.get(roomId);
      if (members) {
        for (const member of members.values()) {
          if (member.userId === user.userId) continue;
          if (!isUserInRoom(member.userId, roomId)) {
            enqueueOffline(member.userId, { k: "msg", message });
            queuedFor += 1;
          }
        }
      }
      console.log(
        `[chat-relay] 消息中继 msgId=${id} room=${roomId} 发送者=${user.username} 离线投递=${queuedFor}`,
      );
      reply?.({ ok: true });
    } catch (err) {
      console.error(
        "[chat-relay] message:send 处理异常:",
        err instanceof Error ? err.message : String(err),
      );
      reply?.({ ok: false, code: "invalid_message", message: "消息格式不合法" });
    }
  });

  /* ---------- message:recall（撤回：仅广播通知，正文不出现在任何日志） ---------- */
  socket.on("message:recall", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : undefined;
    try {
      if (!isValidRecallPayload(payload)) {
        reply?.({ ok: false, code: "invalid_message", message: "撤回载荷不合法" });
        return;
      }
      const { id, roomId, createdAt } = payload as { id: string; roomId: string; createdAt?: unknown };
      if (!socket.rooms.has(`room:${roomId}`)) {
        reply?.({ ok: false, code: "not_joined", message: "请先加入房间" });
        return;
      }
      // 撤回窗口：仅允许撤回 3 分钟内发送的消息（容忍客户端时钟偏移）；
      // 缺失 createdAt 视为非法载荷拒绝（新旧端同步升级，不存在兼容窗口）
      const now = Date.now();
      if (
        typeof createdAt !== "number" ||
        !Number.isFinite(createdAt) ||
        now - createdAt > RECALL_WINDOW_MS + RECALL_CLOCK_SKEW_MS ||
        createdAt - now > RECALL_CLOCK_SKEW_MS
      ) {
        reply?.({ ok: false, code: "recall_expired", message: "消息发送已超过 3 分钟，无法撤回" });
        return;
      }
      // 独立节流：每 socket 每 1.5 秒最多转发 1 条撤回
      if (now - socket.data.lastRecallAt < 1500) {
        reply?.({ ok: false, code: "rate_limited", message: "操作过于频繁，请稍候" });
        return;
      }
      socket.data.lastRecallAt = now;

      // 撤回归属由各接收端校验（byUserId 必须等于本地消息的 senderId 才生效）
      const notice: RecallNotice = {
        id,
        roomId,
        byUserId: user.userId,
        byUsername: user.username,
        at: now,
      };
      socket.to(`room:${roomId}`).emit("message:recalled", notice);

      // 离线成员也要追上这次撤回
      const members = roomMembersCache.get(roomId);
      if (members) {
        for (const member of members.values()) {
          if (member.userId === user.userId) continue;
          if (!isUserInRoom(member.userId, roomId)) {
            enqueueOffline(member.userId, { k: "recall", ...notice });
          }
        }
      }
      console.log(`[chat-relay] 消息撤回 msgId=${id} room=${roomId} 操作者=${user.username}`);
      reply?.({ ok: true });
    } catch (err) {
      console.error(
        "[chat-relay] message:recall 处理异常:",
        err instanceof Error ? err.message : String(err),
      );
      reply?.({ ok: false, code: "invalid_message", message: "撤回失败" });
    }
  });

  /* ---------- typing（瞬态事件，绝不持久化、绝不入队） ---------- */
  socket.on("typing", (payload: { roomId: string; isTyping: boolean }) => {
    if (!isValidTypingPayload(payload)) return; // 非法载荷静默丢弃
    const { roomId, isTyping } = payload;

    const now = Date.now();
    if (now - socket.data.lastTypingAt < TYPING_MIN_INTERVAL_MS) return; // 超频静默丢弃
    socket.data.lastTypingAt = now;

    socket.to(`room:${roomId}`).emit("typing", {
      roomId,
      userId: user.userId,
      username: user.username,
      isTyping,
    });
  });

  /* ---------- disconnect ---------- */
  socket.on("disconnect", (reason) => {
    // 清理在线状态表（socket.io 会自动把它从各房间移除，无需手动 leave）
    socketUser.delete(socket.id);
    const sockets = userSockets.get(user.userId);
    if (sockets) {
      sockets.delete(socket.id);
      if (sockets.size === 0) userSockets.delete(user.userId);
    }
    console.log(
      `[chat-relay] 连接断开 socket=${socket.id} 用户=${user.username}(${user.userId}) 原因=${reason}`,
    );
  });
});

/* —— 定期回收限流日志中的空键（防内存缓慢增长；窗口外时间戳已由惰性过滤清理） —— */
setInterval(() => {
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
  for (const [k, list] of userSendLog) if (list.every((t) => t < cutoff)) userSendLog.delete(k);
  for (const [k, list] of ipSendLog) if (list.every((t) => t < cutoff)) ipSendLog.delete(k);
}, 5 * 60_000).unref();
/* ========================= HTTP 端点（与 socket.io 同端口） ========================= */

/** 恒定时间比较内部密钥；先比长度（长度不等直接失败），避免 timingSafeEqual 抛异常 */
function internalKeyMatches(provided: string | undefined): boolean {
  if (typeof provided !== "string" || provided.length === 0) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(INTERNAL_KEY, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > HTTP_BODY_LIMIT_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => reject(err));
  });
}

/** 只处理 /health 与 /internal/notify（分发逻辑见上方 request 接线处的注释） */
async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "";
  const pathname = (req.url ?? "/").split("?")[0];

  // GET /health —— 存活探针
  if (method === "GET" && pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }

  // POST /internal/notify —— 主应用内部通知（如房间列表变更 rooms_updated）
  if (method === "POST" && pathname === "/internal/notify") {
    const rawKey = req.headers["x-internal-key"];
    if (!internalKeyMatches(Array.isArray(rawKey) ? rawKey[0] : rawKey)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("forbidden");
      return;
    }

    let body: unknown;
    try {
      const raw = await readRequestBody(req);
      body = raw.length === 0 ? null : JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }

    if (
      typeof body !== "object" ||
      body === null ||
      !Array.isArray((body as { userIds?: unknown }).userIds) ||
      typeof (body as { event?: unknown }).event !== "object" ||
      (body as { event?: unknown }).event === null
    ) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }

    const { userIds, event } = body as { userIds: string[]; event: Record<string, unknown> };
    let delivered = 0;
    for (const userId of new Set(userIds)) {
      if (typeof userId !== "string") continue;
      const sockets = userSockets.get(userId);
      if (!sockets) continue;
      for (const socketId of sockets) {
        io.to(socketId).emit("notify", event);
        delivered += 1;
      }
    }
    console.log(`[chat-relay] 内部通知 目标用户=${new Set(userIds).size} 实际投递socket=${delivered}`);
    res.writeHead(204);
    res.end();
    return;
  }

  // 理论不可达（分发层只放行上述两个端点），保留作兜底
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found");
}

/* ========================= 启动与优雅关闭 ========================= */

httpServer.listen(PORT, () => {
  console.log(`[chat-relay] 已启动 端口=${PORT} socket.io路径=/ (网关接入: /?XTransformPort=${PORT})`);
  console.log(`[chat-relay] 主应用鉴权地址=${APP_ORIGIN_URL}/api/internal/authorize`);
});

function shutdown(signal: string): void {
  console.log(`[chat-relay] 收到 ${signal}，开始优雅关闭`);
  // io.close()：断开全部连接 → 关闭 engine → server.close() 停止接受新请求
  void io.close().then(() => {
    console.log("[chat-relay] 已完成优雅关闭");
    process.exit(0);
  });
  // 兜底：连接迟迟关不掉时 5 秒后强制退出，避免端口悬挂
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// 异常兜底：只记录摘要（不含消息正文），尽量保活
process.on("uncaughtException", (err) => {
  console.error("[chat-relay] uncaughtException:", err.message);
});
process.on("unhandledRejection", (reason) => {
  console.error(
    "[chat-relay] unhandledRejection:",
    reason instanceof Error ? reason.message : String(reason),
  );
});
