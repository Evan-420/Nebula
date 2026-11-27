// 通知本机 chat-relay 中继（Cloudflare 版对应向 Durable Object 投递内部事件）。
// 中继离线时静默降级：成员会在下次 WebSocket 重连时重新拉取房间列表，不丢功能。
import { INTERNAL_KEY, RELAY_INTERNAL_URL } from "./secrets"

export interface RelayNotifyEvent {
  type: string
  [key: string]: unknown
}

export async function notifyRelay(userIds: string[], event: RelayNotifyEvent = { type: "rooms_updated" }): Promise<void> {
  if (userIds.length === 0) return
  try {
    await fetch(`${RELAY_INTERNAL_URL}/internal/notify`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-key": INTERNAL_KEY,
      },
      body: JSON.stringify({ userIds, event }),
      signal: AbortSignal.timeout(3000),
    })
  } catch {
    // 中继不可达：非致命
  }
}
