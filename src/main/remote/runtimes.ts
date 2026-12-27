// The paired Runtimes as the app's main process reaches them (remote runtime design §2.7, C2 D1.1): one client and one
// mirror per Runtime, from this profile's controller registry (`astera runtimes add` and, from Phase 6, the app's own
// pairing dialog fill it). Kept per pairing: a re-pair (a new token or key for the same Runtime) opens a new client and
// closes the old, as MCP's kept links do.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { openRemoteLink, targetOf, type RemoteLink, type RemoteTarget, type SshTarget } from '../../core/remote/link'
import type { PreviewGate } from './previewForwards'
import type { GatewayPlace } from './seenHere'
import { disconnectedMessage, factsNoter, registryStamp, seenRecorder, SNAPSHOT_TOO_LARGE, type RuntimeRegistry } from '../../core/runtimes/registry'
import type { HelloFrame } from '../../core/remote/frames'
import os from 'node:os'
import { controllerRegistry, editExpected, resolveRuntime, runRuntimesCommand } from '../../cli/runtimes'
import { connectRuntime, RemoteError } from '../../core/remote/client'
import type { RemoteAddAnswer, RemoteRuntimeInfo, RuntimeDetail } from '../../core/types'
import { addAnswer, addArgs, refusedAdd } from './addRequest'
import type { RuntimeProfile } from '../../core/runtimes/registry'
import { readRuntimeReport, type ReportRead } from '../../core/controlPlane/read'
import { runtimeDetail, runtimeIsOlder } from '../../core/controlPlane/detail'
import { localReportExtensions } from '../../core/controlPlane/local'
import type { ReportExtension } from '../../core/controlPlane/report'
import { createRemoteRuntimeClient, type RemoteRuntimeClient } from './runtimeClient'
import { askRuntimeOverSsh, shutdownRuntimeOverSsh, sshPairDeps, startRuntimeOverSsh, type SshPairDeps } from '../../cli/runtimesSsh'

/** How long turning a server's Astera on may take (R3 gap 2): the SSH connect, then up to 10 s for its Gateway. */
/** What one step run on a Runtime over SSH gets, for turning its Astera on and for turning it off (remote status design
 *  §7.10): a Host may take 35 s to leave, and a start may wait 20 s for the service's Host before its own. */
const START_TIMEOUT_MS = 60_000
export const SHUTDOWN_TIMEOUT_MS = 60_000
/** A step that did not come back in time: the ssh here, or the Runtime's own wait for its Host there. What became of it
 *  is not known from the step, so the Runtime is asked. */
const TIMED_OUT = new Set(['REMOTE_TIMEOUT', 'TIMEOUT'])

/** How long a lost call from the app keeps trying to reach the Runtime again: a view waiting on it shows offline after
 *  this, where the CLI's one-shot command waits the link's full minute. */
export const APP_RECONNECT_FOR_MS = 10_000

/** How old a kept report may be before the app reads a new one (remote governance design §5.4). The app never polls:
 *  a read happens when Settings asks, and then at most this often per Runtime unless the person refreshes. */
export const REPORT_EVERY_MS = 5 * 60_000

/** The most ids one `expect` may add or remove, the most entries a report carries (core/controlPlane/report.ts): the
 *  renderer's lists come over IPC, and main bounds what it is handed. */
export const EXPECT_IDS_MAX = 2000

type Refusal = { code: string; message: string; reason?: string }

/** The later of two ISO times, either of which may be absent. */
const later = (x: string | null, y: string | null): string | null => (x === null ? y : y === null ? x : Date.parse(y) > Date.parse(x) ? y : x)

export interface RemoteRuntimes {
  client(runtimeId: string): Promise<RemoteRuntimeClient | { code: string; message: string }>
  /** The paired Runtimes, never with their tokens (Settings › Remote Runtimes). */
  list(): Promise<RemoteRuntimeInfo[]>
  /** Pairs from the string `astera runtime pair` printed there, or over SSH: the CLI's own `runtimes add`, given what
   *  the connect card asked (remote workspace screens design §1.1). The request is the renderer's, so it is checked. */
  add(req: unknown): Promise<RemoteAddAnswer>
  /** Forgets a Runtime here; it does not revoke the pairing there (§4.5). */
  remove(runtimeId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  /** One Runtime's detail (§10.1): its report read anew when `refresh` asks or the kept one is REPORT_EVERY_MS old or
   *  absent, else the kept one. A refusal or an offline Runtime answers the last snapshot with `refusal`, and that refusal
   *  stands without dialling again for REPORT_EVERY_MS unless `refresh` asks. */
  detail(runtimeId: string, o?: { refresh?: boolean }): Promise<RuntimeDetail | Refusal>
  /** Every paired Runtime's report under the same rule, one Runtime at a time. Never rejects. */
  readReports(): Promise<void>
  /** Turns a paired server's Astera on over its SSH route (R3 gap 2, "켜기"), then asks it again. Refused, running
   *  nothing, for a pairing without SSH or without full control: it runs a command on the server. */
  start(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteRuntimeClient['ping']>> } | { ok: false; code: string; message: string; recordsNewer?: { installed: string; writtenBy: string } }>
  /** Turns a paired Runtime's Astera off over its SSH route (remote status design §7.10, "Astera 끄기"): its own
   *  `astera runtime shutdown --force`, then the link this app held is let go and the Runtime is asked again, so `ping`
   *  says what was found (for one that left, that nothing listens on its Gateway). Refused, running nothing, as `start`
   *  is; the Runtime's own refusal (its app is open there) is answered as it said it. A step that timed out is a success
   *  only when the Runtime then says its Astera is off. */
  shutdown(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteRuntimeClient['ping']>> } | { ok: false; code: string; message: string }>
  /** Runs a read of the Runtime's own command line over its SSH route (remote logs and diagnosis design §5.7), refused as
   *  `start` is. Nothing there is started or changed by it. */
  askOverSsh(runtimeId: string, args: readonly string[], o: { timeoutMs: number }): Promise<{ ok: true; data: unknown } | { ok: false; code: string; message: string }>
  /** Whether the last call of this app says that nothing listens on the Runtime's Gateway: its Astera is off. */
  isOff(runtimeId: string): boolean
  /** Disconnects this computer from a Runtime on purpose (remote status design §7.8): marks the pairing, closes and
   *  forgets its client. From then every lookup of it answers RUNTIME_DISCONNECTED without dialling, until `reconnect`
   *  or a re-pair. Nothing is said to the Runtime, and nothing there stops. */
  disconnect(runtimeId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  /** Clears the mark and asks the Runtime, as `start` answers. */
  reconnect(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteRuntimeClient['ping']>> } | { ok: false; code: string; message: string }>
  /** Edits which of this computer's extensions the person expects there (§6.1), as `astera runtimes expect` does. */
  expect(runtimeId: string, add: string[], remove: string[]): Promise<{ ok: true; expected: string[] } | { ok: false; code: string; message: string }>
  /** Whether a preview's forward may be opened on a Runtime, and how it is reached (remote preview design §7.3): only a
   *  full-control pairing over SSH, the two checks `start` makes. Opens no link. */
  previewTarget(runtimeId: string): Promise<PreviewGate>
  close(): void
}

type Found = RemoteRuntimeClient | { code: string; message: string }

export function createRemoteRuntimes(a: {
  profileDir: string
  version: string
  /** Test seam: the controller link for a target. */
  open?(t: RemoteTarget, o?: { onHello?(h: HelloFrame): void }): RemoteLink
  /** This app's language, for the Runtime's journal rows (review I6). */
  lang?(): string
  /** A Runtime's client was replaced (a re-pair) or removed, after the fact. Its link does not tell the streams on it
   *  that it closed, so their owner subscribes them again (Phase 9b remoteStreams `rebind`). */
  onClientChange?(runtimeId: string): void
  /** Test seam: the clock the five-minute rule and a snapshot's time read. */
  now?(): number
  /** Test seam: this computer's extensions as a report gives them (core/controlPlane/local.ts when left out). */
  localExtensions?(): Promise<ReportExtension[]>
  /** Test seam: a command on a server over SSH (sshTransport.ts runOverSsh when left out). */
  runSsh?: SshPairDeps['run']
  /** A pairing went from connected to disconnected, by `disconnect` here or by a mark another program wrote that this
   *  one then read (remote status design §7.8). Its client is closed and forgotten by then. Once per disconnect. */
  onDisconnected?(runtimeId: string): void
}): RemoteRuntimes {
  const now = a.now ?? Date.now
  // Read per call, never kept: the person may have changed a skill a moment ago
  const localExtensions = a.localExtensions ?? (() => localReportExtensions(a.profileDir))
  /** Each kept client with the link it rides, which the report is read on: the client words a link failure as a
   *  status, and readRuntimeReport needs the failure itself to tell offline from a refusal. */
  const clients = new Map<string, { client: RemoteRuntimeClient; link: RemoteLink; seen: () => Promise<void>; pairing: string; stamp: string | null }>()
  /** The registry file as last seen (performance audit M4). Every remote call looks its Runtime up, and a lookup reads
   *  and checks the registry and the token file; while this file is unchanged a kept client is still the pairing it
   *  was made for, since a pairing (here or by `astera runtimes add|remove` elsewhere) always rewrites it. One stat
   *  instead of two checked reads. Null when it cannot be read: then nothing is reused. */
  const registryDir = path.join(a.profileDir, 'runtimes')
  /** Opened once (review I-4): opening takes the store's lock and sweeps it, which a read on every call must not do. */
  let registry: Promise<RuntimeRegistry> | null = null
  const reg = (): Promise<RuntimeRegistry> => {
    registry ??= controllerRegistry(a.profileDir).catch((e: unknown) => {
      registry = null
      throw e
    })
    return registry
  }
  /** One lookup per Runtime at a time (review I-1): two first calls at once share it, so no second link is opened. */
  const pending = new Map<string, Promise<Found>>()

  /** The pairings this process knows are disconnected (remote status design §7.8), each with its refusal and the
   *  registry stamp it was read at: while the file is unchanged a lookup answers from here, reading nothing. */
  const cut = new Map<string, { stamp: string | null; refusal: { code: 'RUNTIME_DISCONNECTED'; message: string } }>()
  /** A pairing is marked disconnected: whatever client it had is closed and forgotten, and it is said once per
   *  disconnect, whoever wrote the mark. */
  const noteCut = (p: Pick<RuntimeProfile, 'runtimeId' | 'name'>, stamp: string | null): { code: 'RUNTIME_DISCONNECTED'; message: string } => {
    const refusal = { code: 'RUNTIME_DISCONNECTED' as const, message: disconnectedMessage(p) }
    const first = !cut.has(p.runtimeId)
    cut.set(p.runtimeId, { stamp, refusal })
    const held = clients.get(p.runtimeId)
    if (held) {
      held.client.close()
      clients.delete(p.runtimeId)
    }
    // After the caller's own step settles, as a replaced client is announced: the streams' owner then finds no client
    if (held || first) setTimeout(() => a.onClientChange?.(p.runtimeId), 0)
    if (first) setTimeout(() => a.onDisconnected?.(p.runtimeId), 0)
    return refusal
  }

  const lookup = async (runtimeId: string): Promise<Found> => {
    const stamp = await registryStamp(registryDir)
    const known = cut.get(runtimeId)
    if (known && stamp !== null && known.stamp === stamp) return known.refusal
    const held = clients.get(runtimeId)
    if (held && stamp !== null && held.stamp === stamp) return held.client
    const r = await reg()
    const found = resolveRuntime(await r.list(), runtimeId)
    // By id only from the app: a name is for a person typing a command, and a view keys its data by id.
    if ('code' in found || found.runtimeId !== runtimeId) {
      // Removed outside this app (`astera runtimes remove`, second pass M2-7): its client and link go too.
      if (held) {
        held.client.close()
        clients.delete(runtimeId)
        setTimeout(() => a.onClientChange?.(runtimeId), 0)
      }
      cut.delete(runtimeId)
      return { code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
    }
    // Disconnected on purpose, here or by `astera runtimes disconnect`: before any token is read or link opened
    if (found.disconnected) return noteCut(found, stamp)
    cut.delete(runtimeId)
    const token = await r.token(found.runtimeId)
    if (token === null) return { code: 'RUNTIME_NOT_FOUND', message: `${found.name} has no token on this machine; pair it again` }
    // The route is part of the pairing: a Runtime paired again over SSH gets a new link (managed SSH design §4).
    const pairing = `${found.address}:${found.port}:${found.fingerprint}:${createHash('sha256').update(token).digest('hex')}:${JSON.stringify(found.ssh ?? null)}`
    const kept = clients.get(found.runtimeId)
    if (kept?.pairing === pairing) {
      kept.stamp = stamp
      return kept.client
    }
    kept?.client.close()
    const target: RemoteTarget = targetOf(found, token, a.profileDir)
    // Saved in the registry as the CLI and MCP save them (remote governance design §4.1, §4.2), so the findings and the
    // other surfaces see what the app reached.
    const note = factsNoter(r, found.runtimeId, found.facts)
    const onHello = (h: HelloFrame): void => void note(h)
    const seen = seenRecorder(r, found.runtimeId, found.lastSeenAt)
    const link = (
      a.open ??
      ((t, o) => openRemoteLink({ target: t, client: { name: 'astera app', version: a.version, surface: 'desktop' }, reconnectForMs: APP_RECONNECT_FOR_MS, ...o }))
    )(target, { onHello })
    const keptCapabilities = found.facts?.capabilities ?? null
    const client = createRemoteRuntimeClient({
      runtimeId: found.runtimeId,
      link,
      ...(a.lang ? { lang: a.lang } : {}),
      onHeard: () => void seen(),
      known: () => keptCapabilities
    })
    clients.set(found.runtimeId, { client, link, seen, pairing, stamp })
    // After this lookup settles, so the owner's own client() finds the new client rather than this pending lookup.
    if (kept) setTimeout(() => a.onClientChange?.(found.runtimeId), 0)
    return client
  }

  /** Only a pairing that cannot be driven from here is told to run the command there: a disconnected one says how to
   *  reconnect, an unknown one that it is unknown. */
  const runThere = <G extends { ok: false; code: string; message: string }>(gate: G, verb: 'start' | 'shutdown'): G =>
    gate.code === 'RUNTIME_SSH_ONLY' || gate.code === 'RUNTIME_READ_ONLY' ? { ...gate, message: `${gate.message}; run astera runtime ${verb} there` } : gate

  const client = (runtimeId: string): Promise<Found> => {
    const inFlight = pending.get(runtimeId)
    if (inFlight) return inFlight
    const p = lookup(runtimeId).finally(() => pending.delete(runtimeId))
    pending.set(runtimeId, p)
    return p
  }

  /** Whether a time is within the last REPORT_EVERY_MS. One that does not read, or is ahead of the clock (a clock set
   *  back, a file from elsewhere), is not: it would otherwise hold a read off for as long as it is ahead. */
  const recent = (at: number): boolean => {
    const age = now() - at
    return age >= 0 && age < REPORT_EVERY_MS
  }
  /** Whether `p`'s kept report is recent enough to answer with. */
  const fresh = (p: RuntimeProfile): boolean => p.snapshot !== undefined && recent(Date.parse(p.snapshot.readAt))

  /** Each Runtime's last failed read, kept in memory only (ruling R16-1): an offline or older Runtime is not dialled
   *  again on every ask within REPORT_EVERY_MS. A refresh always reads, and a read that succeeds clears it. */
  const failed = new Map<string, { at: number; refusal: Refusal }>()
  const recentFailure = (runtimeId: string): Refusal | null => {
    const f = failed.get(runtimeId)
    return f && recent(f.at) ? f.refusal : null
  }

  /** One read per Runtime at a time: Settings' detail and readReports asking together share it. */
  const reading = new Map<string, Promise<{ r: ReportRead; answered: boolean }>>()
  /** Reads `runtimeId`'s report and keeps it (ruling R3-1: a write per kept read, made rare by the five-minute rule). A
   *  failed read leaves the snapshot as it was. Any reply counts as an answer, a refusal too. */
  const readReport = (runtimeId: string): Promise<{ r: ReportRead; answered: boolean }> => {
    const inFlight = reading.get(runtimeId)
    if (inFlight) return inFlight
    const p = (async () => {
      const c = await client(runtimeId)
      if ('code' in c) return { r: { ok: false as const, code: c.code, message: c.message }, answered: false }
      // Removed between the lookup and here: then it is not read
      const held = clients.get(runtimeId)
      if (held?.client !== c) return { r: { ok: false as const, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }, answered: false }
      let answered = false
      let r: ReportRead = await readRuntimeReport({
        hello: () => held.link.hello(),
        call: async (cmd, args, o) => {
          const reply = await held.link.call(cmd, args, o)
          if (!(reply instanceof RemoteError)) {
            answered = true
            // Awaited before the client hears it, so the detail read next sees the new last seen
            await held.seen()
          }
          // The list's offline and last seen say what this read heard, as the detail does (ruling R16-1)
          held.client.noteReply(reply)
          return reply
        },
        subscribe: (pty, h) => held.link.subscribe(pty, h),
        close: () => held.link.close()
      })
      // Too large to keep is a report this computer does not take (final review F12): FAILED, the old snapshot kept
      if (r.ok && !(await (await reg()).keepSnapshot(runtimeId, { readAt: new Date(now()).toISOString(), report: r.report })))
        r = { ok: false, code: 'FAILED', message: SNAPSHOT_TOO_LARGE }
      if (r.ok) failed.delete(runtimeId)
      else failed.set(runtimeId, { at: now(), refusal: { code: r.code, message: r.message, ...(r.reason !== undefined && { reason: r.reason }) } })
      return { r, answered }
    })().finally(() => reading.delete(runtimeId))
    reading.set(runtimeId, p)
    return p
  }

  /** What acts on a server over its SSH route needs of a pairing: it is there, it has that route, and it is full
   *  control. "켜기" and a preview's forward both ask this, so the two cannot come to differ. */
  const sshGate = async (
    runtimeId: string
  ): Promise<
    { ok: true; name: string; ssh: SshTarget; gateway: GatewayPlace } | { ok: false; code: 'RUNTIME_NOT_FOUND' | 'RUNTIME_SSH_ONLY' | 'RUNTIME_READ_ONLY' | 'RUNTIME_DISCONNECTED'; message: string }
  > => {
    const r = await reg()
    const found = (await r.list()).find((p) => p.runtimeId === runtimeId)
    if (!found) return { ok: false, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
    // No ssh runs for a pairing this computer disconnected from (remote status design §7.8)
    if (found.disconnected) return { ok: false, ...noteCut(found, await registryStamp(registryDir)) }
    // Seen connected, so a later mark is a new disconnect and is said again
    cut.delete(runtimeId)
    const { ssh, port, fingerprint } = targetOf(found, '', a.profileDir)
    if (!ssh) return { ok: false, code: 'RUNTIME_SSH_ONLY', message: `${found.name} is not reached over SSH` }
    if (found.permission !== 'full-control') return { ok: false, code: 'RUNTIME_READ_ONLY', message: `${found.name} is paired read-only` }
    return { ok: true, name: found.name, ssh, gateway: { port, pin: fingerprint } }
  }

  return {
    list: async () => {
      const r = await reg()
      const profiles = await r.list()
      // A mark another program wrote is acted on here too: Settings lists the pairings without asking any of them
      const stamp = profiles.some((p) => p.disconnected) ? await registryStamp(registryDir) : null
      for (const p of profiles) {
        if (p.disconnected) noteCut(p, stamp)
        else cut.delete(p.runtimeId)
      }
      return profiles.map((p) => {
        const c = clients.get(p.runtimeId)?.client
        return {
          runtimeId: p.runtimeId,
          name: p.name,
          address: p.address,
          port: p.port,
          permission: p.permission,
          // The later of what this app last heard, by any call (Phase 6 review minor), and the registry's, which another
          // surface may have moved since (ruling R16-1).
          lastSeenAt: later(c?.status().lastSeenAt ?? null, p.lastSeenAt),
          // Unknown until this app asked it something; then whether the last call was answered.
          offline: c ? c.status().offline : null,
          // Why that call went unanswered, when the link said (R3 gap 2: `gateway-closed` is the server's Astera off)
          offlineReason: c ? c.status().offlineReason : null,
          // What its last hello said, by any surface (remote governance design §4.1).
          ...(p.facts && {
            asteraVersion: p.facts.asteraVersion,
            platform: p.facts.platform,
            older: runtimeIsOlder(p.facts.asteraVersion, a.version),
            // What it serves, so the folder picker can say to update one that has no files (remote workspace screens §2.3)
            capabilities: [...p.facts.capabilities]
          }),
          // The destination only: the remote command and the host key stay in main (§1.1)
          ...(p.ssh && { ssh: { destination: p.ssh.destination } }),
          ...(p.disconnected && { disconnected: true })
        }
      })
    },
    detail: async (runtimeId, o = {}) => {
      const r = await reg()
      const before = (await r.list()).find((p) => p.runtimeId === runtimeId)
      if (!before) return { code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
      // Null when they cannot be read: the detail then compares nothing and still shows the snapshot (ruling R16-1)
      const local = await localExtensions().catch(() => null)
      if (!o.refresh && fresh(before)) return runtimeDetail({ profile: before, local, here: a.version, answering: null })
      // Disconnected on purpose: its kept report with why nothing newer is read, and nothing remembered as a failure
      if (before.disconnected)
        return runtimeDetail({ profile: before, local, here: a.version, answering: null, refusal: { code: 'RUNTIME_DISCONNECTED', message: disconnectedMessage(before) } })
      const lastRefusal = o.refresh ? null : recentFailure(runtimeId)
      if (lastRefusal) return runtimeDetail({ profile: before, local, here: a.version, answering: null, refusal: lastRefusal })
      const read = await readReport(runtimeId)
      // Read again for what this ask changed: the facts, the snapshot, the time it answered
      const after = (await r.list()).find((p) => p.runtimeId === runtimeId) ?? before
      return runtimeDetail({
        profile: after,
        local,
        here: a.version,
        answering: read.answered,
        ...(read.r.ok ? {} : { refusal: { code: read.r.code, message: read.r.message, ...(read.r.reason !== undefined && { reason: read.r.reason }) } })
      })
    },
    readReports: async () => {
      try {
        for (const p of await (await reg()).list()) {
          // A disconnected one is not asked, and not remembered as having failed either
          if (p.disconnected || fresh(p) || recentFailure(p.runtimeId)) continue
          await readReport(p.runtimeId).catch(() => undefined)
        }
      } catch {
        // Settings asks again when it opens; a registry that cannot be read now is not this call's to report
      }
    },
    expect: async (runtimeId, add, remove) => {
      const r = await reg()
      const p = (await r.list()).find((x) => x.runtimeId === runtimeId)
      if (!p) return { ok: false, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
      if (add.length > EXPECT_IDS_MAX || remove.length > EXPECT_IDS_MAX)
        return { ok: false, code: 'INVALID_ARGUMENTS', message: `add and remove take at most ${EXPECT_IDS_MAX} extension ids each` }
      let local: ReportExtension[]
      try {
        local = await localExtensions()
      } catch (e) {
        return { ok: false, code: 'FAILED', message: `this computer's extensions could not be read: ${e instanceof Error ? e.message : String(e)}` }
      }
      const e = editExpected(p.expected, local, add, remove)
      if (!e.ok) return { ok: false, code: 'INVALID_ARGUMENTS', message: e.message }
      if (e.store) await r.setExpected(runtimeId, e.store)
      return { ok: true, expected: e.expected }
    },
    add: async (req) => {
      const args = addArgs(req)
      if (refusedAdd(args)) return { ok: false, code: args.code, message: args.message }
      const done = await runRuntimesCommand('runtimes-add', args, {
        registry: reg,
        profileDir: a.profileDir,
        connect: (o) => connectRuntime(o),
        hostname: () => os.hostname(),
        now: () => new Date().toISOString(),
        version: a.version,
        surface: 'app',
        agent: false
      })
      return addAnswer(done)
    },
    remove: async (runtimeId) => {
      const r = await reg()
      if (!(await r.list()).some((p) => p.runtimeId === runtimeId)) return { ok: false, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
      await r.remove(runtimeId)
      clients.get(runtimeId)?.client.close()
      clients.delete(runtimeId)
      cut.delete(runtimeId)
      a.onClientChange?.(runtimeId)
      return { ok: true }
    },
    disconnect: async (runtimeId) => {
      const r = await reg()
      // The mark first, so every lookup from here on reads it
      const marked = await r.setDisconnected(runtimeId, true)
      if (!marked) return { ok: false, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
      // A lookup that read the registry before the mark may still be opening a link: it is waited for, so that the
      // client it keeps is the one closed below and none is left behind
      await pending.get(runtimeId)?.catch(() => undefined)
      noteCut(marked, await registryStamp(registryDir))
      return { ok: true }
    },
    reconnect: async (runtimeId) => {
      const r = await reg()
      if (!(await r.setDisconnected(runtimeId, false))) return { ok: false, code: 'RUNTIME_NOT_FOUND', message: `no paired Runtime has the id ${runtimeId}` }
      cut.delete(runtimeId)
      // What it failed at before the disconnect is not what it answers now
      failed.delete(runtimeId)
      // What stopped for the disconnect and is still someone's (a preview's forward) asks again, as after a re-pair
      setTimeout(() => a.onClientChange?.(runtimeId), 0)
      const c = await client(runtimeId)
      return 'code' in c ? { ok: false, code: c.code, message: c.message } : { ok: true, ping: await c.ping() }
    },
    start: async (runtimeId) => {
      const gate = await sshGate(runtimeId)
      if (!gate.ok) return runThere(gate, 'start')
      const started = await startRuntimeOverSsh(a.runSsh ?? sshPairDeps().run, gate.ssh, { timeoutMs: START_TIMEOUT_MS })
      // Refused there, or not reached: nothing was started
      if (!started.ok && !TIMED_OUT.has(started.code)) return started
      const c = await client(runtimeId)
      if ('code' in c) return { ok: false, code: c.code, message: c.message }
      const ping = await c.ping()
      // Design §7.10: on a timeout the app asks and shows what it finds. Answering is started; anything else is the timeout
      if (!started.ok && !ping.ok) return started
      // What a read of it failed at while it was off is not what it answers now
      if (ping.ok) failed.delete(runtimeId)
      return { ok: true, ping }
    },
    shutdown: async (runtimeId) => {
      const gate = await sshGate(runtimeId)
      if (!gate.ok) return runThere(gate, 'shutdown')
      const done = await shutdownRuntimeOverSsh(a.runSsh ?? sshPairDeps().run, gate.ssh, { timeoutMs: SHUTDOWN_TIMEOUT_MS })
      if (!done.ok) {
        // Refused there (its own app is open), or not reached: nothing changed, and the link stays
        if (!TIMED_OUT.has(done.code)) return done
        // Design §7.10: on a timeout the app asks and shows what it finds. Only "nothing listens on its Gateway" says the
        // Astera is off; a Runtime that still answers, or cannot be reached to ask, leaves the timeout as what happened
        const asked = await client(runtimeId)
        const found = 'code' in asked ? null : await asked.ping()
        if (!found || found.ok || found.reason !== 'gateway-closed') return done
      }
      // Its Host left: the link this app held rides nothing now, and whoever rode it (a terminal's stream, a preview's
      // forward) is told, as after a re-pair. The next link says why it does not answer, which is what offers 켜기
      const held = clients.get(runtimeId)
      if (held) {
        held.client.close()
        clients.delete(runtimeId)
        a.onClientChange?.(runtimeId)
      }
      const c = await client(runtimeId)
      return 'code' in c ? { ok: false, code: c.code, message: c.message } : { ok: true, ping: await c.ping() }
    },
    askOverSsh: async (runtimeId, args, o) => {
      const gate = await sshGate(runtimeId)
      return gate.ok ? askRuntimeOverSsh(a.runSsh ?? sshPairDeps().run, gate.ssh, args, o) : { ok: false, code: gate.code, message: gate.message }
    },
    isOff: (runtimeId) => {
      const s = clients.get(runtimeId)?.client.status()
      return s?.offline === true && s.offlineReason === 'gateway-closed'
    },
    previewTarget: async (runtimeId) => {
      const gate = await sshGate(runtimeId)
      // What this app last heard of its link, never asked for here: a preview's restarts wait for a link that is down
      return gate.ok ? { ...gate, offline: clients.get(runtimeId)?.client.status().offline ?? null } : gate
    },
    client,
    close: () => {
      for (const c of clients.values()) c.client.close()
      clients.clear()
    }
  }
}
