// The computers this phone is paired with (Mobile M2 design §9). Each has a key, a connection, lists and changes of its own,
// under its Runtime's id, so a Job or a session is never taken by its id alone: two computers may well have the same. While
// the app is on screen all of them are connected; off it none is, after a short while.
import { savedGrant, type PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { createCalls } from './calls'
import { createChanges, type ChangeEnd, type Changes, type OpenChange } from './changes'
import { openConversation, type Conversation, type Talk } from './conversation'
import { createFollow, type Heard } from './follow'
import { createLink, type LinkState, type Ready } from './link'
import { startPairing, type Computer, type PairStep } from './pair'
import type { Platform } from './platform'
import { mayAsk, type Said } from './says'
import { createViews, type JobRow, type ProjectRow, type QuestionRow, type SessionRow, type View, type Views } from './views'
import { isRecord } from './wire'

/** One computer as a screen shows it. The same object while nothing of it changed. */
export interface ComputerView {
  readonly runtimeId: string
  readonly name: string
  readonly grant: PhoneGrant
  /** How the connection stands. It says nothing of the work there. */
  readonly state: LinkState
  readonly projects: View<ProjectRow[]>
  readonly jobs: View<JobRow[]>
  readonly questions: View<QuestionRow[]>
  readonly sessions: View<SessionRow[]>
  /** What was sent and has no known answer. */
  readonly unknown: OpenChange[]
  /** Why this phone may not send a command there; null when it may. */
  may(cmd: string): Said | null
  /** Sends a change, once (changes.ts). */
  run: Changes['run']
  watch: Views['watch']
  conversation(id: string, onView: (v: View<Talk>) => void): Pick<Conversation, 'older' | 'close'>
  /** Reads everything again, or tries to connect at once. */
  refresh(): void
  /** Told of every end of a change, that of one sent before the app was started too. */
  onSettled(cb: (c: OpenChange, e: ChangeEnd) => void): () => void
}

export interface MobileClient {
  /** What was kept of the last time. Before anything else, and again where it failed: the store could not be read. */
  load(): Promise<void>
  computers(): readonly ComputerView[]
  pair(text: string, name: string, onStep: (s: PairStep) => void): { cancel(): void; done: Promise<PairStep> }
  /** Forgets a computer and all that was kept of it. Rejects where the store would not let it go. */
  remove(runtimeId: string): Promise<void>
  on(cb: () => void): () => void
  close(): void
}

/** `gone`: the computer said that this phone is not paired any more. It is listed until the person removes it. */
type Kept = Computer & { gone?: true }

const KEY = 'computers'
const KEPT_AS = 1
/** Off screen for so long, and the connections are closed: a look at another app is not worth a new sign-in. */
const OFF_SCREEN_MS = 20_000

function keptOf(v: unknown): Kept | null {
  if (!isRecord(v)) return null
  const { runtimeId, name, device, pin, keyId, port, addresses, pairedAt } = v
  const grant = savedGrant(v.grant)
  const texts = [runtimeId, name, device, pin, keyId]
  if (!grant || !texts.every((t) => typeof t === 'string') || typeof port !== 'number' || typeof pairedAt !== 'number') return null
  if (!Array.isArray(addresses) || addresses.length === 0 || !addresses.every((a) => typeof a === 'string')) return null
  return { ...({ runtimeId, name, device, pin, keyId, port, addresses, pairedAt } as Omit<Computer, 'grant'>), grant, ...(v.gone === true ? { gone: true as const } : {}) }
}

interface Unit {
  record(): Kept
  view(): ComputerView
  load(): Promise<void>
  /** Connects, and at once where it waits to. */
  connect(): void
  disconnect(): void
  /** Drops its key and all that was kept of it, but for its record. */
  clear(): Promise<void>
}

function createUnit(kept: Kept, o: { platform: Platform; version: string; onChange(): void; onRecord(): void }): Unit {
  const { platform } = o
  const { runtimeId, keyId } = kept
  let record = kept
  let view: ComputerView | null = null
  let ready: Ready | null = null
  const talks = new Map<Conversation, string>()

  const changed = (): void => {
    view = null
    o.onChange()
  }
  const keep = (over: Partial<Kept>): void => {
    record = { ...record, ...over }
    o.onRecord()
  }
  const calls = createCalls({ send: (f) => link.send(f), platform })
  const views = createViews({ runtimeId, calls, platform, onChange: changed })
  const changes = createChanges({
    runtimeId, calls, platform, onChange: changed,
    // The computer keeps its receipts by the grant, as it wrote it
    standing: () => ready && { boot: ready.bootId, grant: JSON.stringify(ready.grant) }
  })
  const heard = (events: Heard[]): void => {
    views.heard(events)
    for (const [talk, id] of talks) if (events.some((e) => e.sessionId === id)) talk.heard()
  }
  const readAll = (): void => {
    views.all()
    for (const talk of talks.keys()) talk.heard()
  }
  const follow = createFollow({ calls, platform, onAll: readAll, onHeard: heard })
  // No event tells of what is done to a session, and whoever did it looks for what came of it
  changes.onSettled((c) => {
    if (c.cmd.startsWith('sessions-')) heard([{ type: 'session.changed', sessionId: c.target }])
  })

  const clear = async (): Promise<void> => {
    link.stop()
    for (const talk of talks.keys()) talk.close()
    talks.clear()
    await Promise.all([platform.keys.drop(keyId), views.clear(), changes.clear()].map((p) => p.catch(() => {})))
  }
  const onState = (s: LinkState): void => {
    if (ready && s.at !== 'live') {
      ready = null
      follow.stop()
      calls.ended()
      changes.ended()
      views.ended()
      for (const talk of talks.keys()) talk.ended()
    }
    if (s.at === 'live') {
      ready = s.ready
      const { displayName: name, grant } = s.ready
      if (name !== record.name || JSON.stringify(grant) !== JSON.stringify(record.grant)) keep({ name, grant })
      changes.live()
      follow.start()
    }
    if (s.at === 'ended' && s.why === 'not-paired') {
      // Written first: a start after this one must not ask with a key that is gone
      keep({ gone: true })
      void clear()
    }
    changed()
  }
  const link = createLink({
    computer: kept, version: o.version, platform, onState, onFrame: calls.frame,
    onAddress: (a) => {
      if (record.addresses[0] !== a) keep({ addresses: [a, ...record.addresses.filter((x) => x !== a)] })
    }
  })

  const own = {
    may: (cmd: string) => mayAsk(cmd, record.grant),
    run: changes.run,
    watch: views.watch,
    conversation: (id: string, onView: (v: View<Talk>) => void) => {
      const talk = openConversation({ id, calls, platform, onView })
      talks.set(talk, id)
      return {
        older: talk.older,
        close: () => {
          talks.delete(talk)
          talk.close()
        }
      }
    },
    refresh: () => {
      if (ready) readAll()
      else if (!record.gone) link.now()
    },
    onSettled: changes.onSettled
  }
  return {
    record: () => record,
    view: () =>
      (view ??= {
        runtimeId, name: record.name, grant: record.grant, state: record.gone ? { at: 'ended', why: 'not-paired' } : link.state(),
        projects: views.projects(), jobs: views.jobs(), questions: views.questions(), sessions: views.sessions(), unknown: changes.unknown(), ...own
      }),
    load: async () => {
      if (!record.gone) await Promise.all([views.load(), changes.load()])
      view = null
    },
    connect: () => {
      if (record.gone) return
      link.start()
      link.now()
    },
    disconnect: link.stop,
    clear
  }
}

export function createMobileClient(o: { platform: Platform; version: string; os: 'ios' | 'android' }): MobileClient {
  const { platform } = o
  let units: Unit[] = []
  let list: readonly ComputerView[] | null = null
  let writes: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()
  /** Connections are to be up. */
  let up = platform.shown.is()
  let hiddenAt: number | null = null
  let stopTimer = (): void => {}

  const changed = (): void => {
    list = null
    for (const cb of [...listeners]) cb()
  }
  /** One write after another, each of what there is by then. */
  const save = (): Promise<unknown> => (writes = writes.catch(() => {}).then(() => platform.store.set(KEY, JSON.stringify({ as: KEPT_AS, computers: units.map((u) => u.record()) }))))
  const unitOf = (kept: Kept): Unit => createUnit(kept, { platform, version: o.version, onChange: changed, onRecord: () => void save().catch(() => {}) })
  const find = (runtimeId: string): number => units.findIndex((u) => u.record().runtimeId === runtimeId)

  const connect = (): void => {
    up = true
    for (const u of units) u.connect()
  }
  const disconnect = (): void => {
    up = false
    for (const u of units) u.disconnect()
  }
  const unwatch = platform.shown.on((shown) => {
    stopTimer()
    if (!shown) {
      hiddenAt = platform.now()
      stopTimer = platform.after(OFF_SCREEN_MS, disconnect)
      return
    }
    // A phone that holds the app still runs no timer either: what was open then is not to be trusted
    if (hiddenAt !== null && platform.now() - hiddenAt >= OFF_SCREEN_MS) disconnect()
    hiddenAt = null
    connect()
  })

  /** Takes a computer in, in the place of its earlier self where it was paired before. */
  const add = async (computer: Computer): Promise<void> => {
    const at = find(computer.runtimeId)
    const old = at < 0 ? null : units[at]
    const unit = unitOf(old ? { ...computer, addresses: [...new Set([...computer.addresses, ...old.record().addresses])] } : computer)
    units = old ? units.map((u) => (u === old ? unit : u)) : [...units, unit]
    try {
      await save()
    } catch (e) {
      units = old ? units.map((u) => (u === unit ? old : u)) : units.filter((u) => u !== unit)
      throw e
    }
    // Both keep their names and changes in one place: the old one is out of it before the new one begins
    await old?.clear()
    if (up) unit.connect()
    changed()
  }

  return {
    load: async () => {
      const text = await platform.store.get(KEY)
      let kept: unknown = null
      try {
        kept = JSON.parse(text ?? 'null')
      } catch {
        /* what nobody can read is nothing */
      }
      const rows = isRecord(kept) && Array.isArray(kept.computers) ? kept.computers : []
      units = rows.map(keptOf).filter((k) => k !== null).map(unitOf)
      await Promise.all(units.map((u) => u.load()))
      if (up) connect()
      changed()
    },
    computers: () => (list ??= units.map((u) => u.view())),
    pair: (text, name, onStep) => {
      const pairing = startPairing({ text, name, os: o.os, platform, onStep: (s) => s.at !== 'paired' && onStep(s) })
      const done = pairing.done.then(async (s): Promise<PairStep> => {
        if (s.at !== 'paired') return s
        const end = await add(s.computer).then(
          () => s,
          async (): Promise<PairStep> => {
            await platform.keys.drop(s.computer.keyId).catch(() => {})
            return { at: 'failed', why: 'failed' }
          }
        )
        onStep(end)
        return end
      })
      return { cancel: pairing.cancel, done }
    },
    remove: async (runtimeId) => {
      const at = find(runtimeId)
      if (at < 0) return
      const unit = units[at]
      units = units.filter((u) => u !== unit)
      try {
        await save()
      } catch (e) {
        units = [...units.slice(0, at), unit, ...units.slice(at)]
        throw e
      }
      await unit.clear()
      changed()
    },
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    close: () => {
      unwatch()
      stopTimer()
      disconnect()
    }
  }
}
