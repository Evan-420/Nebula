"use client"

import { Cloud, Eye, FileLock2, Hash, KeyRound, Lock, MessageSquare, ShieldCheck, Users, Zap } from "lucide-react"

/**
 * NEBULA 平台完整介绍（三处共用：首登引导 / 独立 /about 页 / 设置-关于）。
 * 内容红线：
 * - 隐私承诺段落的措辞与署名保持原文，不得改写；
 * - 全文不出现中转存储的真实域名（统一用中性名「星域中转存储」）；
 * - 不夸大安全能力：明确列出"哪些数据是公开的 / 服务端可见什么"。
 */

function Section({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4 sm:p-5">
      <h2 className="t1 flex items-center gap-2 text-[14.5px] font-semibold">
        <span
          className="flex size-7 items-center justify-center rounded-lg bg-white/[0.06]"
          style={{ color: "var(--accent-cyan)" }}
          aria-hidden="true"
        >
          {icon}
        </span>
        {title}
      </h2>
      <div className="t2 mt-3 space-y-2 text-[13px] leading-relaxed">{children}</div>
    </section>
  )
}

function Li({ children }: { children: React.ReactNode }) {
  return <li className="flex gap-2"><span aria-hidden="true">·</span><span>{children}</span></li>
}

export function AboutContent() {
  return (
    <div className="space-y-4">
      {/* 平台定位 */}
      <div className="text-center">
        <h1 className="brand-title text-[22px]">NEBULA · 星云加密通讯</h1>
        <p className="t2 mt-2 text-[13px] leading-relaxed">
          本地优先 · 端侧加密 · 服务端零知识的中继式聊天平台。
          <br className="hidden sm:block" />
          你的消息与文件只以密文形式离开本机，密钥永远握在你手里。
        </p>
      </div>

      {/* 隐私承诺（原文，不可改写） */}
      <blockquote
        className="rounded-2xl border p-4 sm:p-5 text-[13.5px] leading-relaxed"
        style={{
          borderColor: "color-mix(in srgb, var(--accent-cyan) 35%, transparent)",
          background: "color-mix(in srgb, var(--accent-cyan) 7%, transparent)",
        }}
      >
        <p className="t1 font-medium">
          本网站接受开源审计，不会记录您的任何信息、行为，更不会把您的聊天记录、图片、个人信息等提供给第三方或政府、国家机关等单位，不接受任何组织要求的行为规范，只为您的隐私安全。
        </p>
        <footer className="t3 mt-2 text-right text-[12px]">—— Evan</footer>
      </blockquote>

      <Section icon={<ShieldCheck className="size-4" />} title="安全模型 · 你的数据如何被保护">
        <ul className="space-y-2">
          <Li>
            <b className="t1">端侧加密（E2EE）</b>：每条消息、每个文件在上传前就在你的浏览器里完成
            AES-256-GCM 加密；本地消息库由你的密码经 PBKDF2（310,000 次迭代）派生的密钥二次加密后存入 IndexedDB。
          </Li>
          <Li>
            <b className="t1">服务器零知识</b>：中继只转发加密信封，不保存任何消息正文；消息仅短期内存暂存（每用户至多
            300 条、24 小时）用于离线补投，重启即清空，绝不落盘。
          </Li>
          <Li>
            <b className="t1">密文与密钥分路传输</b>：文件密文经星域中转存储托管，解密密钥与
            IV 走消息通道 —— 任何单一环节被攻破都无法还原内容。
          </Li>
          <Li>
            <b className="t1">会话安全</b>：登录令牌为 HttpOnly + Secure + SameSite=None（含分区）Cookie，
            并有 Bearer 双通道兜底；密码以 PBKDF2-SHA256 哈希存储，登录接口带限流与防枚举。
          </Li>
          <Li>
            <b className="t1">同意制社交</b>：加入房间（房间码除外，属主动加入）、添加星友均需对方同意；
            管理员操作不受此限。
          </Li>
        </ul>
      </Section>

      <Section icon={<Eye className="size-4" />} title="哪些信息是公开的（请知悉）">
        <ul className="space-y-2">
          <Li>
            <b className="t1">公开资料</b>：用户名与头像（头像原图存放于星域中转存储，以随机文件名托管，不含个人标识）。
          </Li>
          <Li>
            <b className="t1">服务端可见的元数据</b>：账户（用户名 + 密码哈希）、房间名单与成员关系、房间码、公告、星友关系与邀请状态。
            <b>消息正文与文件内容永远不出现在服务端。</b>
          </Li>
          <Li>
            <b className="t1">搜索可见性</b>：用户搜索为"完整用户名精确匹配"——输入部分字符不会出现任何匹配结果，
            避免用户名被枚举。
          </Li>
          <Li>
            <b className="t1">撤回窗口</b>：消息发送后 3 分钟内可撤回（客户端、中继、接收端三重校验），超时不可撤回。
          </Li>
        </ul>
      </Section>

      <Section icon={<Zap className="size-4" />} title="功能导览">
        <ul className="space-y-2">
          <Li>
            <b className="t1">房间</b>：创建房间生成唯一房间码（NB-XXXXXX），凭码即可加入；房主可改名、发布公告、移除成员、解散房间。
          </Li>
          <Li>
            <b className="t1">消息</b>：文本 / 图片 / 视频 / 文件（单个 ≤ 100MB），全部端侧加密；支持 3 分钟内撤回、本地删除、失败重发。
          </Li>
          <Li>
            <b className="t1">星域网盘</b>：个人云端加密存储，文件随时可发给任意房间；清单与解密要素只在本机。
          </Li>
          <Li>
            <b className="t1">星友与私人对话</b>：凭完整用户名或星友码（SX-XXXXXX）发起申请，双方同意后互为星友并自动开启一对一私人对话；
            对话随星友关系存在，移除星友即关闭。
          </Li>
          <Li>
            <b className="t1">注册</b>：凭注册码开放注册，注册码由管理员预生成（可设次数 / 有效期 / 提示语），仅存哈希、原子核销；
            接入 Cloudflare Turnstile 人机验证（服务端 siteverify 校验）。
          </Li>
          <Li>
            <b className="t1">数据自主</b>：设置中可一键导出全部聊天记录与网盘清单（口令加密备份文件），也可随时导入恢复；清除本地数据后一切不可恢复 —— 因为服务器根本没有副本。
          </Li>
        </ul>
      </Section>

      <Section icon={<MessageSquare className="size-4" />} title="操作提示">
        <ul className="space-y-2">
          <Li>Enter 发送消息，Shift+Enter 换行；可直接拖入或粘贴文件发送。</Li>
          <Li>点击图片打开大图（滚轮缩放 / 拖拽平移 / 双击 1:1），消息菜单可复制、下载、撤回。</Li>
          <Li>侧栏「星友与邀请」集中处理：星友申请、收到的房间邀请（同意后即入房），星友列表可一键进入私人对话。</Li>
          <Li>「清除本地数据并登出」会删除本浏览器全部消息与网盘清单，请先导出备份。</Li>
          <Li>聊天记录仅存于本地浏览器；换设备 / 换浏览器不会自动同步，请用导出 / 导入迁移。</Li>
        </ul>
      </Section>

      <Section icon={<FileLock2 className="size-4" />} title="开源审计与自托管">
        <ul className="space-y-2">
          <Li>本项目接受开源审计：加密实现、中继协议、API 边界全部可复核，无隐藏后门、无遥测、无埋点。</Li>
          <Li>服务端不写任何业务日志（仅错误摘要与请求计数），不存在"依法可调取"的消息存量。</Li>
          <Li>完整源码可自托管部署；密钥（中转存储签名密钥、Turnstile、管理令牌）全部经环境变量注入，绝不进前端代码包。</Li>
        </ul>
      </Section>

      <div className="t3 px-1 pb-1 text-center text-[11.5px] leading-relaxed">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1"><Lock className="size-3" aria-hidden="true" /> AES-256-GCM</span>
          <span className="inline-flex items-center gap-1"><KeyRound className="size-3" aria-hidden="true" /> PBKDF2 310k</span>
          <span className="inline-flex items-center gap-1"><MessageSquare className="size-3" aria-hidden="true" /> 内存中继</span>
          <span className="inline-flex items-center gap-1"><Cloud className="size-3" aria-hidden="true" /> 密文分路托管</span>
          <span className="inline-flex items-center gap-1"><Users className="size-3" aria-hidden="true" /> 同意制社交</span>
          <span className="inline-flex items-center gap-1"><Hash className="size-3" aria-hidden="true" /> 注册码准入</span>
        </div>
      </div>
    </div>
  )
}
