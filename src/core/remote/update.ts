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
  terminals: number
  /** Jobs led by a coordinator, which is started again by hand after any restart of the Host. */
  coordinated: number
}

/** What is at work, by name up to a bound, and what would end. */
interface AtWork {
  working: WorkingItem[]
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
