-- =============================================================================
-- NEBULA · Cloudflare D1 初始化脚本（账户 + 房间元数据）
-- -----------------------------------------------------------------------------
-- 用法（远程，即生产库）：
--   npx wrangler d1 execute nebula --remote --file=cloudflare/schema.sql
-- 本地开发（写入 .wrangler/state 下的本地 SQLite，不碰远程库）：
--   npx wrangler d1 execute nebula --local --file=cloudflare/schema.sql
--
-- 数据边界（与沙箱 prisma/schema.prisma 完全一致）：
--   - D1 只存账户与房间元数据；消息正文绝不入库，仅存在于各成员浏览器的
--     IndexedDB（本地 AES-256-GCM 加密，见 src/lib/client/crypto.ts、db.ts）。
--   - D1 默认强制外键约束（无需也无法用 PRAGMA 关闭），下方外键即时生效。
--
-- 安全红线：
--   1) 所有业务查询一律使用参数化（prepared statements），禁止字符串拼接 SQL。
--      正确示例（Pages Functions / Durable Objects 中的写法）：
--        const row = await env.DB
--          .prepare("SELECT id, username FROM users WHERE username = ?1")
--          .bind(username)
--          .first();
--      错误示例（SQL 注入，一律禁止）：
--        env.DB.prepare("SELECT ... WHERE username = '" + username + "'")
--   2) 管理员密码哈希绝不以明文（或任何预生成值）形式写进本文件或仓库，
--      种子注入流程见文末注释（本文件被执行时不会写入任何账户数据）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 用户表：登录账户（对应沙箱 Prisma model User）
--   role     ：'user' | 'admin'（admin 才能访问用户管理接口）
--   disabled ：0 = 正常，1 = 禁用（禁用后拒绝登录、拒绝建立 WebSocket）
--   password_hash：格式 pbkdf2$<iterations>$<salt-b64url>$<hash-b64url>
--   friend_code：星友码 SX-XXXXXX（可空 = 尚未生成；登录/注册时惰性补发）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,             -- 32 位十六进制串，见文末种子命令的 lower(hex(randomblob(16)))
  username      TEXT NOT NULL UNIQUE,         -- 登录标识，全局唯一
  password_hash TEXT NOT NULL,                -- PBKDF2-SHA256 慢哈希，绝不存明文
  role          TEXT NOT NULL DEFAULT 'user',
  disabled      INTEGER NOT NULL DEFAULT 0,
  avatar        TEXT NOT NULL DEFAULT '',
  friend_code   TEXT UNIQUE,
  created_at    TEXT NOT NULL                 -- UTC 时间字符串
);

-- username 唯一索引（与列定义上的 UNIQUE 语义等价；显式命名便于迁移与审阅）
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username);

-- -----------------------------------------------------------------------------
-- 房间表：仅元数据（名称 / 创建者 / 时间），不含任何消息内容
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rooms (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
);

-- -----------------------------------------------------------------------------
-- 房间成员表：谁在哪个房间（DO 进房校验、离线暂存投递都依赖它）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id),
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- user_id 普通索引：按用户查"我加入的房间"是高频查询，避免全表扫描
CREATE INDEX IF NOT EXISTS idx_room_members_user ON room_members(user_id);

-- -----------------------------------------------------------------------------
-- 房间邀请表（同意制）：普通用户邀请成员 → pending 等对方同意；
-- 管理员添加不产生本表记录（直接写 room_members）。
--   status：'pending' | 'accepted' | 'rejected'（同一房间对同一用户仅一条，可重邀覆盖）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS room_invitations (
  id           TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL,
  user_id      TEXT NOT NULL,                 -- 被邀请人
  by_user_id   TEXT NOT NULL,                 -- 邀请发起人
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TEXT NOT NULL,
  responded_at TEXT,
  UNIQUE (room_id, user_id),
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (by_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_room_invitations_user ON room_invitations(user_id);

-- -----------------------------------------------------------------------------
-- 星友关系表（双方同意制）：requester 发起，addressee 处理；
-- 管理员发起直接 accepted（responded_at 即时写入）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS friendships (
  id           TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL,
  addressee_id TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'accepted'
  created_at   TEXT NOT NULL,
  responded_at TEXT,
  UNIQUE (requester_id, addressee_id),
  FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (addressee_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id);
CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id);

-- -----------------------------------------------------------------------------
-- 注册码表：仅存 SHA-256 哈希（明文只在生成响应中出现一次）。
--   code_hash  ：sha256(规范化注册码) 的 hex
--   max_uses   ：可用次数（人数）；uses：已用次数
--   expires_at ：NULL = 永不过期；revoked：吊销后立即作废
-- 消费必须原子完成（UPDATE ... SET uses = uses + 1 WHERE id = ? AND uses < max_uses
-- AND revoked = 0 AND (expires_at IS NULL OR expires_at > datetime('now'))），
-- 受影响行数 = 1 才算成功 —— 与用户创建放同一 D1 batch/事务。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS registration_codes (
  id         TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL UNIQUE,
  hint       TEXT NOT NULL DEFAULT '',         -- 注册页展示的提示语（明文，非机密）
  max_uses   INTEGER NOT NULL DEFAULT 1,
  uses       INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'admin'
);

-- =============================================================================
-- 种子数据：管理员 Evan420
-- -----------------------------------------------------------------------------
-- 安全红线：管理员密码哈希【绝不能】以明文出现在本文件、仓库或任何文档里。
-- 本节全部是注释——执行本文件不会创建任何账户，建号必须在部署者本机
-- 生成哈希后通过 wrangler 命令直接注入远程 D1。
--
-- 第 1 步：本地生成密码哈希。
--   参数与沙箱 src/lib/server/auth.ts 完全一致：PBKDF2-SHA256、310000 次迭代、
--   16 字节随机 salt、32 字节 key、salt 与 hash 均编码为 base64url；
--   输出格式必须严格是 pbkdf2$310000$<salt的base64url>$<hash的base64url>：
--
--   node -e "const c=require('crypto');const s=c.randomBytes(16);const h=c.pbkdf2Sync(process.argv[1],s,310000,32,'sha256');console.log('pbkdf2$310000$'+s.toString('base64url')+'$'+h.toString('base64url'))" '你的密码'
--
-- 第 2 步：把第 1 步输出的整串哈希替换下面命令中的 <上面生成的哈希>，然后执行：
--
--   npx wrangler d1 execute nebula --remote --command "INSERT INTO users(id, username, password_hash, role, created_at) VALUES(lower(hex(randomblob(16))), 'Evan420', '<上面生成的哈希>', 'admin', datetime('now'))"
--
-- 第 3 步（可选验证，只回显行数与哈希长度，不回显哈希本体，避免泄露进终端历史/日志）：
--
--   npx wrangler d1 execute nebula --remote --command "SELECT id, username, role, length(password_hash) AS hash_len, created_at FROM users WHERE username = 'Evan420'"
--
-- 提示：重复执行第 2 步会因 username 唯一约束报错，属预期行为（防重复建号）；
-- 若需重置管理员密码，用 UPDATE users SET password_hash = '<新哈希>' WHERE username = 'Evan420'
-- （同样通过 --command 参数化执行，不要把旧哈希打印出来）。
-- =============================================================================
