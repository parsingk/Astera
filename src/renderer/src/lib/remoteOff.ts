// A remote whose row says that its Astera is off is asked again while the row can be seen: nothing else asks it, so the
// row, and a log open over SSH, would say so until somebody pressed 확인 (remote logs and diagnosis design §5.7).
import { NOW_FAILED_POLL_MS } from './remoteNow'

export function createOffWatch(d: {
  ids: readonly string[]
  /** Whether it answers now. */
  ping(id: string): Promise<boolean>
  /** One of them is back: the list is read again, and with it who is watched. */
  back(): void
  sleep(ms: number): Promise<void>
  /** The window is hidden: nobody is asked meanwhile. */
  paused(): boolean
}): { stop(): void } {
  let stopped = false
  void (async () => {
    while (!stopped) {
      await d.sleep(NOW_FAILED_POLL_MS)
      if (stopped || d.paused()) continue
      const on = await Promise.all(d.ids.map((id) => d.ping(id).catch(() => false)))
      if (!stopped && on.includes(true)) d.back()
    }
  })()
  return { stop: () => void (stopped = true) }
}
