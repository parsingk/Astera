/** The status bar's words for a server project (remote workspace screens design §2.8): the server, how it is reached,
 *  whether its link is up, the pairing's permission and the branch; while it is down, when the screen was last read. */
import type { ServerLink } from './serverLinks'

export type ServerStatusParts = {
  name: string
  method: 'ssh' | 'direct'
  /** `host-off`: down because the server's Astera is off (R3 gap 2). `disconnected`: this computer disconnected from it
   *  on purpose (remote status design §7.8), which gives no "last read": nothing is being read. */
  state: 'up' | 'down' | 'host-off' | 'disconnected'
  lastRead: string | null
  permission: 'read-only' | 'full-control'
  branch: string | null
}

const two = (n: number): string => String(n).padStart(2, '0')

export function serverStatusParts(o: {
  runtimeName: string
  ssh: boolean
  link: ServerLink
  permission: 'read-only' | 'full-control'
  branch: string | null
  now: Date
}): ServerStatusParts {
  const at = o.link.down && !o.link.disconnected && o.link.lastReadAt !== null ? new Date(o.link.lastReadAt) : null
  return {
    name: o.runtimeName,
    method: o.ssh ? 'ssh' : 'direct',
    state: o.link.disconnected ? 'disconnected' : o.link.down ? (o.link.hostOff ? 'host-off' : 'down') : 'up',
    lastRead: at ? `${two(at.getHours())}:${two(at.getMinutes())}` : null,
    permission: o.permission,
    branch: o.branch
  }
}
