// What an update changes (PE-D part 2b, spec §5.2): the permissions and origins the incoming version newly asks for or no
// longer asks for, a trust level or publisher that changes, whether it goes back to an older version, and the grant an
// approval that grants nothing new carries over. "Asked for" is what each version's manifest asks for, never the grant:
// a permission asked before and withheld is not new, and stays withheld (2d final review I2).
import type { PluginManifest } from '../../core/plugins/manifest'
import type { OriginGrant } from '../../core/plugins/broker'
import { compareVersions } from '../../core/plugins/catalog'

export type TrustLevel = 'declarative' | 'restricted-ui' | 'trusted'

/** declarative < restricted-ui < trusted; a level this Astera does not know counts as trusted code. */
export const trustRank = (t: string): number => (t === 'declarative' ? 0 : t === 'restricted-ui' ? 1 : 2)

type Access = 'read' | 'send'

export interface UpdateChange {
  newPermissions: string[]
  removedPermissions: string[]
  /** `widened`: declared before as read, now as send. */
  newOrigins: { origin: string; access: Access; widened?: true }[]
  removedOrigins: { origin: string; access: Access }[]
  trust?: { from: string; to: string; raised: boolean }
  publisher?: { from: string; to: string }
  downgrade?: true
  /** The installed copy's manifest could not be read, so nothing could be compared: a person decides (final review I3). */
  unreadable?: true
  /** What an approval that grants nothing new grants: what was granted that the incoming version still asks for, and
   *  `origin:<origin>` for each origin grant it still declares. */
  carried: string[]
  /** On a downgrade, the newest backup taken from the incoming version (the manager adds it). */
  backup?: { version: string; at: number }
  /** Agent tools the incoming version declares that the installed one did not (plugin agent tools design §1). */
  newTools?: string[]
  /** Agent tools that read before and change things now. */
  toolsNowChange?: string[]
}

/** What installing `after` over the installed copy (`before`, null when it cannot be read: then everything is new) changes. */
export function updateChange(
  before: PluginManifest | null,
  after: PluginManifest,
  installed: { version: string; granted: readonly string[]; origins?: readonly OriginGrant[]; publisher?: string },
  incomingPublisher?: string
): UpdateChange {
  const asked = (before?.permissions ?? []) as string[]
  const asks = after.permissions as string[]
  const declared = before?.network?.origins ?? []
  const declares = after.network?.origins ?? []
  const newOrigins: UpdateChange['newOrigins'] = []
  for (const o of declares) {
    const was = declared.find((d) => d.origin === o.origin)
    if (!was) newOrigins.push({ origin: o.origin, access: o.access })
    else if (was.access === 'read' && o.access === 'send') newOrigins.push({ origin: o.origin, access: 'send', widened: true })
  }
  const carried = [
    ...asks.filter((p) => installed.granted.includes(p)),
    // An origin grant goes on only where the installed copy was read: otherwise every origin is new anyway
    ...(before === null ? [] : (installed.origins ?? []).filter((g) => declares.some((o) => o.origin === g.origin)).map((g) => `origin:${g.origin}`))
  ]
  const trustFrom = before?.trust
  const toolsBefore = before?.agentTools ?? []
  const newTools = (after.agentTools ?? []).filter((t) => !toolsBefore.some((b) => b.name === t.name)).map((t) => t.name)
  const toolsNowChange = (after.agentTools ?? []).filter((t) => t.effect === 'change' && toolsBefore.some((b) => b.name === t.name && b.effect === 'read')).map((t) => t.name)
  return {
    newPermissions: asks.filter((p) => !asked.includes(p)),
    removedPermissions: asked.filter((p) => !asks.includes(p)),
    newOrigins,
    removedOrigins: declared.filter((d) => !declares.some((o) => o.origin === d.origin)).map((d) => ({ origin: d.origin, access: d.access })),
    ...(trustFrom !== undefined && trustFrom !== after.trust ? { trust: { from: trustFrom, to: after.trust, raised: trustRank(after.trust) > trustRank(trustFrom) } } : {}),
    ...(installed.publisher !== undefined && incomingPublisher !== undefined && installed.publisher !== incomingPublisher
      ? { publisher: { from: installed.publisher, to: incomingPublisher } }
      : {}),
    ...(compareVersions(after.version, installed.version) < 0 ? { downgrade: true as const } : {}),
    ...(before === null ? { unreadable: true as const } : {}),
    ...(newTools.length > 0 ? { newTools } : {}),
    ...(toolsNowChange.length > 0 ? { toolsNowChange } : {}),
    carried
  }
}

/** Why an update needs a person's yes, one reason each: what it newly asks for, a trust level or publisher it changes.
 *  Empty when it changes none of these. */
export function deltaReasons(c: UpdateChange): string[] {
  return [
    ...(c.unreadable ? ['the installed copy cannot be read'] : []),
    ...c.newPermissions.map((p) => `new permission ${p}`),
    ...c.newOrigins.map((o) => (o.widened ? `send access to ${o.origin}` : `new origin ${o.origin} (${o.access})`)),
    ...(c.trust ? [`trust level ${c.trust.from} to ${c.trust.to}`] : []),
    ...(c.publisher ? [`publisher ${c.publisher.from} to ${c.publisher.to}`] : []),
    ...(c.newTools ?? []).map((t) => `new agent tool ${t}`),
    ...(c.toolsNowChange ?? []).map((t) => `agent tool ${t} now changes things`)
  ]
}
