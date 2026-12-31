// Which of what happened the person is told of, what is unread, and what of it may stay up (Mobile M4 design §4). It is worked
// out from the computer's list and what this phone has told, shown and written. Rows are known by their ids alone: the
// computer's clock is not this phone's.
import type { ActivityRow } from './views'

/** What this phone has done with one computer's rows, the newest first. */
export interface Marks {
  told: string[]
  read: string[]
  /** The sessions it wrote to. `before` is there until the reply is: the row each had as it was written to. `reply` is the last
   *  that came. */
  wrote: Record<string, { before?: string | null; reply?: string }>
}
export const NO_MARKS: Marks = { told: [], read: [], wrote: {} }

export type NoticeKind = 'asks' | 'ends' | 'replies'
/** `quiet` is in minutes of the day, and may go over midnight. */
export type Choices = Record<NoticeKind, boolean> & { quiet: { from: number; to: number } | null }
export interface Notice {
  /** What it is of: the next of the same takes its place. */
  subject: string
  kind: NoticeKind
  row: ActivityRow
}
export interface News {
  show: Notice[]
  /** What a notice may be up for; those of anything else are to go. */
  stay: ReadonlySet<string>
  /** Now is no time for a notice outside the app. */
  quiet: boolean
}

const KEPT_MAX = 200
const TELL_MS = 24 * 60 * 60_000

export const subjectOf = (r: ActivityRow): string => (r.job ? `job:${r.job.id}` : `session:${r.session!.id}`)

/** What the computer's list still has (`rows`) is not let go of for what came after it: it would be new again. */
const added = (had: string[], ids: readonly string[], rows: readonly ActivityRow[]): string[] => {
  const fresh = ids.filter((id) => !had.includes(id))
  if (fresh.length === 0) return had
  const all = new Set([...fresh, ...had])
  return [...new Set([...rows.map((r) => r.id).filter((id) => all.has(id)), ...all])].slice(0, KEPT_MAX)
}
const wrote = (m: Marks, session: string, at: Marks['wrote'][string]): Marks => {
  const { [session]: _had, ...others } = m.wrote
  return { ...m, wrote: Object.fromEntries([...Object.entries(others), [session, at] as const].slice(-KEPT_MAX)) }
}

/** The marks once these rows are here. At the first look all of them are of before, and so are those of a project this phone
 *  may see only since then (`opened`). */
export function takenIn(rows: readonly ActivityRow[], marks: Marks | null, opened: ReadonlySet<string> = new Set()): Marks {
  const before = rows.filter((r) => !marks || opened.has((r.job ?? r.session)?.projectId ?? '')).map((r) => r.id)
  let m = before.length > 0 ? { ...(marks ?? NO_MARKS), told: added(marks?.told ?? [], before, rows), read: added(marks?.read ?? [], before, rows) } : (marks ?? NO_MARKS)
  for (const { what, session, id } of rows) {
    const waits = what === 'replied' && session ? m.wrote[session.id] : undefined
    if (waits?.before !== undefined && waits.before !== id) m = wrote(m, session!.id, { reply: id })
  }
  return m
}
/** This phone wrote to a session, which had this row then. */
export const wroteTo = (m: Marks, session: string, before: string | null): Marks => {
  const reply = m.wrote[session]?.reply
  return wrote(m, session, { before, ...(reply !== undefined ? { reply } : {}) })
}
export const readOf = (m: Marks, ids: readonly string[], rows: readonly ActivityRow[]): Marks => {
  const read = added(m.read, ids, rows)
  return read === m.read ? m : { ...m, read }
}

/** The rows a person sees: a session that nobody wrote to from here has no reply to them. */
export const listed = (rows: readonly ActivityRow[], m: Marks): ActivityRow[] => rows.filter((r) => r.what !== 'replied' || m.wrote[r.session?.id ?? '']?.reply !== undefined)
export const unread = (rows: readonly ActivityRow[], m: Marks): ReadonlySet<string> =>
  new Set(listed(rows, m).filter((r) => !m.read.includes(r.id) && (r.what !== 'asks' || r.stands === 'open')).map((r) => r.id))

const kindOf = (r: ActivityRow, m: Marks): NoticeKind | null => {
  if (r.what === 'asks') return r.stands === 'open' ? 'asks' : null
  if (r.what === 'done' || r.what === 'failed') return 'ends'
  return r.what === 'replied' && m.wrote[r.session?.id ?? '']?.reply === r.id ? 'replies' : null
}
const within = ({ from, to }: { from: number; to: number }, minute: number): boolean => (from < to ? minute >= from && minute < to : minute >= from || minute < to)

/** What to tell of now. `seeing` is what the screen shows; whatever is new is told of with this, whether or not it was chosen. */
export function judge(o: { rows: readonly ActivityRow[]; marks: Marks; choices: Choices; now: number; minute: number; seeing: string | null }): News & { marks: Marks } {
  const marks = readOf(o.marks, o.rows.filter((r) => subjectOf(r) === o.seeing).map((r) => r.id), o.rows)
  const up = o.rows.flatMap((row): Notice[] => {
    const kind = kindOf(row, marks)
    return kind && o.choices[kind] && !marks.read.includes(row.id) ? [{ subject: subjectOf(row), kind, row }] : []
  })
  const told = added(marks.told, o.rows.map((r) => r.id), o.rows)
  return {
    show: up.filter(({ row }) => !marks.told.includes(row.id) && o.now - Date.parse(row.at) < TELL_MS),
    stay: new Set(up.map((n) => n.subject)),
    quiet: o.choices.quiet !== null && within(o.choices.quiet, o.minute),
    marks: told === marks.told ? marks : { ...marks, told }
  }
}
