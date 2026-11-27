"use client"

import { useRef, useState } from "react"
import { DownloadCloud, FileUp, Loader2, ShieldAlert } from "lucide-react"
import { toast } from "sonner"
import { useChatStore } from "@/lib/client/store"

/**
 * 数据导出 / 导入（设置-数据分区）：
 * - 导出：全部房间本地消息（解密为明文后）+ 网盘清单 → AES-256-GCM 口令加密容器下载；
 * - 导入：选择容器 + 口令 → 解密合并（同 id 跳过，保住本机撤回/删除状态）；
 * - 口令仅本次使用，不与账户密码绑定（避免弱密码连带削弱备份）。
 */
export function DataTransfer() {
  const exportData = useChatStore((s) => s.exportData)
  const importData = useChatStore((s) => s.importData)

  const fileRef = useRef<HTMLInputElement>(null)
  const [exportPw, setExportPw] = useState("")
  const [importPw, setImportPw] = useState("")
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<"export" | "import" | null>(null)

  async function doExport(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (exportPw.length < 8) {
      toast.error("导出口令至少 8 位")
      return
    }
    setBusy("export")
    try {
      await exportData(exportPw)
      setExportPw("")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出失败")
    } finally {
      setBusy(null)
    }
  }

  async function doImport(e: React.FormEvent) {
    e.preventDefault()
    if (busy || !pickedFile) return
    if (importPw.length < 8) {
      toast.error("请输入导出时设置的口令")
      return
    }
    setBusy("import")
    try {
      await importData(pickedFile, importPw)
      setImportPw("")
      setPickedFile(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导入失败")
    } finally {
      setBusy(null)
    }
  }

  return (
    <section>
      <p className="t1 mb-2.5 text-[13.5px] font-medium">数据导出 / 导入</p>
      <div className="space-y-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
        {/* 导出 */}
        <form onSubmit={doExport} className="space-y-2">
          <div className="flex items-center gap-2">
            <DownloadCloud className="t3 size-4 flex-none" aria-hidden="true" />
            <p className="t2 text-[12.5px] font-medium">导出聊天记录与网盘清单</p>
          </div>
          <div className="flex gap-2">
            <input
              className="field no-icon !h-9 flex-1"
              type="password"
              placeholder="设置备份口令（≥8 位）"
              value={exportPw}
              onChange={(e) => setExportPw(e.target.value)}
              aria-label="导出口令"
              autoComplete="new-password"
              disabled={busy !== null}
            />
            <button
              type="submit"
              className="btn-primary !h-9 gap-1.5 px-3.5 text-[12px]"
              disabled={busy !== null || exportPw.length < 8}
            >
              {busy === "export" && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              导出
            </button>
          </div>
          <p className="t3 text-[11px] leading-relaxed">
            全部本地消息 + 网盘清单打包为单个加密文件（AES-256-GCM）。口令丢失无法找回，请妥善保管。
          </p>
        </form>

        <div className="border-t border-white/[0.06]" />

        {/* 导入 */}
        <form onSubmit={doImport} className="space-y-2">
          <div className="flex items-center gap-2">
            <FileUp className="t3 size-4 flex-none" aria-hidden="true" />
            <p className="t2 text-[12.5px] font-medium">导入备份文件</p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".nebula,application/octet-stream"
            className="sr-only"
            aria-label="选择备份文件"
            onChange={(e) => {
              setPickedFile(e.target.files?.[0] ?? null)
              e.target.value = ""
            }}
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-ghost !h-9 flex-1 gap-1.5 text-[12px]"
              disabled={busy !== null}
              onClick={() => fileRef.current?.click()}
            >
              <FileUp className="size-3.5" aria-hidden="true" />
              {pickedFile ? pickedFile.name : "选择 .nebula 备份文件"}
            </button>
            <button
              type="submit"
              className="btn-primary !h-9 gap-1.5 px-3.5 text-[12px]"
              disabled={busy !== null || !pickedFile || importPw.length < 8}
            >
              {busy === "import" && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              导入
            </button>
          </div>
          <input
            className="field no-icon !h-9 w-full"
            type="password"
            placeholder="备份口令"
            value={importPw}
            onChange={(e) => setImportPw(e.target.value)}
            aria-label="备份口令"
            autoComplete="off"
            disabled={busy !== null || !pickedFile}
          />
          <p className="t3 text-[11px] leading-relaxed">
            已存在的消息不会被覆盖（保住本机撤回与删除状态）；导入后自动刷新当前房间。
          </p>
        </form>

        <div className="flex items-start gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-2.5">
          <ShieldAlert className="mt-0.5 size-3.5 flex-none text-amber-300" aria-hidden="true" />
          <p className="t3 text-[11px] leading-relaxed">
            备份文件内为明文聊天记录（解密后再加密），请存放在安全位置；聊天记录仅存于本地浏览器，
            换设备请用导出 / 导入迁移。
          </p>
        </div>
      </div>
    </section>
  )
}
