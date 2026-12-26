// What the screens say of a newer version installed on a remote (remote update design §5.10, §6), worked out from one
// `runtime-overview` answer, and a change followed over the link that drops with it.
import { endable, type RuntimeOverview } from '../../../core/remote/overview'
import type { RuntimeUpdate } from '../../../core/remote/update'
import type { NowState } from './remoteNow'

type T = (key: string, params?: Record<string, string | number>) => string
const NOW = 'settings.remote.now.'
const DOT = ' · '

/** `Job 1 · 세션 2`: a count per kind, a kind with none left out. */
const counted = (parts: ReadonlyArray<[string, number | null]>, t: T): string[] =>
  parts.flatMap(([kind, n]) => (n !== null && n > 0 ? [`${t(`${NOW}kind.${kind}`)} ${n}`] : []))
const joined = (parts: string[]): string | null => (parts.length === 0 ? null : parts.join(DOT))

/** What is at work, a count per kind; null when nothing is. */
export const workingText = (u: RuntimeUpdate, t: T): string | null =>
  joined(counted([['job', u.counts.job], ['session', u.counts.session], ['run', u.counts.run]], t))

/** What the change ends though nothing waits for it; null when that is nothing. */
export const endsText = (u: RuntimeUpdate, t: T): string | null =>
  joined([...(u.ends.sessions > 0 ? [t(`${NOW}update.idleSessions`, { n: u.ends.sessions })] : []), ...counted([['terminal', u.ends.terminals]], t)])

/** How many of the things waited for are named; the rest are `+n`. */
export const WAITS_NAMED = 5
export function waitsForText(u: RuntimeUpdate, t: T): string {
  const more = u.working.length + u.more - Math.min(u.working.length, WAITS_NAMED)
  return [...u.working.slice(0, WAITS_NAMED).map((w) => `${t(`${NOW}kind.${w.kind}`)} ${w.name}`), ...(more > 0 ? [`+${more}`] : [])].join(DOT)
}

/** What a change at once asks first, or null when it ends nothing. A Job is asked about too: its work is cut, and goes on
 *  in the new version only with Job Continuity on there. */
export function endsAsk(o: RuntimeOverview, name: string, t: T): { title: string; body: string } | null {
  const u = o.update
  if (!u) return null
  const list = joined(counted([['session', u.counts.session + u.ends.sessions], ['run', u.counts.run], ['terminal', u.ends.terminals]], t))
  const others = (o.rows ?? []).filter((r) => r.kind !== 'job' && endable(r) && (r.by === 'other' || r.by === 'runtime')).length
  const body = [
    ...(list !== null ? [t(`${NOW}stopAll.ends`, { list })] : []),
    ...(others > 0 ? [t(`${NOW}stopAll.others`, { n: others })] : []),
    ...(u.counts.job > 0 ? [t(o.jobContinuity ? `${NOW}update.jobs` : `${NOW}turnOff.jobsOff`)] : []),
    ...(u.ends.coordinated > 0 ? [t(`${NOW}update.coordinated`, { n: u.ends.coordinated })] : [])
  ]
  return body.length === 0 ? null : { title: t(`${NOW}update.confirmTitle`, { name }), body: body.join('\n') }
}

/** How long the screen says that a remote is changing before it goes back to what the link says. */
export const CHANGE_SHOWN_MS = 60_000

/** A change under way: to what, which Host it leaves (by when that one started), and until when it is shown. */
export interface Change {
  installed: string
  startedAt: string
  until: number
}
export const changeOf = (o: RuntimeOverview, installed: string, now: number): Change => ({ installed, startedAt: o.startedAt, until: now + CHANGE_SHOWN_MS })

/** The next step of a change: `done` is the version it changed to, once. A remote asked to change when its work is done
 *  gives no sign but the link that drops, so one that waited and stops answering is taken to be changing. */
export function changeFollow(change: Change | null, before: NowState, now: NowState, at: number): { change: Change | null; done: string | null } {
  const waited = before.phase === 'ready' && before.overview.update?.waiting === true ? changeOf(before.overview, before.overview.update.installed, at) : null
  const c = change ?? waited
  if (c === null) return { change: null, done: null }
  if (now.phase === 'ready' && now.overview.startedAt !== c.startedAt) return { change: null, done: now.overview.update === undefined ? c.installed : null }
  // Still the Host that waits: nothing has begun
  if (change === null && now.phase === 'ready') return { change: null, done: null }
  return { change: at > c.until ? null : c, done: null }
}

/** Why a remote's Astera did not start when 켜기 was pressed. An older version that refused a newer one's records (§5.6) is
 *  worded here, with what to do; anything else as it came. */
export function startFailure(r: { code: string; message: string; recordsNewer?: { installed: string; writtenBy: string } }, name: string, t: T): string {
  const n = r.recordsNewer
  if (n === undefined) return r.message
  return `${t('settings.remote.start.recordsNewer', { name, installed: n.installed, writtenBy: n.writtenBy })} ${t('settings.remote.start.recordsNewerHelp', { writtenBy: n.writtenBy })}`
}

/** The part of the Remote page a person installs a newer version by. */
export const howToInstallUrl = 'https://github.com/parsingk/Astera/blob/main/docs/remote-runtime.md#upgrading-and-going-back'
