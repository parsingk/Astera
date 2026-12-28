// What App draws first (agents screen design 4.4): the workbench, one line saying the startup search is still running, or
// the install screen. Pure and node-free, so the gate is tested without a DOM (App.tsx holds the reads that feed it).

/** What the gate knows so far.
 *  - `cliInstalled`: whether Claude Code and Codex are on the machine's PATH; null until the machine has answered.
 *  - `pickableNow`: whether a registration New Session can pick was there at once, before the startup search answered; null
 *    until the registrations were read.
 *  - `searchDone`, `pickableAfter`: whether the startup search (or [다시 찾기]) has answered, and whether an agent can be
 *    picked after it. `pickableAfter` says nothing before `searchDone`.
 *  - `paired`: whether a remote is paired with this app; null until its list was read. A person whose agents are all there
 *    has nothing to install here (remote verification design F5).
 *  - `toRemote`: [연결] was pressed on the install screen in this run of the app. Not kept: with nothing paired the next
 *    start asks again. */
export interface EntryFacts {
  cliInstalled: { claude: boolean; codex: boolean } | null
  pickableNow: boolean | null
  searchDone: boolean
  pickableAfter: boolean
  paired: boolean | null
  toRemote: boolean
}

export type Entry = 'workbench' | 'searching' | 'install'

export function entryOf(f: EntryFacts): Entry {
  // Claude or Codex present, or the machine not answered yet: the workbench at once, as it always was, so a person who
  // already uses either one waits for nothing and sees no change
  if (f.cliInstalled === null || f.cliInstalled.claude || f.cliInstalled.codex) return 'workbench'
  if (f.pickableNow === true || f.paired === true || f.toRemote) return 'workbench'
  // Until the search answers, neither screen: either one could be the wrong one once it has (it finds Antigravity, and
  // registers OpenCode when it finds it)
  if (!f.searchDone) return 'searching'
  if (f.pickableAfter) return 'workbench'
  return f.paired === null ? 'searching' : 'install'
}
