"use client"

import { useEffect, useRef, useState } from "react"
import { HelpCircle, ImagePlus, Loader2, Trash2, UploadCloud } from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Slider } from "@/components/ui/slider"
import { useChatStore } from "@/lib/client/store"
import { MAX_AVATAR_PICK, uploadAvatarRaw } from "@/lib/client/fileTransfer"
import { AvatarOrb } from "./MessageList"
import { DataTransfer } from "./DataTransfer"

/** 允许的图片格式（与服务端嗅探一致） */
const EXT_RE = /\.(png|jpe?g|webp|gif)$/i

/**
 * 设置：头像改为“原图直传星域中转存储”（不压缩）：
 * 选图 → 本地 objectURL 预览 → 上传原图 → 服务端落库直链 → 刷新会话与成员列表。
 */
export function SettingsDialog() {
  const open = useChatStore((s) => s.settingsOpen)
  const setOpen = useChatStore((s) => s.setSettingsOpen)
  const setAboutOpen = useChatStore((s) => s.setAboutOpen)
  const glassAlpha = useChatStore((s) => s.glassAlpha)
  const setGlassAlpha = useChatStore((s) => s.setGlassAlpha)
  const session = useChatStore((s) => s.session)
  const updateAvatar = useChatStore((s) => s.updateAvatar)
  const refreshSession = useChatStore((s) => s.refreshSession)

  const fileRef = useRef<HTMLInputElement>(null)
  const [pickedUrl, setPickedUrl] = useState<string | null>(null) // 本地 objectURL 预览
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)

  function clearPick() {
    if (pickedUrl) URL.revokeObjectURL(pickedUrl)
    setPickedUrl(null)
    setPickedFile(null)
    setProgress(0)
  }

  // 对话框关闭即丢弃未保存的选图
  useEffect(() => {
    if (!open) clearPick()
  }, [open, pickedUrl, pickedFile])

  // 卸载时回收 objectURL
  useEffect(() => {
    return () => {
      if (pickedUrl) URL.revokeObjectURL(pickedUrl)
    }
  }, [pickedUrl])

  const currentAvatar = pickedUrl ?? session?.avatar ?? ""

  function onPick(file: File) {
    if (!file.type.startsWith("image/")) {
      toast.error("请选择图片文件")
      return
    }
    if (!EXT_RE.test(file.name)) {
      toast.error("仅支持 PNG / JPG / WEBP / GIF")
      return
    }
    if (file.size > MAX_AVATAR_PICK) {
      toast.error(`原图过大（>${Math.floor(MAX_AVATAR_PICK / 1024 / 1024)}MB），请换一张`)
      return
    }
    clearPick()
    setPickedUrl(URL.createObjectURL(file))
    setPickedFile(file)
  }

  async function save() {
    if (!pickedFile || busy) return
    setBusy(true)
    setProgress(0)
    try {
      await uploadAvatarRaw(pickedFile, setProgress)
      await refreshSession()
      clearPick()
      toast.success("头像已更新")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传失败")
    } finally {
      setBusy(false)
    }
  }

  async function removeAvatar() {
    setBusy(true)
    try {
      await updateAvatar("")
      clearPick()
      toast.success("已恢复默认星环")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>头像原图存入星域中转存储；界面与隐私偏好仅保存在本地浏览器。</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-1 pb-2">
          {/* 自定义头像 */}
          <section>
            <p className="t1 mb-2.5 text-[13.5px] font-medium">我的头像</p>
            <div className="flex items-center gap-4 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
              <AvatarOrb avatar={currentAvatar || undefined} name={session?.username ?? "?"} className="avatar-orb xl" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="sr-only"
                  aria-label="选择头像图片"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ""
                    if (f) onPick(f)
                  }}
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-ghost !h-8 gap-1.5 px-3 text-[12px]"
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                  >
                    <ImagePlus className="size-3.5" aria-hidden="true" />
                    选择图片
                  </button>
                  {(pickedFile || !!session?.avatar) && (
                    <button
                      type="button"
                      className="btn-ghost !h-8 gap-1.5 px-3 text-[12px]"
                      disabled={busy}
                      onClick={() => {
                        if (pickedFile) clearPick()
                        else void removeAvatar()
                      }}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      移除
                    </button>
                  )}
                </div>
                {pickedFile && (
                  <button
                    type="button"
                    className="btn-primary !h-8 w-fit gap-1.5 px-3 text-[12px]"
                    disabled={busy}
                    onClick={() => void save()}
                  >
                    {busy ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <UploadCloud className="size-3.5" aria-hidden="true" />
                    )}
                    {busy ? `上传中 ${Math.round(progress * 100)}%` : "上传原图并保存"}
                  </button>
                )}
                {busy && (
                  <div
                    className="h-1 overflow-hidden rounded-full bg-white/10"
                    role="progressbar"
                    aria-valuenow={Math.round(progress * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="上传进度"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-200"
                      style={{
                        width: `${Math.max(4, Math.round(progress * 100))}%`,
                        background: "linear-gradient(90deg, var(--accent-cyan), var(--accent-violet))",
                      }}
                    />
                  </div>
                )}
                <p className="t3 text-[11px] leading-relaxed">
                  原图直传星域中转存储（不压缩）· PNG / JPG / WEBP / GIF · ≤
                  {Math.floor(MAX_AVATAR_PICK / 1024 / 1024)}MB
                </p>
              </div>
            </div>
          </section>

          {/* 玻璃透明度：对应 iOS 27 液态玻璃的“透明度控制” */}
          <section>
            <div className="mb-2 flex items-baseline justify-between">
              <label htmlFor="glass-slider" className="t1 text-[13.5px] font-medium">
                玻璃透明度
              </label>
              <span className="t3 text-[11px] tabular-nums">
                {Math.round(((glassAlpha - 0.03) / 0.1) * 100)}%
              </span>
            </div>
            <Slider
              id="glass-slider"
              min={0.03}
              max={0.13}
              step={0.005}
              value={[glassAlpha]}
              onValueChange={(v) => setGlassAlpha(v[0] ?? glassAlpha)}
            />
            <div className="t3 mt-1.5 flex justify-between text-[11px]">
              <span>更通透</span>
              <span>更可读</span>
            </div>
          </section>

          <section className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
            <p className="t1 text-[12.5px] font-medium">数据与隐私</p>
            <ul className="t2 mt-2 list-none space-y-1.5 text-[12px] leading-relaxed">
              <li>· 消息与网盘文件仅以 AES-256-GCM 密文形式离开本机</li>
              <li>· 服务器（中继）不保存任何消息正文，仅短期暂存离线投递</li>
              <li>· 解密密钥由你的密码派生；会话保持期间以“不可导出”形式留在本设备，登出即移除</li>
              <li>· 登录 Cookie 为 HttpOnly + Secure + SameSite=None（嵌入预览兼容）</li>
              <li>· 头像为公开资料，以原图形式存放于星域中转存储</li>
            </ul>
          </section>

          {/* 数据导出 / 导入 */}
          <DataTransfer />

          {/* 关于 */}
          <section className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="t1 text-[12.5px] font-medium">关于 NEBULA</p>
                <p className="t3 mt-0.5 text-[11px] leading-relaxed">
                  平台介绍 · 安全模型 · 隐私承诺 · 操作指南
                </p>
              </div>
              <button
                type="button"
                className="btn-ghost !h-9 flex-none gap-1.5 px-3 text-[12px]"
                onClick={() => {
                  setOpen(false)
                  setAboutOpen(true)
                }}
              >
                <HelpCircle className="size-3.5" aria-hidden="true" />
                查看
              </button>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
