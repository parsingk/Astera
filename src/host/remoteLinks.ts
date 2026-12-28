// The Host's own links to paired computers, for the Tasks of a Job that run there (several-remotes design §11). At most two a
// computer: one signs in as an agent, for everything the Job does, so the rules a Runtime has for agents hold for it; one
// signs in as a person, and is opened only to deliver a person's answer. Both close when idle, as every controller link does.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { RemoteError } from '../core/remote/client'
import type { ClientInfo, HelloFrame } from '../core/remote/frames'
import { openRemoteLink, targetOf, type RemoteAnswer, type RemoteLink, type RemoteTarget } from '../core/remote/link'
import { disconnectedMessage, factsNoter, openRuntimeRegistry, registryStamp, seenRecorder, type RuntimeProfile, type RuntimeRegistry } from '../core/runtimes/registry'
import { openSecretStore } from '../core/secrets/secretStore'

export interface RemoteLinks {
  /** One call. Never throws: a pairing that is gone or cut, and a computer that did not answer within the link's own minute,
   *  are the error it answers. Sent without a request id: a placement's key makes each of these calls one that may be sent
   *  again, and the Runtime keeps no receipt of a bundle. */
  call(runtimeId: string, cmd: string, args: Record<string, unknown>, o?: { as?: 'person'; timeoutMs?: number }): Promise<RemoteAnswer | RemoteError>
  /** The Astera the computer said it is, when it last said hello; from before this process, if not to it. */
  versionOf(runtimeId: string): string | undefined
  /** When this profile last reached it, to the minute, from before this process too. Null when it never did, or does not read. */
  seenAt(runtimeId: string): Promise<string | null>
  /** What the person calls the computer. Its id when the pairing is gone or does not read. */
  nameOf(runtimeId: string): Promise<string>
  /** Every pairing of this profile, with what its computer last said of itself. Asks none of them. */
  paired(): Promise<PairedComputer[]>
  close(): void
}

export interface PairedComputer {
  runtimeId: string
  name: string
  permission: RuntimeProfile['permission']
  disconnected: boolean
  /** Absent before it first said hello. */
  version?: string
  os?: string
  capabilities?: readonly string[]
}

interface Held {
  link: RemoteLink
  pairing: string
  stamp: string | null
  seen(): Promise<void>
}

export function createRemoteLinks(a: {
  profileDir: string
  version: string
  /** Test seams: the controller link for a target, and the pairings of this profile. */
  open?: typeof openRemoteLink
  registry?(): Promise<RuntimeRegistry>
}): RemoteLinks {
  const dir = path.join(a.profileDir, 'runtimes')
  /** Opened once: opening takes the store's lock and sweeps it (main/remote/runtimes.ts). */
  let registry: Promise<RuntimeRegistry> | null = null
  const reg = (): Promise<RuntimeRegistry> => {
    registry ??= (a.registry ?? (() => openRuntimeRegistry(openSecretStore({ dir, profileDir: a.profileDir }))))().catch((e: unknown) => {
      registry = null
      throw e
    })
    return registry
  }
  const held = new Map<string, Held>()
  /** What each said in its last hello to this process: later than the profile's own copy. */
  const said = new Map<string, HelloFrame>()
  const versions = new Map<string, string>()
  let closed = false

  const drop = (runtimeId: string): void => {
    for (const id of [`agent ${runtimeId}`, `person ${runtimeId}`]) {
      held.get(id)?.link.close()
      held.delete(id)
    }
  }

  const linkFor = async (runtimeId: string, as: 'agent' | 'person'): Promise<Held | RemoteError> => {
    const id = `${as} ${runtimeId}`
    // A pairing always rewrites the registry file: while it is unchanged a held link is still the pairing's
    const stamp = await registryStamp(dir)
    const was = held.get(id)
    if (was && stamp !== null && was.stamp === stamp) return was
    const r = await reg()
    const found: RuntimeProfile | undefined = (await r.list()).find((p) => p.runtimeId === runtimeId)
    const token = found && !found.disconnected ? await r.token(runtimeId) : null
    if (!found || token === null) {
      drop(runtimeId)
      return found?.disconnected
        ? new RemoteError('RUNTIME_DISCONNECTED', disconnectedMessage(found))
        : new RemoteError('RUNTIME_NOT_FOUND', found ? `${found.name} has no token on this computer` : `no paired Runtime has the id ${runtimeId}`)
    }
    if (found.facts && !versions.has(runtimeId)) versions.set(runtimeId, found.facts.asteraVersion)
    const pairing = `${found.address}:${found.port}:${found.fingerprint}:${createHash('sha256').update(token).digest('hex')}:${JSON.stringify(found.ssh ?? null)}`
    // Another call may have opened it while this one read
    const kept = held.get(id)
    if (kept?.pairing === pairing) {
      kept.stamp = stamp
      return kept
    }
    if (closed) return new RemoteError('RUNTIME_OFFLINE', 'this Astera Host is leaving')
    kept?.link.close()
    const target: RemoteTarget = targetOf(found, token, a.profileDir)
    const client: ClientInfo = { name: 'astera host', version: a.version, surface: as === 'person' ? 'desktop' : 'mcp' }
    const note = factsNoter(r, runtimeId, found.facts)
    const onHello = (h: HelloFrame): void => {
      said.set(runtimeId, h)
      versions.set(runtimeId, h.asteraVersion)
      void note(h)
    }
    // Asked before every dial: a call that waits does not dial again once the person disconnected it
    const mayDial = async (): Promise<RemoteError | null> => {
      const now = (await r.list()).find((p) => p.runtimeId === runtimeId)
      return now?.disconnected ? new RemoteError('RUNTIME_DISCONNECTED', disconnectedMessage(now)) : null
    }
    const mine: Held = { link: (a.open ?? openRemoteLink)({ target, client, onHello, mayDial }), pairing, stamp, seen: seenRecorder(r, runtimeId, found.lastSeenAt) }
    held.set(id, mine)
    return mine
  }

  return {
    async call(runtimeId, cmd, args, o = {}) {
      try {
        const l = await linkFor(runtimeId, o.as ?? 'agent')
        if (l instanceof RemoteError) return l
        const r = await l.link.call(cmd, args, o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {})
        if (!(r instanceof RemoteError)) void l.seen()
        return r
      } catch (e) {
        // The registry did not read: a disk or a lock, which passes
        return new RemoteError('RUNTIME_OFFLINE', `the paired computers of this profile could not be read: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
    versionOf: (runtimeId) => versions.get(runtimeId),
    async seenAt(runtimeId) {
      try {
        return (await (await reg()).list()).find((p) => p.runtimeId === runtimeId)?.lastSeenAt ?? null
      } catch {
        return null
      }
    },
    async nameOf(runtimeId) {
      try {
        return (await (await reg()).list()).find((p) => p.runtimeId === runtimeId)?.name ?? runtimeId
      } catch {
        return runtimeId
      }
    },
    async paired() {
      return (await (await reg()).list()).map((p) => {
        const h = said.get(p.runtimeId)
        const [version, os, capabilities] = [h?.asteraVersion ?? p.facts?.asteraVersion, h?.platform ?? p.facts?.platform, h?.capabilities ?? p.facts?.capabilities]
        return {
          runtimeId: p.runtimeId,
          name: p.name,
          permission: h?.permission ?? p.permission,
          disconnected: p.disconnected === true,
          ...(version !== undefined ? { version } : {}),
          ...(os !== undefined ? { os } : {}),
          ...(capabilities !== undefined ? { capabilities } : {})
        }
      })
    },
    close() {
      closed = true
      for (const h of held.values()) h.link.close()
      held.clear()
    }
  }
}
