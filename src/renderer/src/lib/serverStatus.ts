/** The status bar's words for a server project (remote workspace screens design §2.8): the server, how it is reached,
 *  whether its link is up, the pairing's permission and the branch; while it is down, when the screen was last read. */
import type { ServerLink } from './serverLinks'
import type { BarWarning } from './remoteNow'

export type ServerStatusParts = {
  name: string
  method: 'ssh' | 'direct'
  /** `host-off`: down because the server's Astera is off (R3 gap 2). `disconnected`: this computer disconnected from it
   *  on purpose (remote status design §7.8), which gives no "last read": nothing is being read. `refused`: what answers
   *  there is not it, or no longer takes this pairing (serverLinks.ts). */
  state: 'up' | 'down' | 'host-off' | 'disconnected' | 'refused'
  lastRead: string | null
  permission: 'read-only' | 'full-control'
  branch: string | null
  /** Its disk or its memory is nearly gone (remote status design §7.12): one more item after the link state, and the dot
   *  in the danger colour. Absent when there is none to say. */
  warning?: BarWarning
}

const two = (n: number): string => String(n).padStart(2, '0')

export function serverStatusParts(o: {
  runtimeName: string
  ssh: boolean
  link: ServerLink
  permission: 'read-only' | 'full-control'
  branch: string | null
  now: Date
  /** What the last one-minute read found, if anything. */
  warning?: BarWarning | null
}): ServerStatusParts {
  const at = o.link.down && !o.link.disconnected && o.link.lastReadAt !== null ? new Date(o.link.lastReadAt) : null
  const state: ServerStatusParts['state'] = o.link.disconnected ? 'disconnected' : o.link.down ? (o.link.refused !== undefined ? 'refused' : o.link.hostOff ? 'host-off' : 'down') : 'up'
  return {
    name: o.runtimeName,
    method: o.ssh ? 'ssh' : 'direct',
    state,
    lastRead: at ? `${two(at.getHours())}:${two(at.getMinutes())}` : null,
    permission: o.permission,
    branch: o.branch,
    // Only over a link that is up: what was read before it dropped says nothing of now
    ...(state === 'up' && o.warning ? { warning: o.warning } : {})
  }
}

/** The dot beside the Runtime's name: green while up, the danger colour while a warning stands or the link is down or
 *  its Astera off, grey for a Runtime this computer disconnected from on purpose. */
export function serverDotClass(parts: ServerStatusParts): string {
  if (parts.state === 'disconnected') return 'server-dot'
  if (parts.state !== 'up') return 'server-dot is-down'
  return parts.warning !== undefined ? 'server-dot is-danger' : 'server-dot is-up'
}
