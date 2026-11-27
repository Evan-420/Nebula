"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { AlertTriangle, Download, FileQuestion, Loader2, Music, RefreshCw, X } from "lucide-react"
import { toast } from "sonner"
import {
  fetchAndDecrypt,
  formatBytes,
  previewKind,
  saveBlob,
  type PreviewKind,
} from "@/lib/client/fileTransfer"

/**
 * 通用文档/媒体预览浮层（星域网盘与消息气泡共用）：
 * - 图片 / 视频 / 音频 / PDF / 纯文本 内嵌预览，其余格式提示下载；
 * - 介质仍为密文直链，拉取后在本机解密成 objectURL 再渲染；
 * - 经 createPortal 挂到 document.body —— 规避消息气泡动画 transform
 *   形成的 containing block 导致 fixed 浮层错位的问题；
 * - pointer-events-auto：Radix 对话框打开时会把 body 置为 pointer-events:none，
 *   若不显式恢复，本浮层会继承 none —— 点击穿透到下层对话框
 *   （既无法操作预览，还会误关下层对话框），因此必须显式重新启用。
 */

export interface PreviewSource {
  n: string
  s: number
  m?: string
  u: string
  k: string
  i: string
}

const MAX_TEXT_PREVIEW = 2 * 1024 * 1024

const KIND_LABEL: Record<PreviewKind, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  pdf: "PDF 文档",
  text: "文本",
  other: "文件",
}

export function MediaPreview({ source, onClose }: { source: PreviewSource; onClose: () => void }) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")
  const [objUrl, setObjUrl] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const blobRef = useRef<Blob | null>(null)
  const downloading = useRef(false)

  const kind = previewKind(source.n, source.m)
  // 文本超限：不在线渲染，按“其他”处理（提示下载查看）
  const effKind: PreviewKind = kind === "text" && source.s > MAX_TEXT_PREVIEW ? "other" : kind

  useEffect(() => {
    let cancelled = false
    let url: string | null = null
    setState("loading")
    setText(null)
    blobRef.current = null
    ;(async () => {
      try {
        const blob = await fetchAndDecrypt({ u: source.u, k: source.k, i: source.i, m: source.m })
        if (cancelled) return
        blobRef.current = blob
        if (effKind === "text") {
          setText(await blob.text())
          if (cancelled) return
        } else {
          url = URL.createObjectURL(blob)
          if (cancelled) {
            URL.revokeObjectURL(url)
            return
          }
          setObjUrl(url)
        }
        setState("ready")
      } catch {
        if (!cancelled) setState("error")
      }
    })()
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [source.u, source.k, source.i, source.m, effKind, nonce])

  // 关闭时回收 objectURL
  useEffect(() => {
    return () => {
      if (objUrl) URL.revokeObjectURL(objUrl)
    }
  }, [objUrl])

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
  function download() {
    if (downloading.current) return
    downloading.current = true
    try {
      const blob = blobRef.current
      if (blob) {
        saveBlob(blob, source.n)
      } else {
        void fetchAndDecrypt({ u: source.u, k: source.k, i: source.i, m: source.m })
          .then((b) => saveBlob(b, source.n))
          .catch(() => toast.error(`「${source.n}」下载失败，请重试`))
      }
    } finally {
      downloading.current = false
    }
  }

  if (typeof document === "undefined") return null

  return createPortal(
    <div
      className="animate-in fade-in pointer-events-auto fixed inset-0 z-[80] flex flex-col bg-black/92 backdrop-blur-sm duration-150"
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${source.n}`}
      onClick={onClose}
    >
      {/* 顶栏：文件名 + 操作 */}
      <div
        className="flex items-center gap-3 border-b border-white/10 px-4 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <p className="t1 truncate text-[14px] font-semibold" title={source.n}>
            {source.n}
          </p>
          <p className="t3 text-[11px]">
            {formatBytes(source.s)} · {KIND_LABEL[kind]} · 端侧加密
          </p>
        </div>
        <button type="button" className="icon-btn !bg-white/10" aria-label="下载" onClick={download}>
          <Download className="size-5" />
        </button>
        <button type="button" className="icon-btn !bg-white/10" aria-label="关闭预览" onClick={onClose}>
          <X className="size-5" />
        </button>
      </div>

      {/* 主体：按类型渲染 */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4" onClick={(e) => e.stopPropagation()}>
        {state === "loading" && (
          <div className="flex flex-col items-center gap-3" role="status">
            <Loader2 className="size-7 animate-spin text-white/70" aria-hidden="true" />
            <p className="t2 text-[13px]">正在解密获取…</p>
          </div>
        )}
        {state === "error" && (
          <div className="flex flex-col items-center gap-3" role="alert">
            <AlertTriangle className="size-7 text-amber-300" aria-hidden="true" />
            <p className="t2 text-[13px]">介质获取失败，请稍后重试</p>
            <button
              type="button"
              className="btn-primary !h-9 gap-1.5 px-4 text-[12.5px]"
              onClick={() => setNonce((n) => n + 1)}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              重试
            </button>
          </div>
        )}
        {state === "ready" && effKind === "image" && objUrl && (
          <img src={objUrl} alt={source.n} className="max-h-[76vh] max-w-[94vw] rounded-lg object-contain shadow-2xl" />
        )}
        {state === "ready" && effKind === "video" && objUrl && (
          <video src={objUrl} controls autoPlay className="max-h-[76vh] max-w-[94vw] rounded-lg shadow-2xl" />
        )}
        {state === "ready" && effKind === "audio" && objUrl && (
          <div className="flex w-[min(560px,92vw)] flex-col items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-8">
            <Music className="size-10 text-white/70" aria-hidden="true" />
            <p className="t1 max-w-full truncate text-[14px]">{source.n}</p>
            <audio src={objUrl} controls className="w-full" />
          </div>
        )}
        {state === "ready" && effKind === "pdf" && objUrl && (
          <iframe
            src={objUrl}
            title={`PDF 预览 ${source.n}`}
            className="h-[76vh] w-[min(1000px,94vw)] rounded-lg bg-white shadow-2xl"
          />
        )}
        {state === "ready" && effKind === "text" && text !== null && (
          <pre className="cosmic-scroll max-h-[72vh] w-[min(920px,94vw)] overflow-auto whitespace-pre-wrap rounded-xl border border-white/10 bg-black/45 p-5 font-mono text-[12.5px] leading-relaxed text-[color:var(--text-1)]">
            {text}
          </pre>
        )}
        {state === "ready" && effKind === "other" && (
          <div className="flex w-[min(420px,92vw)] flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-8 text-center">
            <FileQuestion className="size-10 text-white/60" aria-hidden="true" />
            <p className="t1 text-[14px] font-semibold">{source.n}</p>
            <p className="t3 text-[12px] leading-relaxed">
              该格式暂不支持在线预览
              {kind === "text" ? "（文本过大）" : ""}，可下载后查看
            </p>
            <button type="button" className="btn-primary !h-9 gap-1.5 px-4 text-[12.5px]" onClick={download}>
              <Download className="size-3.5" aria-hidden="true" />
              下载文件
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
