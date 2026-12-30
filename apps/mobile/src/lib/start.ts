// Starting from this phone: a session with somebody, on what is written here, or a Job that was drafted on the computer.
import type { AgentRow, ChangeEnd, ComputerView, JobRow, UsageRow } from '../../../../packages/mobile-client/src'
import type { Key, Say } from '../words'
import { clean, failSaid, TEXT_MAX } from './changes'
import type { Said } from './toast'

export interface Starter {
  kind: 'account' | 'agent'
  id: string
  name: string
  mark?: string
  /** The fuller of its two windows, where that is known. */
  used?: { window: 'session' | 'weekly'; percent: number }
  /** There is nothing left of one of them. It can still be tried: a window may have begun anew. */
  full: boolean
}

/** Who can be started, the likeliest first. */
export function starters(usage: readonly UsageRow[], agents: readonly AgentRow[]): Starter[] {
  const accounts = usage.map(({ id, name, provider, session, weekly }): Starter => {
    const [s, w] = [session ?? -1, weekly ?? -1]
    const percent = Math.max(s, w)
    return { kind: 'account', id, name, mark: provider, ...(percent < 0 ? {} : { used: { window: w > s ? 'weekly' : 'session', percent } }), full: percent >= 100 }
  })
  const ready = agents.flatMap((a): Starter[] => (a.state === 'ready' ? [{ kind: 'agent', id: a.id, name: a.name, ...(a.mark ? { mark: a.mark } : {}), full: false }] : []))
  return [...accounts.filter((a) => !a.full), ...ready, ...accounts.filter((a) => a.full)]
}

export const usedSaid = ({ used, full }: Starter, t: Say): string | null => (full ? t('task.limited') : used ? `${t(`usage.${used.window}`)} ${used.percent}%` : null)

/** What was planned on the computer and never begun: one with a time begins by itself. */
export const draftsOf = (jobs: readonly JobRow[]): JobRow[] => jobs.filter((j) => j.outcome === 'pending' && !j.scheduled).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))

export interface Wish {
  text: string
  who: Starter
  /** Its id. */
  project: string
  /** An account's: null, or none, for the one it starts on by itself. */
  model?: string | null
}
export const startArgs = ({ text, who, project, model }: Wish): Record<string, unknown> => ({ [who.kind]: who.id, project, prompt: clean(text).trim(), ...(who.kind === 'account' && model ? { model } : {}) })
export const canStart = ({ text, who, project, live }: { text: string; who: Starter | null; project: string | null; live: boolean }): boolean =>
  live && who !== null && project !== null && clean(text).trim() !== '' && text.length <= TEXT_MAX

export interface Starting {
  change: string
  what: 'session' | 'job'
  job?: string
}
/** A screen. */
export interface Place {
  to: '/talk/[computer]/[id]' | '/job/[computer]/[id]'
  id: string
}
export interface Starts {
  /** Both answer whether it was sent: one at a time on a computer. */
  session(runtimeId: string, wish: Wish): boolean
  job(runtimeId: string, id: string): boolean
  of(runtimeId: string): Starting | null
  on(cb: () => void): () => void
  /** `place` is where what began is. */
  onEnd(cb: (runtimeId: string, s: Starting, end: ChangeEnd, place: Place | null) => void): () => void
  forget(runtimeId: string): void
}

export function createStarts(o: { run(runtimeId: string, cmd: string, args: Record<string, unknown>): ReturnType<ComputerView['run']> | null }): Starts {
  const all = new Map<string, Starting>()
  const listeners = new Set<() => void>()
  const enders = new Set<Parameters<Starts['onEnd']>[0]>()
  const go = (runtimeId: string, cmd: string, args: Record<string, unknown>, what: Omit<Starting, 'change'>): boolean => {
    if (all.has(runtimeId)) return false
    const run = o.run(runtimeId, cmd, args)
    if (!run) return false
    const s: Starting = { change: run.id, ...what }
    all.set(runtimeId, s)
    listeners.forEach((cb) => cb())
    void run.end.then((end) => {
      if (all.get(runtimeId) !== s) return
      all.delete(runtimeId)
      const made = end.at === 'done' && typeof end.body === 'object' && end.body !== null ? (end.body as { id?: unknown }).id : undefined
      const place: Place | null = end.at !== 'done' ? null : s.job !== undefined ? { to: '/job/[computer]/[id]', id: s.job } : typeof made === 'string' ? { to: '/talk/[computer]/[id]', id: made } : null
      listeners.forEach((cb) => cb())
      enders.forEach((cb) => cb(runtimeId, s, end, place))
    })
    return true
  }
  return {
    session: (runtimeId, wish) => go(runtimeId, 'sessions-create', startArgs(wish), { what: 'session' }),
    job: (runtimeId, id) => go(runtimeId, 'jobs-run', { id }, { what: 'job', job: id }),
    of: (runtimeId) => all.get(runtimeId) ?? null,
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    onEnd: (cb) => {
      enders.add(cb)
      return () => void enders.delete(cb)
    },
    forget: (runtimeId) => void all.delete(runtimeId)
  }
}

const LOST: Record<Starting['what'], Key> = { session: 'start.lost.sub', job: 'act.lost' }
/** What became of it, where that is not that it began. */
export const startSaid = (end: ChangeEnd, what: Starting['what'], t: Say): Said | null =>
  failSaid(end, { title: 'start.failed', gone: what === 'job' ? 'job.gone' : 'act.pc' }, { title: 'start.lost', sub: LOST[what] }, t)
