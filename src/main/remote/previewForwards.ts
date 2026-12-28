// The forwards behind remote preview tabs (remote preview design §7.3, §7.4): one ssh per Runtime, target and port, shared
// by the tabs on it and ended with the last of them. Only a full-control Runtime reached over SSH gets one, asked on every
// open and before every restart. A forward that drops is started again, paced per Runtime: every restart is a new SSH
// connection, and a server's rate limit (ufw limit: six in thirty seconds) counts them beside the link's own reconnects.
import { randomUUID } from 'node:crypto'
import { RemoteError } from '../../core/remote/client'
import type { SshTarget } from '../../core/remote/link'
import { forwardKey, forwardLineKind } from '../../core/remote/previewForward'
import type { SshPortForward } from '../../core/remote/sshTransport'
import type { PreviewFailure, PreviewForwardMessage, PreviewForwardState, PreviewJoinAnswer, PreviewOpenAnswer } from '../../core/types'
import type { PortProbe } from '../net/localPort'
import type { GatewayPlace } from './seenHere'

/** Whether a Runtime may have a preview opened on it now, and how it is reached. `offline` is what this app last heard
 *  of its link: true when it is known to be down, null when nothing was asked of it yet. */
export type PreviewGate =
  | { ok: true; name: string; ssh: SshTarget; gateway: GatewayPlace; offline: boolean | null }
  | { ok: false; code: 'RUNTIME_NOT_FOUND' | 'RUNTIME_SSH_ONLY' | 'RUNTIME_READ_ONLY' | 'RUNTIME_DISCONNECTED'; message: string }

/** A dropped forward's first restart. */
export const RESTART_FIRST_MS = 2_000
/** How long after a Runtime's link is back its forwards start again: the link's own reconnect was a connection to the
 *  same sshd a moment ago. */
export const RESTART_AFTER_LINK_MS = 10_000
/** How often a forward that waits for its Runtime's link asks whether it is back. */
export const LINK_POLL_MS = 5_000
/** The waits after the first restart: 10 s, then every 30 s. */
export const RESTART_STEPS_MS = [10_000, 30_000] as const
/** Two restarts of one Runtime's forwards are never started closer than this. */
export const RESTART_GAP_MS = 10_000
/** A forward that stayed up this long starts its restart sequence over on its next drop. */
export const STEADY_MS = 60_000
/** How many restarts in a row a forward gets while none of them stays up that long (remote short resources design
 *  §5.8): about ten minutes. The drop after the last of them ends it as failed, for a person's Retry. Waiting for the
 *  Runtime's link is no restart and is not counted. */
export const RESTART_MAX = 20
/** How often a starting forward is asked whether ssh listens yet, and for how long before it is given up as a drop. */
export const READY_POLL_MS = 100
export const READY_CAP_MS = 20_000
/** How long a forward that waits behind another restart of its Runtime waits before it looks again. */
const LINE_POLL_MS = 1_000
/** How long a start waits for the ssh it replaces to be gone, so its port is free again. */
const OLD_CHILD_MS = 1_000

/** Reasons that waiting does not cure: shown with a Retry button instead of retried. */
const NOT_RETRIED: ReadonlyArray<PreviewFailure> = ['ssh-auth', 'ssh-host-key-unknown', 'ssh-host-key-changed', 'ssh-missing']

/** The reasons that are the gate's own refusal rather than ssh's. */
const REFUSALS: ReadonlySet<string> = new Set(['read-only', 'ssh-only', 'gone', 'disconnected'])

const refusalOf = (code: 'RUNTIME_NOT_FOUND' | 'RUNTIME_SSH_ONLY' | 'RUNTIME_READ_ONLY' | 'RUNTIME_DISCONNECTED'): PreviewFailure =>
  code === 'RUNTIME_READ_ONLY' ? 'read-only' : code === 'RUNTIME_SSH_ONLY' ? 'ssh-only' : code === 'RUNTIME_DISCONNECTED' ? 'disconnected' : 'gone'

/** The remote's own loopback and nothing else (A2): `localhost`, or a literal 127.x.y.z. */
const validTarget = (target: unknown): target is string =>
  target === 'localhost' ||
  (typeof target === 'string' && /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(target) && target.split('.').every((n) => Number(n) <= 255))
const validPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535

interface Entry {
  id: string
  key: string
  runtimeId: string
  target: string
  port: number
  /** The tabs on it. */
  users: Set<string>
  local: number
  /** The local port it is asking for or last got: held from before the probe is asked, so no other forward is handed
   *  the same number while this one waits for its answer. */
  asking: number | null
  ipv6: boolean
  /** Settles once `local` and `ipv6` are picked: an open that finds the entry waits for it before it answers. */
  picked: Promise<void>
  /** The route its ssh was last started on. */
  ssh: SshTarget | null
  state: PreviewForwardState
  /** Identifies the current start or wait: a line, an end or a timer of one that was replaced is stale and ignored. */
  run: object
  child: SshPortForward | null
  timer: ReturnType<typeof setTimeout> | null
  /** An ssh is being started and has not been seen listening, ended or given up yet. */
  starting: boolean
  /** When it was last seen listening; null while it is not up. */
  upSince: number | null
  everUp: boolean
  /** How many restarts its current run of drops has had. */
  step: number
  /** Its own listener could not bind and it moved once already. */
  rebound: boolean
  /** The server's sshd refused a connection through the current ssh. */
  blocked: boolean
  /** Its last look found the Runtime's link down. */
  linkWait: boolean
  /** No local port could be had for it when it was opened: it was never started, and is forgotten. */
  noPort: boolean
  /** The local ports it had before the one it has: a tab's history still names them. The last few. */
  was: number[]
}

export function createPreviewForwards(deps: {
  /** Asked on every open and before every restart (RemoteRuntimes.previewTarget). */
  gate(runtimeId: string): Promise<PreviewGate>
  start(t: SshTarget, f: { local: number; ipv6: boolean; target: string; port: number }): Promise<SshPortForward>
  /** Whether a local port is free on both loopback families (realLoopbackProbe). */
  probe: PortProbe
  anyFree(): Promise<number>
  /** Whether this computer has an IPv6 loopback to listen on. */
  ipv6(): Promise<boolean>
  /** Whether the Runtime's loopback is this computer's too, so that both take their ports from one set (seenHere.ts). */
  seenHere(gateway: GatewayPlace): Promise<boolean>
  /** Whether something accepts on 127.0.0.1:<local> now: how a started ssh is known to listen. */
  listening(local: number): Promise<boolean>
  emit(m: PreviewForwardMessage): void
  now(): number
}): {
  open(a: { runtimeId: string; target: string; port: number; user: string }): Promise<PreviewOpenAnswer>
  release(forwardId: string, user: string): void
  /** A tab closed: every forward it used is given back at once, the one its page was on and the ones it came from,
   *  whatever the window still knew of them. */
  releaseUser(user: string): void
  /** A person's Retry: a failed, blocked or waiting forward starts at once, outside the pacing. */
  retry(forwardId: string): void
  /** The Runtime was paired again, changed, removed or reconnected: each of its forwards asks the gate again. */
  runtimeChanged(runtimeId: string): void
  /** This computer disconnected from the Runtime (remote status design §7.8): each of its forwards ends now, with the
   *  failure `disconnected`, and nothing asked of the gate before this moment starts one. They stay their tabs', and
   *  `runtimeChanged` starts them again once the gate passes. */
  stopRuntime(runtimeId: string): void
  /** The forwards a page of this Runtime may be on now, each as its local port and the remote port it is: those that
   *  are up or being started again. */
  ports(runtimeId: string): Array<{ local: number; port: number }>
  /** The local ports a guest of this Runtime may load at all (A4): every forward of it that runs, is being started or
   *  will be started again. Not one that failed: nothing of the Runtime listens there until a person retries, and the
   *  number may be another program's by then. */
  frames(runtimeId: string): number[]
  /** The local port a forward of this Runtime has now, for one it had before it took another; null for a number none
   *  had, one that is a forward's own now, and a forward that failed. */
  nowAt(runtimeId: string, port: number): number | null
  /** A tab's page is on another of this Runtime's forwards (§7.5): the tab is that forward's user too, so the forward
   *  does not end under the page. Only one of `ports`: this starts nothing, and a local port that is no forward of the
   *  Runtime is refused. */
  join(a: { runtimeId: string; local: number; user: string }): PreviewJoinAnswer
  stopAll(): void
  size(): number
} {
  const entries = new Map<string, Entry>()
  const byId = new Map<string, Entry>()
  /** Each Runtime's line of restarts: when the last one started, and the one in progress. */
  const lines = new Map<string, { last: number; busy: { entry: Entry; run: object } | null }>()
  const lineOf = (runtimeId: string): { last: number; busy: { entry: Entry; run: object } | null } => {
    let l = lines.get(runtimeId)
    if (!l) lines.set(runtimeId, (l = { last: Number.NEGATIVE_INFINITY, busy: null }))
    return l
  }
  const alive = (e: Entry): boolean => byId.get(e.id) === e
  /** Counts stopAll: an open that was waiting when everything stopped belongs to a window that is gone. */
  let stops = 0
  const STOPPED = { ok: false, code: 'STOPPED', message: 'the window that asked was closed or loaded again' } as const
  /** How many times each Runtime was disconnected: a gate's answer from before a disconnect is not acted on after it. */
  const cuts = new Map<string, number>()
  const cutsOf = (runtimeId: string): number => cuts.get(runtimeId) ?? 0
  const CUT = { ok: false, code: 'RUNTIME_DISCONNECTED', message: 'this computer disconnected from the Runtime while the preview was being opened' } as const
  const NO_PORT = { ok: false, code: 'NO_LOCAL_PORT', message: 'this computer has no free port to show the page on' } as const

  const emit = (e: Entry): void => deps.emit({ forwardId: e.id, local: e.local, state: e.state })
  const setState = (e: Entry, state: PreviewForwardState): void => {
    e.state = state
    emit(e)
  }

  /** Ends whatever the entry is doing: its ssh, its timer, and anything in flight for its old run. Gives back the ssh
   *  it closed, for a start that wants its port. */
  const halt = (e: Entry): SshPortForward | null => {
    e.run = {}
    if (e.timer !== null) clearTimeout(e.timer)
    e.timer = null
    e.starting = false
    const child = e.child
    e.child = null
    child?.close()
    return child
  }
  const later = (e: Entry, ms: number, fn: () => void): void => {
    e.timer = setTimeout(() => {
      e.timer = null
      fn()
    }, ms)
  }

  /** A local port no other forward here has: the wanted one when it is free, else any free one. The registry's own
   *  ports count as taken whatever the probe says, since an ssh that is still starting has not bound its port yet. */
  const takenHere = (port: number, but: Entry): boolean => [...byId.values()].some((x) => x !== but && (x.local === port || x.asking === port))
  const pick = async (wanted: number | null, e: Entry): Promise<number> => {
    if (wanted !== null && !takenHere(wanted, e)) {
      // Held before the probe is asked: two forwards asked for a moment apart never both find the number free
      e.asking = wanted
      if (await deps.probe(wanted)) return wanted
    }
    e.asking = null
    let port = 0
    for (let i = 0; i < 20; i++) {
      port = await deps.anyFree()
      if (!takenHere(port, e)) break
    }
    // Held before the caller has it: the system may hand the same free number to the next forward that asks
    e.asking = port
    return port
  }
  /** The entry is on another local port from now: the one it had is remembered, for the tab's history that names it. */
  const moveTo = (e: Entry, local: number): void => {
    if (e.local !== 0 && e.local !== local) e.was = [...e.was.filter((p) => p !== local), e.local].slice(-8)
    e.local = local
  }
  /** `pick`, with null when this computer has no port to give: the system's own search failed. */
  const pickOrNone = (wanted: number | null, e: Entry): Promise<number | null> => pick(wanted, e).catch(() => null)
  const forget = (e: Entry): void => {
    halt(e)
    entries.delete(e.key)
    byId.delete(e.id)
  }

  const fail = (e: Entry, reason: PreviewFailure): void => {
    halt(e)
    e.upSince = null
    setState(e, { kind: 'failed', reason })
  }

  /** The forward is not up and will be started again, by the pacing of §7.4. */
  const dropped = (e: Entry): void => {
    halt(e)
    const run = e.run
    if (e.upSince !== null && deps.now() - e.upSince >= STEADY_MS) e.step = 0
    // Every restart it had dropped again before it was steady: no more by itself (§5.8). Each one is a new SSH
    // connection to a server that may be counting them, and a tab that says "reconnecting" for ever says nothing
    if (e.step >= RESTART_MAX) return fail(e, 'gave-up')
    e.upSince = null
    if (e.state.kind !== 'dropped') setState(e, { kind: 'dropped' })
    const wait = e.step === 0 ? RESTART_FIRST_MS : RESTART_STEPS_MS[Math.min(e.step - 1, RESTART_STEPS_MS.length - 1)]
    e.step++
    e.linkWait = false
    later(e, wait, () => void attempt(e, run))
  }

  /** One paced restart: the gate again, never while the Runtime's link is known to be down, and in the Runtime's line. */
  const attempt = async (e: Entry, run: object): Promise<void> => {
    if (e.run !== run) return
    const gate = await deps.gate(e.runtimeId)
    if (e.run !== run) return
    if (!gate.ok) return fail(e, refusalOf(gate.code))
    if (gate.offline === true) {
      e.linkWait = true
      return later(e, LINK_POLL_MS, () => void attempt(e, run))
    }
    if (e.linkWait) {
      e.linkWait = false
      return later(e, RESTART_AFTER_LINK_MS, () => void attempt(e, run))
    }
    const line = lineOf(e.runtimeId)
    const b = line.busy
    const busy = b !== null && alive(b.entry) && b.entry.run === b.run && b.entry.starting
    const since = deps.now() - line.last
    if (busy) return later(e, LINE_POLL_MS, () => void attempt(e, run))
    if (since < RESTART_GAP_MS) return later(e, RESTART_GAP_MS - since, () => void attempt(e, run))
    line.last = deps.now()
    const started = begin(e, gate.ssh, true)
    line.busy = { entry: e, run: e.run }
    void started
  }

  /** The ssh ended without being asked to. */
  const over = (e: Entry, err: RemoteError | null): void => {
    e.child = null
    const reason = NOT_RETRIED.find((r) => r === err?.reason)
    if (reason !== undefined) return fail(e, reason)
    dropped(e)
  }

  /** Its own listener could not bind: once more on another port, and a failure when that one cannot either. */
  const rebind = async (e: Entry): Promise<void> => {
    if (e.rebound || e.ssh === null) return fail(e, 'ssh-network')
    e.rebound = true
    const ssh = e.ssh
    const old = halt(e)
    const run = e.run
    if (old) await Promise.race([old.ended, new Promise((r) => setTimeout(r, OLD_CHILD_MS))])
    const local = await pickOrNone(null, e)
    if (e.run !== run) return
    if (local === null) return fail(e, 'ssh-network')
    moveTo(e, local)
    // The tab learns its new port here, before the page is ever loaded on the old one
    setState(e, e.everUp ? { kind: 'dropped' } : { kind: 'connecting' })
    void begin(e, ssh, false)
  }

  const said = (e: Entry, line: string): void => {
    const kind = forwardLineKind(line, e.local)
    if (kind === 'bind-failed') return void rebind(e)
    if (kind !== 'prohibited' || e.blocked) return
    e.blocked = true
    if (e.state.kind === 'up') setState(e, { kind: 'up', blocked: true })
  }

  /** Starts an ssh for the entry now. `again` is a start after another ssh of this entry: its port is asked for again
   *  (its own when still free), once the old ssh is gone. The entry's state is the caller's to set. */
  const begin = async (e: Entry, ssh: SshTarget, again: boolean): Promise<void> => {
    const old = halt(e)
    const run = e.run
    e.starting = true
    e.ssh = ssh
    e.blocked = false
    if (again) {
      if (old) await Promise.race([old.ended, new Promise((r) => setTimeout(r, OLD_CHILD_MS))])
      if (e.run !== run) return
      const local = await pickOrNone(e.local, e)
      if (e.run !== run) return
      // No port to start on: a drop like any other, tried again by the pacing
      if (local === null) return over(e, new RemoteError('RUNTIME_OFFLINE', 'no free local port', { reason: 'ssh-network' }))
      if (local !== e.local) {
        moveTo(e, local)
        emit(e)
      }
    }
    const startedAt = deps.now()
    let child: SshPortForward
    try {
      child = await deps.start(ssh, { local: e.local, ipv6: e.ipv6, target: e.target, port: e.port })
    } catch (err) {
      if (e.run === run) over(e, err instanceof RemoteError ? err : new RemoteError('RUNTIME_OFFLINE', String(err), { reason: 'ssh-network' }))
      return
    }
    if (e.run !== run) return void child.close()
    e.child = child
    child.onLine((line) => {
      if (e.run === run) said(e, line)
    })
    void child.ended.then((err) => {
      if (e.run === run) over(e, err)
    })
    const look = async (): Promise<void> => {
      if (e.run !== run) return
      const listening = await deps.listening(e.local)
      if (e.run !== run) return
      if (listening) {
        e.starting = false
        e.upSince = deps.now()
        e.everUp = true
        e.rebound = false
        return setState(e, { kind: 'up', blocked: e.blocked })
      }
      if (deps.now() - startedAt >= READY_CAP_MS) return dropped(e)
      later(e, READY_POLL_MS, () => void look())
    }
    void look()
  }

  /** A person's act on a forward that is not running well: the gate, then a start at once, outside the pacing. */
  const revive = (e: Entry, gate: PreviewGate): void => {
    if (!gate.ok) return fail(e, refusalOf(gate.code))
    // A person's act, or a new route: its restarts are counted from the start again
    e.step = 0
    if (e.state.kind !== 'dropped') setState(e, { kind: 'connecting' })
    void begin(e, gate.ssh, true)
  }
  /** The forwards a page of this Runtime may be on now: up, or being started again after having been up. */
  const pageable = (runtimeId: string): Entry[] =>
    [...byId.values()].filter((e) => e.runtimeId === runtimeId && (e.state.kind === 'up' || (e.state.kind === 'dropped' && e.everUp)))
  /** The forwards of this Runtime that run, are being started or will be started again: not one that failed. */
  const standing = (runtimeId: string): Entry[] => [...byId.values()].filter((e) => e.runtimeId === runtimeId && e.local !== 0 && e.state.kind !== 'failed')
  /** Whether a person's act should start it: failed, blocked, or waiting for its turn to restart. */
  const wantsStart = (e: Entry): boolean =>
    e.state.kind === 'failed' || (e.state.kind === 'up' && e.state.blocked) || (e.state.kind === 'dropped' && !e.starting)

  return {
    open: async (a) => {
      if (!validTarget(a.target) || !validPort(a.port))
        return { ok: false, code: 'BAD_TARGET', message: 'a preview forwards to a port of the remote computer’s own loopback' }
      const at = stops
      const cutAt = cutsOf(a.runtimeId)
      const gate = await deps.gate(a.runtimeId)
      // Everything was stopped while the gate was asked: the window that asked is gone, and a forward made now would
      // be nobody's
      if (stops !== at) return STOPPED
      // Disconnected while the gate was asked: its answer is from before
      if (cutsOf(a.runtimeId) !== cutAt) return CUT
      if (!gate.ok) return gate
      const key = forwardKey(a.runtimeId, { target: a.target, port: a.port })
      const held = entries.get(key)
      if (held) {
        held.users.add(a.user)
        await held.picked
        if (!alive(held)) return held.noPort ? NO_PORT : STOPPED
        // A person's click does not wait in line behind restarts; never on an answer from before a disconnect
        if (cutsOf(a.runtimeId) === cutAt && held.state.kind !== 'up' && wantsStart(held)) revive(held, gate)
        return { ok: true, forwardId: held.id, local: held.local, ipv6: held.ipv6, state: held.state }
      }
      const e: Entry = {
        id: randomUUID(),
        key,
        runtimeId: a.runtimeId,
        target: a.target,
        port: a.port,
        users: new Set([a.user]),
        local: 0,
        asking: null,
        ipv6: false,
        picked: Promise.resolve(),
        ssh: null,
        state: { kind: 'connecting' },
        run: {},
        child: null,
        timer: null,
        starting: false,
        upSince: null,
        everUp: false,
        step: 0,
        rebound: false,
        blocked: false,
        linkWait: false,
        noPort: false,
        was: []
      }
      entries.set(key, e)
      byId.set(e.id, e)
      e.picked = (async () => {
        e.ipv6 = await deps.ipv6()
        // Its own number, unless that would take it from the server it is for
        const local = await pickOrNone((await deps.seenHere(gate.gateway)) ? null : a.port, e)
        if (local !== null) return void (e.local = local)
        // Nothing to start it on: forgotten, so the next ask for the same address starts afresh
        e.noPort = true
        if (alive(e)) forget(e)
      })()
      await e.picked
      // No port for it; or stopped, or its only tab closed, while its port was picked
      if (!alive(e)) return e.noPort ? NO_PORT : STOPPED
      // Disconnected while its port was picked: it is the tab's, failed as its Runtime's others are, and not started
      if (cutsOf(a.runtimeId) === cutAt) void begin(e, gate.ssh, false)
      return { ok: true, forwardId: e.id, local: e.local, ipv6: e.ipv6, state: e.state }
    },
    release: (forwardId, user) => {
      const e = byId.get(forwardId)
      if (!e || !e.users.delete(user) || e.users.size > 0) return
      forget(e)
    },
    releaseUser: (user) => {
      for (const e of [...byId.values()]) if (e.users.delete(user) && e.users.size === 0) forget(e)
    },
    retry: (forwardId) => {
      const e = byId.get(forwardId)
      if (!e || !wantsStart(e)) return
      const run = e.run
      void deps.gate(e.runtimeId).then((gate) => {
        if (alive(e) && e.run === run && wantsStart(e)) revive(e, gate)
      })
    },
    stopRuntime: (runtimeId) => {
      cuts.set(runtimeId, cutsOf(runtimeId) + 1)
      for (const e of [...byId.values()].filter((x) => x.runtimeId === runtimeId)) fail(e, 'disconnected')
    },
    runtimeChanged: (runtimeId) => {
      const cutAt = cutsOf(runtimeId)
      for (const e of [...byId.values()].filter((x) => x.runtimeId === runtimeId))
        void deps.gate(runtimeId).then((gate) => {
          if (!alive(e) || cutsOf(runtimeId) !== cutAt) return
          if (!gate.ok) return fail(e, refusalOf(gate.code))
          // It stopped for the gate's refusal and passes again (paired again with full control): nothing else starts it
          const refused = e.state.kind === 'failed' && REFUSALS.has(e.state.reason)
          // The same route: its ssh is as good as it was
          if (!refused && e.ssh !== null && JSON.stringify(gate.ssh) === JSON.stringify(e.ssh)) return
          revive(e, gate)
        })
    },
    ports: (runtimeId) => pageable(runtimeId).map((e) => ({ local: e.local, port: e.port })),
    frames: (runtimeId) => standing(runtimeId).map((e) => e.local),
    nowAt: (runtimeId, port) => {
      const all = standing(runtimeId)
      return all.some((e) => e.local === port) ? null : (all.find((e) => e.was.includes(port))?.local ?? null)
    },
    join: (a) => {
      const e = pageable(a.runtimeId).find((x) => x.local === a.local)
      if (!e) return { ok: false }
      e.users.add(a.user)
      return { ok: true, forwardId: e.id, target: e.target, port: e.port, local: e.local, ipv6: e.ipv6, state: e.state }
    },
    stopAll: () => {
      stops++
      for (const e of byId.values()) halt(e)
      entries.clear()
      byId.clear()
      lines.clear()
      cuts.clear()
    },
    size: () => byId.size
  }
}
