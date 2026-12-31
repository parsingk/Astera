// The one client of the app, and how a screen follows it.
import Constants from 'expo-constants'
import { getLocales } from 'expo-localization'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Appearance, AppState, Platform } from 'react-native'
import { agentRows, createMobileClient, diffRead, filesRead, jobDetail, loadOf, namedOutput, sessionModels, taskOutputs, taskResult, usageRows, type AgentRow, type ComputerView, type DiffRead, type FileRow, type FilesRead, type JobDetail, type LinkState, type Load, type PairStep, type Said, type SessionModels, type Talk, type TaskOutputs, type TaskResult, type UsageRow, type View } from '../../../packages/mobile-client/src'
import Link, { type NetworkKind } from '../modules/astera-link'
import { createExample, EXAMPLE, EXAMPLE_CODE, withExample } from './example'
import { createAnswers, type Answered } from './lib/ask'
import { createSends, type Sent } from './lib/changes'
import { chosenOf, isGone } from './lib/computer'
import { createDrafts } from './lib/drafts'
import { isOver as isExampleOver, realOnes } from './lib/example'
import { createHeld } from './lib/held'
import { isComing, steady, type Net } from './lib/link'
import { createLock } from './lib/lock'
import { createPairing } from './lib/pairing'
import { createPrefs, type Prefs } from './lib/prefs'
import { isOver, shownOf } from './lib/result'
import { createSave } from './lib/save'
import { createStarts, starters, type Starter, type Starting } from './lib/start'
import { createToast } from './lib/toast'
import { createPlatform } from './platform'
import { languageOf, type Language } from './words'

const platform = createPlatform()
export const { after } = platform
export const prefs = createPrefs({ get: (k) => Link.read(k), set: (k, v) => Link.write(k, v) })
/** What the app speaks, for whoever is no screen. */
export const language = (): Language => {
  const { language: chosen } = prefs.now()
  return chosen === 'system' ? languageOf(getLocales().map((l) => l.languageCode)) : chosen
}
const example = createExample({ language, now: platform.now, after })
export const client = createMobileClient({ platform: withExample(platform, example), version: Constants.expoConfig?.version ?? '', os: Platform.OS === 'ios' ? 'ios' : 'android' })
export const pairing = createPairing(
  (text, name, step) =>
    client.pair(text, name, (s) => {
      // Whoever pairs with a computer wants to see that one
      if (s.at === 'paired') prefs.set({ computer: s.computer.runtimeId })
      step(s)
    }),
  () => Link.phoneName()
)

/** Looks around without a PC. False where this phone could not keep the example. */
export const lookAround = async (): Promise<boolean> => {
  const end = await client.pair(EXAMPLE_CODE, EXAMPLE, (s) => {
    if (s.at === 'paired') prefs.set({ computer: EXAMPLE })
  }).done
  return end.at === 'paired'
}
let spoken: Language | null = null
const speak = (): void => {
  if (spoken === language()) return
  spoken = language()
  example.tell()
}
prefs.on(speak)
AppState.addEventListener('change', speak)
let leaving = false
/** The example goes with the first real computer. One that could not go now does at the next start. */
client.on(() => {
  if (leaving || !isExampleOver(client.computers())) return
  leaving = true
  client.remove(EXAMPLE).then(() => void (leaving = false), () => {})
})

/** What the person sent and is writing. */
const run = (runtimeId: string, cmd: string, args: Record<string, unknown>) => client.computers().find((c) => c.runtimeId === runtimeId)?.run(cmd, args) ?? null
export const sends = createSends({ run })
export const answers = createAnswers({ run })
export const starting = createStarts({ run })
export const toast = createToast()
export const drafts = createDrafts()
/** The file that is saved to this phone, whatever screen is up. */
export const saves = createSave({
  phone: {
    start: (...a) => Link.saveStart(...a),
    put: (...a) => Link.savePut(...a),
    end: (id) => Link.saveEnd(id),
    drop: (id) => Link.saveDrop(id)
  },
  newId: () => Link.newId(),
  after
})
AppState.addEventListener('change', (to) => saves.onScreen(to !== 'background'))
/** What is written for a session that is not there yet is kept as one to it. */
export const NEW = 'new'
starting.onEnd((runtimeId, s, end) => {
  if (s.what === 'session' && end.at === 'done') drafts.set(runtimeId, NEW, '')
})
const followed = new Map<string, () => void>()
const there = new Set<string>()
client.on(() => {
  const here = new Map(client.computers().filter((c) => !isGone(c)).map((c) => [c.runtimeId, c]))
  for (const [id, c] of here) {
    if (!followed.has(id)) followed.set(id, c.onSettled((change, end) => sends.settled(id, change, end)))
    if (c.state.at !== 'live') there.delete(id)
    else if (!there.has(id)) {
      there.add(id)
      saves.retry(id)
    }
  }
  for (const [id, stop] of followed) {
    if (here.has(id)) continue
    stop()
    followed.delete(id)
    there.delete(id)
    sends.forget(id)
    answers.forget(id)
    drafts.forget(id)
    starting.forget(id)
    saves.forget(id)
  }
})
export const useSends = (runtimeId: string, id: string): readonly Sent[] => useSyncExternalStore(sends.on, () => sends.of(runtimeId, id))

export const useAnswered = (runtimeId: string, key: string): Answered | null => useSyncExternalStore(answers.on, () => answers.of(runtimeId, key))

export const useStarting = (runtimeId: string): Starting | null => useSyncExternalStore(starting.on, () => starting.of(runtimeId))

/** Where what is asked is on the screen now. */
const shown = new Map<string, ('sheet' | 'card')[]>()
export const shownAs = (runtimeId: string, key: string): 'sheet' | 'card' | null => {
  const at = shown.get(`${runtimeId} ${key}`) ?? []
  return at.includes('sheet') ? 'sheet' : (at[0] ?? null)
}
/** Until what it gives is called. */
export function shows(runtimeId: string, key: string, as: 'sheet' | 'card'): () => void {
  const at = `${runtimeId} ${key}`
  shown.set(at, [...(shown.get(at) ?? []), as])
  return () => {
    const left = shown.get(at)!
    left.splice(left.indexOf(as), 1)
    if (left.length === 0) shown.delete(at)
  }
}
export function useShown(runtimeId: string, key: string, as: 'sheet' | 'card'): void {
  useEffect(() => shows(runtimeId, key, as), [runtimeId, key, as])
}

/** What the system draws for this app (the keyboard, a question of its own) goes by the choice too. */
const dress = (): void => {
  const { theme } = prefs.now()
  Appearance.setColorScheme(theme === 'system' ? 'unspecified' : theme)
}
prefs.on(dress)

/** Where there is no computer there is nothing to lock. */
const guarded = (): boolean => prefs.now().lock && realOnes(client.computers()).length > 0
export const lock = createLock({ lockable: () => Link.lockable(), now: Date.now, on: guarded })
export const useLocked = (): boolean => useSyncExternalStore(lock.on, lock.is) === 'locked'
/** One that comes back locked is locked still: only this tells that it came. */
export const useLockTimes = (): number => useSyncExternalStore(lock.on, lock.times)
let covers = false
const cover = (): void => {
  if (guarded() === covers) return
  covers = !covers
  Link.cover(covers)
}
prefs.on(cover)
client.on(cover)
AppState.addEventListener('change', (to) => {
  if (to === 'background') lock.left()
  if (to !== 'active') return
  lock.back()
  // The lock is on the screen a frame after it was asked for
  requestAnimationFrame(() => requestAnimationFrame(() => Link.uncover()))
})

/** What was kept of the last time: being read, read, or not readable. */
export type Start = 'reading' | 'ready' | 'unread'
let start: Start = 'reading'
const starts = new Set<() => void>()
const now = (s: Start): void => {
  start = s
  starts.forEach((cb) => cb())
}
export function load(): void {
  now('reading')
  void prefs
    .load()
    .then(() => {
      if (prefs.now().theme !== 'system') dress()
      return client.load()
    })
    .then(() => {
      cover()
      lock.start()
      now('ready')
    }, () => now('unread'))
}
load()
/** Which computers there are is known. */
export const isReady = (): boolean => start === 'ready'
export const onStart = (cb: () => void): void => void starts.add(cb)

export const useStart = (): Start =>
  useSyncExternalStore((cb) => {
    starts.add(cb)
    return () => void starts.delete(cb)
  }, () => start)

export const useComputers = (): readonly ComputerView[] => useSyncExternalStore(client.on, client.computers)
export const useComputer = (runtimeId: string): ComputerView | undefined => useComputers().find((c) => c.runtimeId === runtimeId)
export const usePrefs = (): Prefs => useSyncExternalStore(prefs.on, prefs.now)
/** The one whose lists the tabs show. */
export const useChosen = (): ComputerView | undefined => chosenOf(useComputers(), usePrefs().computer)

const states = new Map<string, LinkState>()
/** What came of the last try to connect, and when. */
const ends = new Map<string, { state: LinkState; at: number }>()
// Before any screen hears of a change, for this module is there before the first of them
client.on(() =>
  client.computers().forEach(({ runtimeId, state }) => {
    states.set(runtimeId, steady(states.get(runtimeId), state))
    if (!isComing(state) && ends.get(runtimeId)?.state !== state) ends.set(runtimeId, { state, at: Date.now() })
  })
)
/** How the connection to it is shown. */
export const stateOf = (c: ComputerView): LinkState => states.get(c.runtimeId) ?? c.state

export const useNetwork = (): NetworkKind =>
  useSyncExternalStore((cb) => {
    const s = Link.addListener('network', cb)
    return () => s.remove()
  }, () => Link.network())

/** The same, or that the phone keeps this app from it: what there is to say where no computer answers. */
export function useNet(): Net {
  const on = useNetwork()
  const denied = useSyncExternalStore((cb) => {
    const s = Link.addListener('denied', cb)
    return () => s.remove()
  }, () => Link.denied())
  return denied && on !== 'none' ? 'denied' : on
}

/** How the connection stands as of when, and a look at it anew. */
export function useCheck(c: ComputerView): { state: LinkState; at: number | null; again(): void } {
  const [asked, setAsked] = useState<{ state: LinkState; readAt: number } | null>(null)
  // An answer to anything shows that it stands
  const readAt = Math.max(...[c.jobs, c.sessions, c.questions, c.projects].map((v) => (v.kept ? 0 : (v.readAt ?? 0))))
  const came = asked !== null && !isComing(c.state) && (c.state !== asked.state || (c.state.at === 'live' && readAt !== asked.readAt))
  useEffect(() => {
    if (came) setAsked(null)
  }, [came])
  const looks = asked !== null && !came
  const end = ends.get(c.runtimeId)
  return {
    state: !looks ? stateOf(c) : isComing(c.state) ? c.state : { at: 'connecting' },
    at: looks || !end ? null : c.state.at === 'live' ? Math.max(readAt, end.at) : end.at,
    again: () => {
      setAsked({ state: c.state, readAt })
      c.refresh()
    }
  }
}

/** How much of it is in use, and of the accounts on it: null until it says, or where it does not. */
export function useFares(c: ComputerView): { load: Load | null; usage: UsageRow[] | null } {
  const [load, setLoad] = useState<Load | null>(null)
  const [usage, setUsage] = useState<UsageRow[] | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    setLoad(null)
    setUsage(null)
    const at = client.computers().find((x) => x.runtimeId === runtimeId)
    const stops = [
      at?.watch('runtime-overview', {}, { read: loadOf, hears: () => false, onView: (v) => setLoad(v.value), every: 10_000 }),
      at?.watch('accounts-usage', {}, { read: usageRows, hears: () => false, onView: (v) => setUsage(v.value) })
    ]
    return () => stops.forEach((stop) => stop?.())
  }, [runtimeId])
  return { load, usage }
}

/** Who can be started on it; null until it said. */
export function useStarters(c: ComputerView): Starter[] | null {
  const [usage, setUsage] = useState<UsageRow[] | null>(null)
  const [agents, setAgents] = useState<AgentRow[] | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    const at = client.computers().find((x) => x.runtimeId === runtimeId)
    // One that it does not say is no reason to hold back the other
    const stops = [
      at?.watch('accounts-usage', {}, { read: usageRows, hears: () => false, onView: (v) => (v.value || v.problem) && setUsage(v.value ?? []) }),
      at?.watch('agents-list', {}, { read: agentRows, hears: () => false, onView: (v) => (v.value || v.problem) && setAgents(v.value ?? []) })
    ]
    return () => stops.forEach((stop) => stop?.())
  }, [runtimeId])
  return useMemo(() => usage && agents && starters(usage, agents), [usage, agents])
}

/** One Job with its Tasks, kept current while a screen shows it. */
export function useJob(c: ComputerView, id: string): View<JobDetail> | null {
  const [view, setView] = useState<View<JobDetail> | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    setView(null)
    const at = client.computers().find((x) => x.runtimeId === runtimeId)
    // What a session waits for is said of the session alone, and what this phone did of nothing
    return at?.watch('jobs-get', { id }, { read: jobDetail, hears: (e) => e.jobId === undefined || e.jobId === id, onView: setView })
  }, [runtimeId, id])
  return view
}
/** What was said in one session, read while a screen shows it. Where it is not `open` none of it is asked for or held. */
export function useTalk(c: ComputerView, id: string, open: boolean): { view: View<Talk> | null; older(): Promise<boolean> } {
  const [view, setView] = useState<View<Talk> | null>(null)
  const current = useRef<ReturnType<ComputerView['conversation']> | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    if (!open) return
    const talk = client.computers().find((x) => x.runtimeId === runtimeId)?.conversation(id, (v) => {
      if (v.value) sends.heard(runtimeId, id, v.value.turns)
      setView(v)
    })
    current.current = talk ?? null
    return () => {
      current.current = null
      talk?.close()
      setView(null)
    }
  }, [runtimeId, id, open])
  return { view: open ? view : null, older: useCallback(async () => (await current.current?.older()) ?? false, []) }
}

/** No event says that the model was changed on the computer: it is read as often as a conversation at rest is. */
const MODELS_MS = 10_000
/** The model of one session and what may be picked instead, kept current while a screen shows it. */
export function useModels(c: ComputerView, id: string, open: boolean): View<SessionModels> | null {
  const [view, setView] = useState<View<SessionModels> | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    if (!open) return
    const stop = client.computers().find((x) => x.runtimeId === runtimeId)?.watch('sessions-models', { id }, { read: sessionModels, hears: (e) => e.sessionId === id, onView: setView, every: MODELS_MS })
    return () => {
      stop?.()
      setView(null)
    }
  }, [runtimeId, id, open])
  return view
}

const held = createHeld()
function useHeld(key: string, start: (put: (value: unknown) => void) => () => void): unknown {
  return useSyncExternalStore(useCallback((cb) => held.on(key, start, cb), [key]), () => held.of(key))
}

/** While its checks run again it is read more often: nobody says when they are done. */
const CHECKING_MS = 5_000
/** What a Task came to, kept current while a screen shows it. */
export function useResult(c: ComputerView, id: string): View<TaskResult> | null {
  const { runtimeId } = c
  const view = useHeld(`result ${runtimeId} ${id}`, (put) => {
    let now: TaskResult | null = null
    const stop = client.computers().find((x) => x.runtimeId === runtimeId)?.watch('tasks-result', { id }, {
      read: taskResult,
      hears: (e) => e.taskId === id,
      onView: (v) => {
        now = v.value
        put(v)
      },
      every: () => (now?.recheck ? CHECKING_MS : undefined)
    })
    return stop ?? (() => {})
  })
  return (view as View<TaskResult> | undefined) ?? null
}

export type Got<T> = { value: T } | { problem: Said }
/** What is read once for a screen, and again where the connection was not there for it: `got` is null until it is here. `of`
 *  is what it is read of: another is another, and `last` is what was read of an earlier one. Where there are no `args` yet
 *  nothing is asked. */
export function useRead<T>(c: ComputerView, cmd: string, args: Record<string, unknown> | null, read: (body: unknown) => T | null, of = ''): { got: Got<T> | null; last: Got<T> | null; again(): void } {
  const [turn, setTurn] = useState(0)
  const { runtimeId } = c
  const what = args ? JSON.stringify([cmd, runtimeId, args]) : ''
  const got = (useHeld(args ? JSON.stringify([what, of, turn]) : '', (put) => {
    const at = client.computers().find((x) => x.runtimeId === runtimeId)
    if (args && at) void at.read(cmd, args, read).then(put)
    return () => {}
  }) ?? null) as Got<T> | null
  const live = c.state.at === 'live'
  const missed = got !== null && 'problem' in got && got.problem.say === 'not-reached'
  const again = useCallback(() => setTurn((n) => n + 1), [])
  useEffect(() => {
    if (live && missed) again()
    // One that was not reached while the connection stood is the person's to ask for again
  }, [live])
  const [last, setLast] = useState<{ what: string; got: Got<T> } | null>(null)
  useEffect(() => {
    if (got && 'value' in got) setLast({ what, got })
  }, [got, what])
  return { got, last: last?.what === what ? last.got : null, again }
}

/** The moment of a Task its files and their diffs are read of. */
const momentOf = (r: TaskResult): string => [r.status, r.revision, r.commit.now].join(' ')

/** The files a Task changed. While those of a later moment are read the earlier ones stay, and while it is worked on they stay
 *  where that reading failed too: another comes. */
export function useFiles(c: ComputerView, id: string, r: TaskResult | null): { got: Got<FilesRead> | null; again(): void } {
  const { got, last, again } = useRead(c, 'runs-changed-files', r && { id: r.runId, taskId: id }, filesRead, r ? momentOf(r) : '')
  return { got: shownOf(got, last, r === null || isOver(r)), again }
}
/** The videos and images it made, and what stays of an earlier reading as with its files. */
export function useOutputs(c: ComputerView, id: string, r: TaskResult | null): { got: Got<TaskOutputs> | null; again(): void } {
  const { got, last, again } = useRead(c, 'tasks-media', r && { id }, taskOutputs, r ? momentOf(r) : '')
  return { got: shownOf(got, last, r === null || isOver(r)), again }
}
/** A video or an image a session's conversation names, as it is when it is asked for. */
export function useNamed(c: ComputerView, id: string, file: string): { got: Got<NonNullable<ReturnType<typeof namedOutput>>> | null; again(): void } {
  return useRead(c, 'sessions-media', { id, file }, namedOutput)
}
/** What changed in one of them. */
export function useDiff(c: ComputerView, id: string, r: TaskResult, file: FileRow): { got: Got<DiffRead> | null; again(): void } {
  const { got, last, again } = useRead(c, 'runs-diff', file.binary ? null : { id: r.runId, taskId: id, file: file.id }, diffRead, momentOf(r))
  return { got: got ?? last, again }
}
export const usePairing = (): PairStep | null => useSyncExternalStore(pairing.on, pairing.step)
