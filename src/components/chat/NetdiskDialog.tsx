"use client"

import { useRef, useState } from "react"
import {
  Cloud,
  Download,
  Eye,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  Hash,
  ImageIcon,
  Loader2,
  Music,
  RotateCcw,
  SendHorizontal,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { roomDisplayName, useChatStore, type UploadItem } from "@/lib/client/store"
import type { StoredNetdiskFile } from "@/lib/client/db"
import { fetchAndDecrypt, formatBytes, previewKind, saveBlob, type PreviewKind } from "@/lib/client/fileTransfer"
import { formatRoomTime } from "@/lib/client/format"
import { MediaPreview, type PreviewSource } from "./MediaPreview"

/**
 * 星域网盘：个人云端存储（端侧加密）。
 * - 上传：本机 AES-256-GCM 加密 → 密文经服务端代理上传至中转存储（≤100MB）；
 * - 清单与解密要素仅保存在本设备 IndexedDB；
 * - 可随时把文件以消息形式发给任意房间（好友收到即可解密预览）。
 */

const MAX_BATCH = 6

function KindIcon({ kind }: { kind: PreviewKind }) {
  const cls = "size-[18px]"
  switch (kind) {
    case "image":
      return <ImageIcon className={cls} />
    case "video":
      return <Film className={cls} />
    case "audio":
      return <Music className={cls} />
    case "pdf":
      return <FileText className={cls} />
    case "text":
      return <FileCode2 className={cls} />
    default:
      return <FileIcon className={cls} />
  }
}

function toSource(f: StoredNetdiskFile): PreviewSource {
  return { n: f.name, s: f.size, m: f.mime || undefined, u: f.url, k: f.keyB64, i: f.ivB64 }
}

export function NetdiskDialog() {
  const open = useChatStore((s) => s.netdiskOpen)
  const setOpen = useChatStore((s) => s.setNetdiskOpen)
  const files = useChatStore((s) => s.netdiskFiles)
  const tasks = useChatStore((s) => s.netdiskTasks)
  const rooms = useChatStore((s) => s.rooms)
  const activeRoomId = useChatStore((s) => s.activeRoomId)
  const openRoom = useChatStore((s) => s.openRoom)
  const netdiskUpload = useChatStore((s) => s.netdiskUpload)
  const netdiskRetry = useChatStore((s) => s.netdiskRetry)
  const netdiskDismiss = useChatStore((s) => s.netdiskDismiss)
  const netdiskRemove = useChatStore((s) => s.netdiskRemove)
  const netdiskSend = useChatStore((s) => s.netdiskSend)

  const fileRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<PreviewSource | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  function onPick(list: FileList) {
    const arr = Array.from(list)
    if (arr.length === 0) return
    if (arr.length > MAX_BATCH) toast.info(`单次最多上传 ${MAX_BATCH} 个文件`)
    for (const f of arr.slice(0, MAX_BATCH)) void netdiskUpload(f)
  }

  async function download(f: StoredNetdiskFile) {
    if (busyId) return
    setBusyId(f.id)
    try {
      const blob = await fetchAndDecrypt({ u: f.url, k: f.keyB64, i: f.ivB64, m: f.mime || undefined })
      saveBlob(blob, f.name)
    } catch {
      toast.error("文件获取失败，请重试")
    } finally {
      setBusyId(null)
    }
  }

  async function sendTo(f: StoredNetdiskFile, roomId: string) {
    try {
      await netdiskSend(f.id, roomId)
      const room = rooms.find((r) => r.id === roomId)
      const session = useChatStore.getState().session
      const target = room ? roomDisplayName(room, session?.id) : "房间"
      toast.success(`已发送至「${target}」`)
      setOpen(false)
      await openRoom(roomId)
    } catch {
      /* attemptDeliver 内部已把失败行保留在房间中，切过去即可看到 */
      setOpen(false)
      await openRoom(roomId)
    }
  }

  const removing = files.find((f) => f.id === confirmId) ?? null

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          // 对话框关闭时顺带清理预览，避免孤儿浮层残留在主界面上
          if (!v) setPreview(null)
          setOpen(v)
        }}
      >
        <DialogContent
          className="cosmic-scroll max-h-[85dvh] overflow-y-auto sm:max-w-lg"
          /* 预览浮层打开期间：拦截一切“外部交互即关闭”的默认行为。
           * 否则点击预览层会被 Radix 判定为对话框外部点击，
           * 导致网盘对话框被连带关闭（直接回到主界面）。 */
          onEscapeKeyDown={(e) => {
            if (preview) e.preventDefault()
          }}
          onPointerDownOutside={(e) => {
            if (preview) e.preventDefault()
          }}
          onInteractOutside={(e) => {
            if (preview) e.preventDefault()
          }}
          onFocusOutside={(e) => {
            if (preview) e.preventDefault()
          }}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cloud className="size-[18px]" style={{ color: "var(--accent-cyan)" }} aria-hidden="true" />
              星域网盘
            </DialogTitle>
            <DialogDescription>
              文件在本机端侧加密后存入星域中转存储；清单与解密要素仅保存在本设备。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 px-1 pb-1">
            {/* 上传入口 */}
            <input
              ref={fileRef}
              type="file"
              multiple
              className="sr-only"
              aria-label="选择要上传的文件"
              onChange={(e) => {
                onPick(e.target.files ?? ({} as FileList))
                e.target.value = ""
              }}
            />
            <button
              type="button"
              className="btn-ghost w-full gap-2"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="size-4" aria-hidden="true" />
              上传文件（单个 ≤ 100 MB）
            </button>

            {/* 进行中的上传任务 */}
            {tasks.map((t) => (
              <TaskRow key={t.id} item={t} onRetry={netdiskRetry} onDismiss={netdiskDismiss} />
            ))}

            {/* 文件清单 */}
            <div
              className="cosmic-scroll max-h-[19rem] space-y-1.5 overflow-y-auto pr-1"
              role="list"
              aria-label="网盘文件列表"
            >
              {files.length === 0 && tasks.length === 0 && (
                <div className="t3 px-3 py-8 text-center text-[12.5px] leading-relaxed">
                  网盘还是空的
                  <br />
                  上传的文件可随时发送给任意房间
                </div>
              )}
              {files.map((f) => {
                const kind = previewKind(f.name, f.mime)
                const canPreview = kind !== "other"
                return (
                  <div
                    key={f.id}
                    className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5"
                    role="listitem"
                  >
                    <div className="msg-file-icon !size-9 !rounded-[10px]" aria-hidden="true">
                      <KindIcon kind={kind} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="t1 truncate text-[13.5px] font-medium" title={f.name}>
                        {f.name}
                      </p>
                      <p className="t3 text-[11px]">
                        {formatBytes(f.size)} · {formatRoomTime(f.uploadedAt)}
                      </p>
                    </div>
                    <div className="flex flex-none items-center gap-0.5">
                      {canPreview && (
                        <button
                          type="button"
                          className="icon-btn !size-8"
                          aria-label={`预览 ${f.name}`}
                          title="预览"
                          onClick={() => setPreview(toSource(f))}
                        >
                          <Eye className="size-4" />
                        </button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="icon-btn !size-8"
                            aria-label={`发送 ${f.name} 到房间`}
                            title="发送到房间"
                          >
                            <SendHorizontal className="size-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuLabel>发送到</DropdownMenuLabel>
                          <div className="cosmic-scroll max-h-56 overflow-y-auto">
                            {rooms.length === 0 && (
                              <p className="t3 px-2 py-1.5 text-[12px]">还没有可发送的目标</p>
                            )}
                            {rooms.map((r) => (
                              <DropdownMenuItem key={r.id} onClick={() => void sendTo(f, r.id)}>
                                {r.kind === "dm" ? (
                                  <Star className="size-4 flex-none" aria-hidden="true" />
                                ) : (
                                  <Hash className="size-4 flex-none" aria-hidden="true" />
                                )}
                                <span className="truncate">
                                  {roomDisplayName(r, useChatStore.getState().session?.id)}
                                </span>
                                {r.id === activeRoomId && (
                                  <span className="t3 ml-auto text-[10px]">当前</span>
                                )}
                              </DropdownMenuItem>
                            ))}
                          </div>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <button
                        type="button"
                        className="icon-btn !size-8"
                        aria-label={`下载 ${f.name}`}
                        title="下载"
                        disabled={busyId === f.id}
                        onClick={() => void download(f)}
                      >
                        {busyId === f.id ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Download className="size-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-btn !size-8 hover:!bg-[color:var(--danger)]/15"
                        aria-label={`移除 ${f.name}`}
                        title="移除"
                        onClick={() => setConfirmId(f.id)}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>

            <p className="t3 px-1 text-[10.5px] leading-relaxed">
              · 密文与密钥分路存储：中转存储只有密文，解密要素只在本机
              <br />· 发送到房间后，成员将收到解密要素并可直接预览 / 下载
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* 预览浮层 */}
      {preview && <MediaPreview source={preview} onClose={() => setPreview(null)} />}

      {/* 移除确认 */}
      <AlertDialog open={!!removing} onOpenChange={(v) => !v && setConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>从网盘移除「{removing?.name ?? ""}」？</AlertDialogTitle>
            <AlertDialogDescription>
              移除后本机将丢失该文件的解密要素，此后无法再预览、下载或发送它（远端密文会在中转存储保留至自然过期）。此操作不可撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[color:var(--danger)] text-white hover:bg-[color:var(--danger)]/85"
              onClick={() => {
                if (removing) void netdiskRemove(removing.id)
                setConfirmId(null)
              }}
            >
              确认移除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function TaskRow({
  item,
  onRetry,
  onDismiss,
}: {
  item: UploadItem
  onRetry: (id: string) => Promise<void>
  onDismiss: (id: string) => void
}) {
  const pct = Math.round(item.progress * 100)
  const statusText =
    item.status === "encrypting"
      ? "端侧加密中…"
      : item.status === "uploading"
        ? `星链传输 ${pct}%`
        : item.status === "finalizing"
          ? "写入清单…"
          : (item.error ?? "传输失败")

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5",
        item.status === "error" && "border-[color:var(--danger)]/40"
      )}
      aria-live="polite"
    >
      <div className="msg-file-icon !size-9 !rounded-[10px]" aria-hidden="true">
        {item.status === "error" ? (
          <X className="size-4 text-[color:var(--danger)]" />
        ) : (
          <Loader2 className="size-4 animate-spin" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="t1 truncate text-[13.5px] font-medium" title={item.name}>
          {item.name}
        </p>
        <div
          className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`上传进度 ${statusText}`}
        >
          <div
            className="h-full rounded-full transition-[width] duration-200"
            style={{
              width:
                item.status === "error"
                  ? "100%"
                  : item.status === "encrypting"
                    ? "6%"
                    : `${Math.max(6, pct)}%`,
              background:
                item.status === "error"
                  ? "rgba(248,113,113,.75)"
                  : "linear-gradient(90deg, var(--accent-cyan), var(--accent-violet))",
            }}
          />
        </div>
        <p className={cn("mt-1 text-[11px]", item.status === "error" ? "text-red-300" : "t3")}>
          {statusText}
        </p>
      </div>
      {item.status === "error" && (
        <div className="flex flex-none gap-1">
          <button
            type="button"
            className="btn-primary !h-7 gap-1 px-3 text-[11.5px]"
            onClick={() => void onRetry(item.id)}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            重试
          </button>
          <button
            type="button"
            className="btn-ghost !h-7 px-3 text-[11.5px]"
            onClick={() => onDismiss(item.id)}
          >
            移除
          </button>
        </div>
      )}
    </div>
  )
}
