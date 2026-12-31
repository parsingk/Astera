// The computers this phone is paired with (Mobile M2 design §9). Each has a key, a connection, lists and changes of its own,
// under its Runtime's id, so a Job or a session is never taken by its id alone: two computers may well have the same. While
// the app is on screen all of them are connected. Off it, after a short while, none is; where the phone holds the app they stay,
// at rest, and only what happened is read (Mobile M4 design §4).
import { savedGrant, type PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { createCalls } from './calls'
import { createChanges, written, type ChangeEnd, type Changes, type OpenChange } from './changes'
import { openConversation, type Conversation, type Talk } from './conversation'
import { createFollow, type Heard } from './follow'
import { createLink, type LinkState, type Ready } from './link'
import { judge, listed, readOf, takenIn, unread, wroteTo, type Choices, type Marks, type News } from './notices'
import { startPairing, type Computer, type PairStep } from './pair'
import type { Platform } from './platform'
import { mayAsk, said, type Said } from './says'
import { createViews, type ActivityRow, type JobRow, type ProjectRow, type QuestionRow, type SessionRow, type View, type Views, type Watch } from './views'
import { isRecord } from './wire'

/** One computer as a screen shows it. The same object while nothing of it changed. */
export interface ComputerView {
  readonly runtimeId: string
  readonly name: string
  readonly grant: PhoneGrant
  /** Where it is looked for, the one it was last reached at first. */
  readonly addresses: readonly string[]
  /** How the connection stands. It says nothing of the work there. */
  readonly state: LinkState
  readonly projects: View<ProjectRow[]>
  readonly jobs: View<JobRow[]>
  readonly questions: View<QuestionRow[]>
  readonly sessions: View<SessionRow[]>
  /** What happened there, the newest first; of the sessions that said something, those this phone wrote to. */
  readonly activity: View<ActivityRow[]>
  /** The rows of it nobody looked at on this phone. */
  readonly unread: ReadonlySet<string>
  seen(rows: readonly string[] | 'all'): void
  /** What the person is to be told of, which is told with this and not again; null while nothing is known of the computer. */
  news(o: { choices: Choices; minute: number; seeing: string | null }): News | null
  /** What was sent and has no known answer. */
  readonly unknown: OpenChange[]
  /** Why this phone may not send a command there; null when it may. */
  may(cmd: string): Said | null
  /** Sends a change, once (changes.ts). */
  run: Changes['run']
  watch: Views['watch']
  /** Reads something once and keeps nothing of it. `read` gives null for a shape it does not know. */
  read<T>(cmd: string, args: Record<string, unknown>, read: (body: unknown) => T | null): Promise<{ value: T } | { problem: Said }>
  conversation(id: string, onView: (v: View<Talk>) => void): Pick<Conversation, 'older' | 'close'>
  /** Reads everything again, or tries to connect at once. */
  refresh(): void
  /** Told of every end of a change, that of one sent before the app was started too. */
  onSettled(cb: (c: OpenChange, e: ChangeEnd) => void): () => void
}

export interface MobileClient {
  /** What was kept of the last time. Before anything else, and again where it failed: the store could not be read, and until it
   *  is no computer can be paired. */
  load(): Promise<void>
  computers(): readonly ComputerView[]
  pair(text: string, name: string, onStep: (s: PairStep) => void): { cancel(): void; done: Promise<PairStep> }
  /** Forgets a computer and all that was kept of it, once the computer was asked to forget this phone. `told`: it did; where it
   *  was not, it lists this phone until a person removes it there. Rejects where the store would not let it go: it is still
   *  listed then, and may be removed again. */
  remove(runtimeId: string): Promise<{ told: boolean }>
  /** Forgets the names and states kept of every computer. One that is connected is read anew; rejects where the store would not
   *  let go of some of it. */
  forget(): Promise<void>
  on(cb: () => void): () => void
  /** Off the screen, on a phone that does not hold the app: connects, reads what happened, and lets go again, unless the app is
   *  on the screen by then. It is over within `ms`. */
  visit(ms: number): Promise<void>
  close(): void
}

/** `gone`: this phone is not paired there any more, by the computer's word or the person's. It is listed until it is removed. */
type Kept = Computer & { gone?: true }

const KEY = 'computers'
const KEPT_AS = 1
/** Off screen for so long, and the connections are closed: a look at another app is not worth a new sign-in. */
const OFF_SCREEN_MS = 20_000
/** How long a computer has to let this phone go before it is forgotten all the same. */
const LEAVE_MS = 5_000

/** A callback of the screen, so that what it throws is told and ends nothing here; `other` is what it is taken to have said. */
const guarded =
  <A extends unknown[], R>(platform: Pick<Platform, 'broke'>, run: (...a: A) => R, other: R) =>
  (...a: A): R => {
    try {
      return run(...a)
    } catch (e) {
      platform.broke(e)
      return other
    }
  }

function keptOf(v: unknown): Kept | null {
  if (!isRecord(v)) return null
  const { runtimeId, name, device, pin, keyId, port, addresses, pairedAt } = v
  const grant = savedGrant(v.grant)
  const texts = [runtimeId, name, device, pin, keyId]
  if (!grant || !texts.every((t) => typeof t === 'string') || typeof port !== 'number' || typeof pairedAt !== 'number') return null
  if (!Array.isArray(addresses) || addresses.length === 0 || !addresses.every((a) => typeof a === 'string')) return null
  return { ...({ runtimeId, name, device, pin, keyId, port, addresses, pairedAt } as Omit<Computer, 'grant'>), grant, ...(v.gone === true ? { gone: true as const } : {}) }
}

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
function marksOf(text: string | null): Marks | null {
  let v: unknown = null
  try {
    v = JSON.parse(text ?? 'null')
  } catch {
    /* what nobody can read is nothing */
  }
  if (!isRecord(v) || !isTexts(v.told) || !isTexts(v.read) || !isRecord(v.wrote)) return null
  const known = (w: unknown): boolean => isRecord(w) && (w.reply === undefined || typeof w.reply === 'string') && (w.before === undefined || w.before === null || typeof w.before === 'string')
  return Object.values(v.wrote).every(known) ? { told: v.told, read: v.read, wrote: v.wrote as Marks['wrote'] } : null
}

interface Unit {
  record(): Kept
  view(): ComputerView
  load(): Promise<void>
  /** Connects, and at once where it waits to. */
  connect(): void
  disconnect(): void
  /** Nobody sees it: it says little, and reads only what happened. Turned off, everything is read. */
  rest(on: boolean): void
  /** Finds out whether a connection that said nothing for long still lives. */
  check(): void
  /** Connects anew, whatever connection it has. */
  again(): void
  /** Asks the computer to forget this phone, where it can be asked; whether it has. */
  tell(): Promise<boolean>
  /** The person removes it: its record says that it is gone, so that a start after this one drops what this one could not. */
  leave(on: boolean): void
  /** Drops the names and states kept of it, and reads them anew where it is connected. */
  forget(): Promise<void>
  /** Drops its key and all that was kept of it, but for its record. Rejects where some of it is still there. */
  clear(): Promise<void>
}

function createUnit(kept: Kept, o: { platform: Platform; version: string; onChange(): void; onRecord(): void }): Unit {
  const { platform } = o
  const { runtimeId, keyId } = kept
  let record = kept
  let view: ComputerView | null = null
  let ready: Ready | null = null
  let leaving = false
  let resting = false
  /** This phone is not on the computer's list. */
  let told = kept.gone === true
  const talks = new Map<Conversation, string>()
  const marksKey = `marks:${runtimeId}`
  let marks: Marks | null = null
  let marksWrites: Promise<unknown> = Promise.resolve()
  /** The row a session had as it was written to, by the change: the reply may be here before the change's own answer. */
  const befores = new Map<string, string | null>()
  /** The sessions written to before it was known what had happened there. */
  const early = new Set<string>()
  /** The projects this phone may see since these rows were read. */
  let opened: { projects: Set<string>; since: ActivityRow[] | null } | null = null

  const changed = (): void => {
    view = null
    o.onChange()
  }
  const keep = (over: Partial<Kept>): void => {
    record = { ...record, ...over }
    o.onRecord()
  }
  const calls = createCalls({ send: (f) => link.send(f), platform })
  const views = createViews({
    runtimeId, calls, platform,
    onChange: () => {
      const rows = views.activity().value
      if (rows) {
        const of = opened && rows !== opened.since ? opened.projects : undefined
        if (of) opened = null
        let m = takenIn(rows, marks, of)
        for (const session of early) m = wroteTo(m, session, rowOf(session))
        early.clear()
        mark(m)
      }
      changed()
    }
  })
  const mark = (m: Marks): boolean => {
    if (m === marks || record.gone) return false
    marks = m
    // One that is not kept is told of again after the next start
    marksWrites = marksWrites.then(() => platform.store.set(marksKey, JSON.stringify(marks))).catch(() => {})
    return true
  }
  const rowOf = (session: string): string | null => views.activity().value?.find((r) => r.session?.id === session)?.id ?? null
  const changes = createChanges({
    runtimeId, calls, platform, onChange: changed,
    // The computer keeps its receipts by the grant, as it wrote it
    standing: () => ready && { boot: ready.bootId, grant: JSON.stringify(ready.grant) }
  })
  const heard = (events: Heard[]): void => {
    views.heard(events)
    if (resting) return
    for (const [talk, id] of talks) if (events.some((e) => e.sessionId === id)) talk.heard()
  }
  const readAll = (): void => {
    views.all()
    if (resting) return
    for (const talk of talks.keys()) talk.heard()
  }
  const follow = createFollow({ calls, platform, onAll: readAll, onHeard: heard })
  // Not everything that is done has an event that tells of it, and whoever did it looks for what came of it. A command is
  // named for what it changes: `sessions-send`, `runs-stop`.
  changes.onSettled((c, e) => {
    const before = befores.get(c.id) ?? null
    befores.delete(c.id)
    const session = c.cmd === 'sessions-send' ? c.target : c.cmd === 'sessions-create' && e.at === 'done' && isRecord(e.body) ? e.body.id : undefined
    if (e.at === 'done' && typeof session === 'string') {
      const rows = views.activity().value
      if (!rows) early.add(session)
      else if (mark(takenIn(rows, wroteTo(marks ?? takenIn(rows, null), session, before)))) changed()
    }
    const of = c.cmd.slice(0, c.cmd.indexOf('s-'))
    heard([{ type: `${of}.changed`, ...(of === 'session' ? { sessionId: c.target } : of === 'task' ? { taskId: c.target } : {}) }])
  })

  const clear = async (): Promise<void> => {
    record = { ...record, gone: true }
    link.stop()
    for (const talk of talks.keys()) talk.close()
    talks.clear()
    changed()
    const all = await Promise.allSettled([platform.keys.drop(keyId), views.clear(), changes.clear(), marksWrites.then(() => platform.store.drop(marksKey))].map((p) => written(platform, p)))
    const failed = all.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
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
      const more = grant.projects.filter((p) => !record.grant.projects.includes(p))
      if (more.length > 0) opened = { projects: new Set([...(opened?.projects ?? []), ...more]), since: views.activity().value }
      if (name !== record.name || JSON.stringify(grant) !== JSON.stringify(record.grant)) keep({ name, grant })
      changes.live()
      follow.start()
    }
    if (s.at === 'ended' && s.why === 'not-paired') {
      told = true
      // Written first: a start after this one must not ask with a key that is gone
      keep({ gone: true })
      // What is still there after this goes at the next start
      void clear().catch(() => {})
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
    run: (cmd: string, args: Record<string, unknown>) => {
      const before = cmd === 'sessions-send' ? rowOf(String(args.id)) : null
      const sent = changes.run(cmd, args)
      if (cmd === 'sessions-send' && !befores.has(sent.id)) befores.set(sent.id, before)
      return sent
    },
    seen: (ids: readonly string[] | 'all') => {
      const rows = views.activity().value ?? []
      if (marks && mark(readOf(marks, ids === 'all' ? rows.map((r) => r.id) : ids, rows))) changed()
    },
    news: (n: { choices: Choices; minute: number; seeing: string | null }): News | null => {
      const { value, problem } = views.activity()
      if (value === null || !marks) return problem ? { show: [], stay: new Set(), quiet: false } : null
      const { marks: next, ...news } = judge({ rows: value, marks, now: platform.now(), ...n })
      const read = marks.read
      if (mark(next) && next.read !== read) changed()
      return news
    },
    watch: <T>(cmd: string, args: Record<string, unknown>, w: Watch<T>) =>
      views.watch<T>(cmd, args, { read: guarded(platform, w.read, null), hears: guarded(platform, w.hears, true), onView: guarded(platform, w.onView, undefined), every: w.every }),
    read: async <T>(cmd: string, args: Record<string, unknown>, read: (body: unknown) => T | null): Promise<{ value: T } | { problem: Said }> => {
      const r = await calls.call(cmd, args)
      if (r.ok === null) return { problem: { say: 'not-reached' } }
      if (!r.ok) return { problem: said(r) }
      const value = guarded(platform, read, null)(r.body)
      return value === null ? { problem: { say: 'unknown', code: 'SHAPE' } } : { value }
    },
    conversation: (id: string, onView: (v: View<Talk>) => void) => {
      const talk = openConversation({ id, calls, platform, onView: guarded(platform, onView, undefined) })
      talks.set(talk, id)
      if (!resting) talk.heard()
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
    onSettled: (cb: (c: OpenChange, e: ChangeEnd) => void) => changes.onSettled(guarded(platform, cb, undefined))
  }
  const activity = (): Pick<ComputerView, 'activity' | 'unread'> => {
    const { value, ...v } = views.activity()
    return { activity: { ...v, value: value && marks ? listed(value, marks) : value }, unread: value && marks ? unread(value, marks) : new Set() }
  }
  return {
    record: () => (leaving ? { ...record, gone: true } : record),
    view: () =>
      (view ??= {
        runtimeId, name: record.name, grant: record.grant, addresses: record.addresses, state: record.gone ? { at: 'ended', why: 'not-paired' } : link.state(),
        projects: views.projects(), jobs: views.jobs(), questions: views.questions(), sessions: views.sessions(), ...activity(), unknown: changes.unknown(), ...own
      }),
    load: async () => {
      if (record.gone) void clear().catch(() => {})
      else await Promise.all([views.load(), changes.load(), platform.store.get(marksKey).then((t) => void (marks = marksOf(t)), () => {})])
      view = null
    },
    connect: () => {
      if (record.gone || leaving) return
      link.start()
      link.now()
    },
    disconnect: link.stop,
    rest: (on) => {
      if (resting === on) return
      resting = on
      views.rest(on)
      if (on) for (const talk of talks.keys()) talk.ended()
      link.rest(on)
      // It reads everything once it is turned off
      follow.rest(on)
    },
    check: link.check,
    again: link.again,
    tell: async () => {
      // Its answer, or the connection it closes: either may come first
      if (ready && (await calls.call('phones-leave', {}, { ms: LEAVE_MS })).ok) told = true
      return told
    },
    leave: (on) => void (leaving = on),
    forget: () => {
      const gone = written(platform, views.forget())
      if (ready) views.all()
      return gone
    },
    clear
  }
}

export function createMobileClient(o: { platform: Platform; version: string; os: 'ios' | 'android' }): MobileClient {
  const { platform } = o
  let units: Unit[] = []
  let list: readonly ComputerView[] | null = null
  let loading: Promise<void> | null = null
  /** Which computers there are is known. */
  let loaded = false
  let writes: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()
  const held = (): boolean => platform.hold?.is() === true
  /** What the connections are to be: `rest` is up, with nobody to see what they bring. */
  let at: 'on' | 'rest' | 'off' = platform.shown.is() ? 'on' : held() ? 'rest' : 'off'
  let hiddenAt: number | null = null
  let stopTimer = (): void => {}

  const changed = (): void => {
    list = null
    for (const cb of [...listeners]) cb()
  }
  /** One write after another, each of what there is by then. */
  const save = (): Promise<unknown> => (writes = writes.catch(() => {}).then(() => platform.store.set(KEY, JSON.stringify({ as: KEPT_AS, computers: units.map((u) => u.record()) }))))
  /** After a write that failed as well: one that was given up may still be made, and what holds comes after it. */
  const saveSoon = (): void => void save().catch(() => {})
  const unitOf = (kept: Kept): Unit => createUnit(kept, { platform, version: o.version, onChange: changed, onRecord: saveSoon })
  const find = (runtimeId: string): number => units.findIndex((u) => u.record().runtimeId === runtimeId)

  const put = (u: Unit): void => {
    if (at === 'off') return u.disconnect()
    u.rest(at === 'rest')
    u.connect()
  }
  const go = (to: typeof at): void => {
    at = to
    for (const u of units) put(u)
  }
  const leave = (): void => go(held() ? 'rest' : 'off')
  const unwatch = platform.shown.on((shown) => {
    stopTimer()
    if (!shown) {
      hiddenAt = platform.now()
      stopTimer = platform.after(OFF_SCREEN_MS, leave)
      return
    }
    // A phone that stops the app runs no timer either: what was open then is not to be trusted. At rest it is asked instead
    if (at === 'on' && hiddenAt !== null && platform.now() - hiddenAt >= OFF_SCREEN_MS) go('off')
    hiddenAt = null
    go('on')
  })
  const unhold = platform.hold?.on(() => {
    // On the screen, and for a while after it, the connections are up either way
    if (at !== 'on') leave()
  })
  const untick = platform.hold?.onTick(() => {
    if (at === 'rest') for (const u of units) u.check()
  })
  const unmove = platform.network.on(() => {
    if (at !== 'off') for (const u of units) u.again()
  })

  /** Takes a computer in, in the place of its earlier self where it was paired before. */
  const add = async (computer: Computer): Promise<void> => {
    const at = find(computer.runtimeId)
    const old = at < 0 ? null : units[at]
    const unit = unitOf(old ? { ...computer, addresses: [...new Set([...computer.addresses, ...old.record().addresses])] } : computer)
    units = old ? units.map((u) => (u === old ? unit : u)) : [...units, unit]
    try {
      await written(platform, save())
    } catch (e) {
      units = old ? units.map((u) => (u === unit ? old : u)) : units.filter((u) => u !== unit)
      saveSoon()
      changed()
      throw e
    }
    // Both keep their names and changes in one place: the old one is out of it before the new one begins
    await old?.clear().catch(() => {})
    put(unit)
    changed()
  }

  const load = async (): Promise<void> => {
    const text = await platform.store.get(KEY)
    let kept: unknown = null
    try {
      kept = JSON.parse(text ?? 'null')
    } catch {
      /* what nobody can read is nothing */
    }
    const rows = isRecord(kept) && Array.isArray(kept.computers) ? kept.computers : []
    const all = rows.map(keptOf).filter((k) => k !== null).map(unitOf)
    await Promise.all(all.map((u) => u.load()))
    units = all
    loaded = true
    if (at !== 'off') go(at)
    changed()
  }

  return {
    load: () =>
      (loading ??= load().catch((e: unknown) => {
        loading = null
        throw e
      })),
    computers: () => (list ??= units.map((u) => u.view())),
    pair: (text, name, step) => {
      const onStep = guarded(platform, step, undefined)
      if (!loaded) {
        // It would be written over the ones that could not be read
        const s: PairStep = { at: 'failed', why: 'failed' }
        onStep(s)
        return { cancel: () => {}, done: Promise.resolve(s) }
      }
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
      const unit = units[find(runtimeId)]
      if (!unit) return { told: false }
      const told = await unit.tell()
      unit.leave(true)
      try {
        await written(platform, save())
      } catch (e) {
        unit.leave(false)
        saveSoon()
        throw e
      }
      await unit.clear()
      const at = units.indexOf(unit)
      if (at < 0) return { told }
      units = units.filter((u) => u !== unit)
      changed()
      try {
        await written(platform, save())
      } catch (e) {
        units = [...units.slice(0, at), unit, ...units.slice(at)]
        saveSoon()
        changed()
        throw e
      }
      return { told }
    },
    forget: async () => {
      const failed = (await Promise.allSettled(units.map((u) => u.forget()))).find((r) => r.status === 'rejected')
      if (failed) throw failed.reason
    },
    on: (cb) => {
      const one = guarded(platform, cb, undefined)
      listeners.add(one)
      return () => void listeners.delete(one)
    },
    visit: (ms) => {
      if (at !== 'off') return Promise.resolve()
      const from = platform.now()
      const over = (): boolean => loaded && units.every((u) => u.view().state.at === 'ended' || (u.view().activity.readAt ?? -1) >= from)
      return new Promise((done) => {
        const end = (): void => {
          stop()
          listeners.delete(look)
          if (at === 'rest' && !held()) go('off')
          done()
        }
        const look = (): void => {
          if (over()) end()
        }
        const stop = platform.after(ms, end)
        listeners.add(look)
        go('rest')
        look()
      })
    },
    close: () => {
      unwatch()
      unhold?.()
      untick?.()
      unmove()
      stopTimer()
      go('off')
    }
  }
}
