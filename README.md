# NEBULA · 星云加密通讯

本地优先的加密聊天应用：消息只存于各成员浏览器的 IndexedDB（AES-256-GCM 端侧加密），
服务器仅作中继与元数据存储，永不触碰明文。

## 功能总览

- **账户体系**：登录制 + 管理员（用户管理/创建/禁用）；PBKDF2-SHA256（310k 迭代）密码哈希
- **实时房间聊天**：socket.io 中继、正在输入、未读角标、离线消息补投（≤300 条/24h 内存暂存）
- **端侧加密**：消息密钥由密码 + PBKDF2 派生（不可导出 CryptoKey），会话保持期间免重复输密码，登出即移除
- **多媒体**：图片/视频/文件（≤100MB），浏览器内 AES-256-GCM 加密后经中转存储上行，
  密钥与密文分路传输；接收端拉取解密展示，LRU 缓存
- **图片大图查看**：全屏 Lightbox（Portal 挂载，不受气泡动画 containing block 影响），
  支持 1:1 原始像素 / 适应屏幕切换、滚轮缩放、拖拽平移、双击切换
- **文档预览**：图片/视频/音频/PDF/文本均可在线预览（解密后 objectURL 渲染，不落盘）
- **星域网盘**：个人云端存储（≤100MB/文件），端侧加密后入盘，清单与解密要素仅在本机；
  可随时把网盘文件发送到任意房间，成员收到即可解密预览/下载
- **消息管理**：发送状态（发送中/失败），失败保留可重发；本人消息可撤回（全网生效，离线成员上线追赶），
  任意消息可本地删除
- **房间管理**：房主可改名/发公告/添加与移除成员/解散房间；成员可退出；移除仅剔除房间关系不影响账号
- **房间码**：创建房间时系统随机生成 `NB-XXXXXX`，成员凭码加入
- **星友与私人对话**：凭完整用户名（精确匹配，防枚举）或星友码（`SX-XXXXXX`）申请，双方同意后互为星友并
  自动开启一对一私人对话（dm 房间：无房间码/公告/成员管理，随星友关系建立与解除）
- **同意制邀请**：普通成员拉人仅发邀请、对方同意后入房；房间邀请与星友请求集中在「星友与邀请」处理
- **消息撤回**：3 分钟窗口（客户端/中继/接收端三重校验），超时不可撤回
- **注册准入**：开放注册页 + 注册码（次数/有效期/提示语，仅存哈希、原子核销）+ Cloudflare Turnstile
  人机验证（服务端 siteverify）；注册码经 `ADMIN_TOKEN` Bearer 接口生成（带限流）
- **数据自主**：一键导出全部聊天记录 + 网盘清单（口令加密备份文件），随时导入恢复
- **关于页**：`/about` 独立介绍页（安全模型/隐私承诺/功能导览/操作提示），首登亦会展示
- **自定义头像**：原图直传中转存储（不压缩），全员可见；头像为公开资料，明文存放
- **上次房间恢复**：重新进入时自动回到上一次浏览的房间（仍为成员才生效）
- **发送失败处理**：文本与文件失败均保留原条目，一键重发

## 技术栈

- Next.js 16（App Router）+ TypeScript 5 + Tailwind CSS 4 + shadcn/ui
- Prisma ORM（SQLite）/ Zustand / socket.io
- WebCrypto API（AES-256-GCM / PBKDF2）
- 中继为独立 mini-service（`mini-services/chat-relay`，端口 3001）

## 架构

```
浏览器（唯一明文与密钥所在）
  ├─ IndexedDB nebula-<userId>   消息密文 + 房间元数据 + KDF salt
  ├─ CryptoKey（不可导出，会话保持）
  └─ socket.io ──┐
                 │ /?XTransformPort=3001（Caddy 网关按端口转发）
  Next.js :3000 ─┴─ chat-relay :3001（纯内存中继，绝不落盘）
  ├─ /api/auth/*        登录/续期/登出（JWT HS256 双令牌 + HttpOnly Cookie）
  ├─ /api/rooms/*       房间元数据/成员/公告/房间码
  ├─ /api/files/upload  密文中转代理（签名密钥仅服务端持有）
  └─ /api/internal/authorize  供中继校验房间成员资格（内部密钥）
```

安全设计要点：

1. 消息正文只存在于中继内存与成员浏览器；服务器数据库仅存账户/房间元数据
2. 文件在浏览器内完成加密，服务端只搬运密文；解密密钥走消息通道、密文走存储通道，两路分离
3. 中继签名密钥（CARRIER_SECRET）、内部密钥（INTERNAL_KEY）、AUTH_SECRET 均仅服务端可见
4. 登录限速（指数退避）、统一错误防用户名枚举、常量时间比较
5. 密文回源代理仅允许 https + 介质主机白名单 + 100MB 上限（防 SSRF/开放代理）
6. 撤回校验：接收端验证撤回者与原消息发送者一致，防止伪造撤回他人消息

## 快速开始

```bash
bun install

# 0) 准备环境变量（数据库路径）
cp .env.example .env

# 1) 生成密钥（或复制 config/nebula-keys.example.json 为 config/nebula-keys.json 并填入随机值）
bun run -e '
import { randomBytes } from "crypto"
console.log(JSON.stringify({
  AUTH_SECRET: randomBytes(32).toString("hex"),
  INTERNAL_KEY: randomBytes(24).toString("hex"),
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: "改成你的管理员密码",
  RELAY_INTERNAL_URL: "http://127.0.0.1:3001",
  CARRIER_SECRET: "中转存储签名密钥",
  CARRIER_UPLOAD_ENDPOINT: "中转存储上传端点"
}, null, 2))'

# 2) 初始化数据库
bun run db:push

# 3) 启动中继（独立进程）
cd mini-services/chat-relay && cp keys.example.json keys.json  # 同步填入 AUTH_SECRET/INTERNAL_KEY
bun install && bun run dev &

# 4) 启动主应用
bun run dev   # http://localhost:3000
```

> 首位管理员由 `ADMIN_USERNAME/ADMIN_PASSWORD` 自动种子化；其余用户由管理员在「用户管理」中创建。

## 目录结构

```
prisma/schema.prisma        数据模型（User/Room/RoomMember）
src/app/api/*               服务端 API（auth/rooms/users/files/internal）
src/lib/client/*            浏览器端核心（crypto/db/socket/store/fileTransfer）
src/lib/server/*            服务端核心（auth/http/relay/secrets/roomCodes/carrier）
src/components/chat/*       UI 组件（消息流/输入器/房间管理/网盘/预览/侧栏/设置等）
mini-services/chat-relay/   socket.io 中继（内存态、fail-closed 鉴权、限流、离线队列）
scripts/                    看门狗、上传链路自检与项目打包发布脚本
config/                     密钥配置（示例文件，真实文件不入库）
cloudflare/                 Cloudflare 版部署参考（Durable Object + D1）
```

## 说明

- 上传载体为外部中转存储，仅存密文（连文件名都是随机 `nebula-*.bin`）
- 本包不含 node_modules / 数据库 / 真实密钥；`bun install && bun run db:push` 后即可运行
