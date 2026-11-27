"use client"

import { cn } from "@/lib/utils"
import { useChatStore } from "@/lib/client/store"
import { AdminPanel } from "./AdminPanel"
import { AboutDialog } from "./AboutDialog"
import { ChatPane } from "./ChatPane"
import { CreateRoomDialog } from "./CreateRoomDialog"
import { FriendsDialog } from "./FriendsDialog"
import { NetdiskDialog } from "./NetdiskDialog"
import { RoomManageDialog } from "./RoomManageDialog"
import { SettingsDialog } from "./SettingsDialog"
import { Sidebar } from "./Sidebar"

export function MainShell() {
  const sidebarOpen = useChatStore((s) => s.sidebarOpen)
  const setSidebarOpen = useChatStore((s) => s.setSidebarOpen)

  return (
    <div className="app-shell view-in">
      <div className="app-grid">
        {sidebarOpen && (
          <div
            className="sidebar-backdrop md:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}
        <aside className={cn("sidebar-outer", sidebarOpen && "open")} aria-label="房间与账户">
          <Sidebar />
        </aside>
        <section className="chat-pane glass" aria-label="聊天区">
          <ChatPane />
        </section>
      </div>

      <CreateRoomDialog />
      <FriendsDialog />
      <NetdiskDialog />
      <RoomManageDialog />
      <AdminPanel />
      <SettingsDialog />
      <AboutDialog />
    </div>
  )
}
