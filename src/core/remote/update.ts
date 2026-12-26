// Changing a Runtime to the version installed on it (remote update design §5.2, §5.3, §5.10): the words the Host, the
// command line and the app share about it.

/** The hello capability a Host that answers `runtime-update` offers: one from the Host package only. */
export const UPDATE_CAPABILITY = 'remote.update'

/** One thing at work that a change waits for, by the name the Runtime's own lists give it. */
export interface WorkingItem {
  kind: 'job' | 'session' | 'run'
  name: string
}

/** What ends with a change though nothing waits for it. */
export interface UpdateEnds {
  /** Sessions with no turn under way. A Job's own agents are the Job's and are not counted. */
  sessions: number
  /** Null: not told, to a read-only pairing. */
  terminals: number | null
  /** Jobs led by a coordinator, which is started again by hand after any restart of the Host. */
  coordinated: number
}

/** What is at work, by name up to a bound, and what would end. */
interface AtWork {
  working: WorkingItem[]
  counts: Record<WorkingItem['kind'], number>
  /** How many more are at work than `working` names. */
  more: number
  ends: UpdateEnds
}

/** What `runtime-update` answers. `installed` and `running` are versions. */
export interface UpdateAnswer extends AtWork {
  state: 'none' | 'waiting' | 'leaving'
  installed: string
  running: string
}

/** The overview's part on a Runtime with a newer version installed (§5.10). */
export interface RuntimeUpdate extends AtWork {
  installed: string
  running: string
  /** It was asked to change and waits for what is at work. */
  waiting: boolean
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const text = (v: unknown): v is string => typeof v === 'string' && v !== ''
const WORKING_KINDS: readonly string[] = ['job', 'session', 'run'] satisfies WorkingItem['kind'][]

/** What another computer's Astera said of its newer version, rebuilt from the fields this version knows; null when one it
 *  needs is missing or of another kind. A kind of work a later version adds is left out of the names. */
export function updateOf(v: unknown): RuntimeUpdate | null {
  const b = obj(v)
  const counts = obj(b?.counts)
  const ends = obj(b?.ends)
  if (!b || !counts || !ends || !text(b.installed) || !text(b.running) || typeof b.waiting !== 'boolean' || !count(b.more) || !Array.isArray(b.working)) return null
  if (!count(counts.job) || !count(counts.session) || !count(counts.run)) return null
  if (!count(ends.sessions) || !(ends.terminals === null || count(ends.terminals)) || !count(ends.coordinated)) return null
  const working: WorkingItem[] = []
  for (const w of b.working) {
    const one = obj(w)
    if (!one || typeof one.kind !== 'string' || typeof one.name !== 'string') return null
    if (WORKING_KINDS.includes(one.kind)) working.push({ kind: one.kind as WorkingItem['kind'], name: one.name })
  }
  return {
    installed: b.installed,
    running: b.running,
    waiting: b.waiting,
    working,
    counts: { job: counts.job, session: counts.session, run: counts.run },
    more: b.more,
    ends: { sessions: ends.sessions, terminals: ends.terminals, coordinated: ends.coordinated }
  }
}
