"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  AlertTriangle,
  Download,
  Eye,
  File as FileIcon,
  Film,
  ImageIcon,
  Minus,
  Plus,
  RefreshCw,
  X,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import {
  cachedMediaBlob,
  cachedMediaUrl,
  fetchAndDecrypt,
  formatBytes,
  previewKind,
  saveBlob,
  setCachedMediaUrl,
  type FilePayload,
} from "@/lib/client/fileTransfer"
import { MediaPreview } from "./MediaPreview"

/**
 * 文件消息气泡：图片 / 视频 / 普通文件三态。
 * - 介质为密文直链 + 消息内解密要素：进入视口后拉取 → 端侧解密 → objectURL 展示。
 * - 解密结果按消息 id 缓存（LRU），切换房间/滚动不重复解密。
 * - 图片大图查看（Lightbox）经 createPortal 挂到 document.body：
 *   消息气泡的入场动画 transform 会形成 containing block，若直接在其内
 *   渲染 position:fixed 浮层会错位成“气泡大小”，永远无法全屏。
 * - 文档类（PDF/文本/音频等）通过 MediaPreview 预览。
 */

type MediaState = "idle" | "loading" | "ready" | "error"

/** 消息菜单与文件气泡之间解耦的下载请求事件（detail = 消息 id） */
export const DOWNLOAD_EVENT = "nebula:download-media"

export function requestMediaDownload(msgId: string): void {
  window.dispatchEvent(new CustomEvent(DOWNLOAD_EVENT, { detail: msgId }))
}

export function FileMessage({ msgId, payload }: { msgId: string; payload: FilePayload }) {
  const [state, setState] = useState<MediaState>(() => (cachedMediaUrl(msgId) ? "ready" : "idle"))
  const [objUrl, setObjUrl] = useState<string | null>(() => cachedMediaUrl(msgId) ?? null)
  const [lightbox, setLightbox] = useState(false)
  const [docPreview, setDocPreview] = useState(false)
  const holderRef = useRef<HTMLDivElement>(null)
  const loadStarted = useRef(false)
  const downloading = useRef(false)

  const load = useCallback(async () => {
    if (loadStarted.current) return
    loadStarted.current = true
    setState("loading")
    try {
      const blob = await fetchAndDecrypt(payload)
      const url = URL.createObjectURL(blob)
      setCachedMediaUrl(msgId, url, blob)
      setObjUrl(url)
      setState("ready")
    } catch {
      loadStarted.current = false
      setState("error")
    }
  }, [msgId, payload])

  // 懒加载：进入视口才拉取解密（长历史房间不至于一次性拉全量介质）
  useEffect(() => {
    if (state !== "idle") return
    const el = holderRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            io.disconnect()
            void load()
          }
        }
      },
      { rootMargin: "260px" }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [state, load])

  /**
   * 下载：优先取缓存中的原始 Blob —— 不对 blob: URL 发 fetch
   * （CSP connect-src 不含 blob: 时会被拦截且无回退路径）；
   * 未缓存则现场拉取解密。任何失败都以 toast 显式反馈，绝不静默。
   */
  const download = useCallback(async () => {
    if (downloading.current) return
    downloading.current = true
    try {
      const cached = cachedMediaBlob(msgId)
      if (cached) {
        saveBlob(cached, payload.n)
        return
      }
      const blob = await fetchAndDecrypt(payload)
      saveBlob(blob, payload.n)
    } catch {
      toast.error(`「${payload.n}」下载失败，请重试`)
    } finally {
      downloading.current = false
    }
  }, [msgId, payload])

  // 消息菜单“下载”入口：MessageRow 的 DropdownMenu 经 CustomEvent 解耦触发
  useEffect(() => {
    const onReq = (e: Event) => {
      if ((e as CustomEvent<string>).detail === msgId) void download()
    }
    window.addEventListener(DOWNLOAD_EVENT, onReq)
    return () => window.removeEventListener(DOWNLOAD_EVENT, onReq)
  }, [msgId, download])

  if (payload.t === "image") {
    return (
      <>
        <div ref={holderRef} className="msg-media">
          {state === "ready" && objUrl ? (
            <button
              type="button"
              className="block w-full cursor-zoom-in"
              onClick={() => setLightbox(true)}
              aria-label={`查看图片 ${payload.n}`}
            >
              <img
                src={objUrl}
                alt={payload.n}
                className="msg-media-img"
                width={payload.w || undefined}
                height={payload.h || undefined}
              />
            </button>
          ) : (
            <MediaPending state={state} kind="image" name={payload.n} onRetry={load} />
          )}
        </div>
        {lightbox && objUrl && (
          <Lightbox url={objUrl} name={payload.n} onClose={() => setLightbox(false)} onDownload={download} />
        )}
      </>
    )
  }

  if (payload.t === "video") {
    return (
      <div ref={holderRef} className="msg-media">
        {state === "ready" && objUrl ? (
          <video src={objUrl} controls preload="metadata" className="msg-media-video" />
        ) : (
          <MediaPending state={state} kind="video" name={payload.n} onRetry={load} />
        )}
      </div>
    )
  }

  // 普通文件：卡片 + 下载（不自动拉取，点击才解密）；文档类支持预览
  const kind = previewKind(payload.n, payload.m)
  return (
    <>
      <div ref={holderRef} className="msg-file-card" role="group" aria-label={`文件 ${payload.n}`}>
        <div className="msg-file-icon" aria-hidden="true">
          <FileIcon className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-[color:var(--text-1)]" title={payload.n}>
            {payload.n}
          </p>
          <p className="t3 text-[11.5px]">{formatBytes(payload.s)} · 端侧加密</p>
          {state === "error" && (
            <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--warn, #e8a44c)" }}>
              介质获取失败
              <button type="button" className="ml-1 underline underline-offset-2" onClick={() => void load()}>
                重试
              </button>
            </p>
          )}
        </div>
        {kind !== "other" && (
          <button
            type="button"
            className="icon-btn flex-none"
            aria-label={`预览 ${payload.n}`}
            title="预览"
            onClick={() => setDocPreview(true)}
          >
            <Eye className="size-[18px]" />
          </button>
        )}
        <button
          type="button"
          className="icon-btn flex-none"
          aria-label={`下载 ${payload.n}`}
          onClick={() => void download()}
        >
          <Download className="size-[18px]" />
        </button>
      </div>
      {docPreview && (
        <MediaPreview
          source={{ n: payload.n, s: payload.s, m: payload.m, u: payload.u, k: payload.k, i: payload.i }}
          onClose={() => setDocPreview(false)}
        />
      )}
    </>
  )
}

function MediaPending({
  state,
  kind,
  name,
  onRetry,
}: {
  state: MediaState
  kind: "image" | "video"
  name: string
  onRetry: () => void
}) {
  const [pct, setPct] = useState(0)

  // 纯视觉：解密中给一个缓慢推进的伪进度，避免长时间 0% 的"死感"
  useEffect(() => {
    if (state !== "loading") return
    const t = setInterval(() => {
      setPct((p) => (p < 92 ? p + Math.random() * 6 : p))
    }, 220)
    return () => clearInterval(t)
  }, [state])

  if (state === "error") {
    return (
      <div className="msg-media-pending" role="alert">
        <AlertTriangle className="size-5" aria-hidden="true" />
        <span className="text-[12.5px]">{name} 解密获取失败</span>
        <button
          type="button"
          className="btn-primary !h-8 gap-1.5 px-3 text-[12px]"
          onClick={onRetry}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          重试
        </button>
      </div>
    )
  }

  return (
    <div className="msg-media-pending" aria-busy={state === "loading"}>
      <span className="shimmer-box" aria-hidden="true">
        {kind === "image" ? <ImageIcon className="size-5" /> : <Film className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="t2 truncate text-[12.5px]">{name}</p>
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
          <div
            className={cn("h-full rounded-full transition-[width] duration-200")}
            style={{
              width: `${state === "loading" ? Math.min(96, 8 + pct) : 8}%`,
              background: "linear-gradient(90deg, var(--accent-cyan), var(--accent-violet))",
            }}
          />
        </div>
        <p className="t3 mt-1 text-[10.5px]">{state === "loading" ? "正在解密…" : "待解密"}</p>
      </div>
    </div>
  )
}

/* ---------------- 大图查看（全屏 + 缩放 + 拖拽平移） ---------------- */

const MIN_SCALE = 1
const MAX_SCALE = 12

function Lightbox({
  url,
  name,
  onClose,
  onDownload,
}: {
  url: string
  name: string
  onClose: () => void
  onDownload: () => void
}) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = ""
    }
  }, [onClose])

  const fit = useCallback(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  /** 1:1 原始像素（图小于视口时等同于适应） */
  const actual = useCallback(() => {
    const img = imgRef.current
    if (!img || !img.naturalWidth || !img.clientWidth) return
    setScale(Math.max(1, img.naturalWidth / img.clientWidth))
    setOffset({ x: 0, y: 0 })
  }, [])

  function zoomBy(factor: number) {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor))
    setScale(next)
    if (next <= MIN_SCALE + 0.001) setOffset({ x: 0, y: 0 })
  }

  // 滚轮缩放（需 preventDefault，必须以非被动方式挂载）
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      setScale((s) => {
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s * factor))
        return next
      })
    }
    stage.addEventListener("wheel", onWheel, { passive: false })
    return () => stage.removeEventListener("wheel", onWheel)
  }, [])

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { px: e.clientX, py: e.clientY, ox: offset.x, oy: offset.y }
    setDragging(true)
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = drag.current
    if (!d) return
    setOffset({ x: d.ox + (e.clientX - d.px), y: d.oy + (e.clientY - d.py) })
  }

  function onPointerUp() {
    drag.current = null
    setDragging(false)
  }

  // 仅在用户交互后挂载（浏览器环境），document 一定可用，直接 Portal
  return createPortal(
    <div
      ref={stageRef}
      className="animate-in fade-in pointer-events-auto fixed inset-0 z-[75] flex touch-none flex-col bg-black/92 backdrop-blur-sm duration-150"
      role="dialog"
      aria-modal="true"
      aria-label={`查看 ${name}`}
      onClick={(e) => {
        if (e.target === stageRef.current) onClose()
      }}
    >
      {/* 顶栏：文件名 + 缩放控件 + 操作 */}
      <div
        className="flex items-center gap-1.5 border-b border-white/10 px-4 py-2.5"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="t2 mr-auto max-w-[38vw] truncate text-[12.5px]">{name}</p>
        <button
          type="button"
          className="icon-btn !size-8 !bg-white/10"
          aria-label="缩小"
          title="缩小"
          disabled={scale <= MIN_SCALE + 0.001}
          onClick={() => zoomBy(1 / 1.25)}
        >
          <Minus className="size-4" />
        </button>
        <span className="t3 w-12 text-center text-[11.5px] tabular-nums">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          className="icon-btn !size-8 !bg-white/10"
          aria-label="放大"
          title="放大"
          disabled={scale >= MAX_SCALE}
          onClick={() => zoomBy(1.25)}
        >
          <Plus className="size-4" />
        </button>
        <button
          type="button"
          className="btn-ghost !h-8 !px-3 text-[11.5px]"
          onClick={() => (scale > 1.01 ? fit() : actual())}
        >
          {scale > 1.01 ? "适应屏幕" : "原始大小"}
        </button>
        <button type="button" className="icon-btn !size-8 !bg-white/10" aria-label="下载原图" onClick={onDownload}>
          <Download className="size-4" />
        </button>
        <button type="button" className="icon-btn !size-8 !bg-white/10" aria-label="关闭" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>

      {/* 舞台：图片（可拖拽平移 / 双击切换 1:1） */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <img
          ref={imgRef}
          src={url}
          alt={name}
          draggable={false}
          className={cn(
            "max-h-[84vh] max-w-[95vw] select-none rounded-lg object-contain shadow-2xl",
            dragging ? "cursor-grabbing" : scale > 1.01 ? "cursor-grab" : "cursor-zoom-in"
          )}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transformOrigin: "center center",
            transition: dragging ? "none" : "transform 130ms ease-out",
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={() => (scale > 1.01 ? fit() : actual())}
        />
      </div>

      <p className="t3 pb-3 text-center text-[10.5px]">
        滚轮缩放 · 拖拽平移 · 双击切换原始大小 / 适应屏幕
      </p>
    </div>,
    document.body
  )
}
