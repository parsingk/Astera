// What App draws first (agents screen design 4.4): the workbench, the line that says the startup search is still running,
// or the install screen. The install screen covers the app only when Claude Code and Codex are both missing and New Session
// has no agent to pick, and a person never sees the install screen or the workbench drawn on an answer the search changes.
import { describe, it, expect } from 'vitest'
import { NONE_FOUND } from '../../../core/agents/detect'
import { entryOf, type EntryFacts } from './appEntry'
import { pickableAtOnce } from './sessionPick'

const NEITHER = { claude: false, codex: false }
const CLAUDE = { claude: true, codex: false }
const CODEX = { claude: false, codex: true }
const BOTH = { claude: true, codex: true }
const facts = (over: Partial<EntryFacts>): EntryFacts => ({ cliInstalled: NEITHER, pickableNow: null, searchDone: false, pickableAfter: false, paired: false, toRemote: false, ...over })

describe('entryOf', () => {
  it('Claude or Codex present: the workbench with no wait, whatever the agent reads have answered', () => {
    for (const cliInstalled of [CLAUDE, CODEX, BOTH]) {
      // Nothing about the agents is read yet, and the startup search is still running
      expect(entryOf(facts({ cliInstalled }))).toBe('workbench')
      expect(entryOf(facts({ cliInstalled, pickableNow: false, searchDone: true, pickableAfter: false }))).toBe('workbench')
    }
  })

  it('before the machine answered whether Claude or Codex is there: the workbench, as before', () => {
    expect(entryOf(facts({ cliInstalled: null }))).toBe('workbench')
    expect(entryOf(facts({ cliInstalled: null, pickableNow: false, searchDone: true }))).toBe('workbench')
  })

  it('neither present plus a pickable registration: the workbench with no wait for the search', () => {
    expect(entryOf(facts({ pickableNow: true, searchDone: false }))).toBe('workbench')
  })

  it('neither present and nothing pickable, the search not done: the searching line', () => {
    expect(entryOf(facts({ pickableNow: false, searchDone: false }))).toBe('searching')
    // The registrations not read yet either: still the line, never the install screen
    expect(entryOf(facts({ pickableNow: null, searchDone: false }))).toBe('searching')
  })

  it('neither present, the search done, nothing pickable: the install screen', () => {
    expect(entryOf(facts({ pickableNow: false, searchDone: true, pickableAfter: false }))).toBe('install')
  })

  it('neither present, the search done and an agent found by it (or by [다시 찾기]): the workbench', () => {
    expect(entryOf(facts({ pickableNow: false, searchDone: true, pickableAfter: true }))).toBe('workbench')
  })

  // Remote verification design F5: a person whose agents are all on a remote has nothing to install here
  it('a paired remote: the workbench, with no agent here and no wait for the search', () => {
    expect(entryOf(facts({ paired: true }))).toBe('workbench')
    expect(entryOf(facts({ paired: true, pickableNow: false, searchDone: true }))).toBe('workbench')
  })
  it('until the paired list was read, never the install screen', () => {
    expect(entryOf(facts({ paired: null, pickableNow: false, searchDone: true }))).toBe('searching')
    expect(entryOf(facts({ paired: null, pickableNow: false, searchDone: true, pickableAfter: true }))).toBe('workbench')
  })
  it('Connect pressed on the install screen: the workbench for this run, and the install screen again at the next start with nothing paired', () => {
    expect(entryOf(facts({ pickableNow: false, searchDone: true, toRemote: true }))).toBe('workbench')
    expect(entryOf(facts({ pickableNow: false, searchDone: true, paired: false }))).toBe('install')
  })

  it('every combination answers by the rules above', () => {
    let n = 0
    for (const cliInstalled of [null, NEITHER, CLAUDE, CODEX, BOTH])
      for (const pickableNow of [null, false, true])
        for (const searchDone of [false, true])
          for (const pickableAfter of [false, true])
            for (const paired of [null, false, true])
              for (const toRemote of [false, true]) {
                const f = { cliInstalled, pickableNow, searchDone, pickableAfter, paired, toRemote }
                const present = cliInstalled === null || cliInstalled.claude || cliInstalled.codex
                const want =
                  present || pickableNow === true || paired === true || toRemote ? 'workbench' : !searchDone ? 'searching' : pickableAfter ? 'workbench' : paired === null ? 'searching' : 'install'
                expect(entryOf(f), JSON.stringify(f)).toBe(want)
                n++
              }
    expect(n).toBe(360)
  })

  // Ruling R17: step 1 asks main at once whether the registration's command file is there (agentAccounts.peek, whose rule
  // agentDetect.test.ts pins). The startup search never answers here, so a step 1 that waited on it would not finish.
  it('step 1: an absolute command whose file is gone waits for the search; one whose file is there gets in at once', async () => {
    const reg = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe', args: ['acp'], preset: 'antigravity' }
    const api = (file: boolean): never =>
      ({
        settings: { getReviewerSettings: async () => ({ reviewers: [reg], reviewBy: null }) },
        agentAccounts: {
          peek: async () => ({ presets: NONE_FOUND, commandExists: { [reg.id]: file }, searchedAt: null }),
          state: () => new Promise(() => {})
        }
      }) as never
    expect(entryOf(facts({ pickableNow: await pickableAtOnce(api(false)) }))).toBe('searching')
    expect(entryOf(facts({ pickableNow: await pickableAtOnce(api(true)) }))).toBe('workbench')
  })

  // Plan review focus: a person with no Claude or Codex starts the app while the startup search runs. Neither the workbench
  // nor the install screen may flash, and a person with a pickable registration must get in at once.
  it('a start while the search runs: one answer once the machine has answered, never the other screen first', () => {
    const seen = (steps: Array<Partial<EntryFacts>>): string[] => {
      const out: string[] = []
      for (const s of steps) {
        const e = entryOf(facts(s))
        if (out[out.length - 1] !== e) out.push(e)
      }
      return out
    }
    // A registration already there: in at once, while the search still runs
    expect(seen([{ pickableNow: true }, { pickableNow: true, searchDone: true, pickableAfter: false }])).toEqual(['workbench'])
    // The search registers the program it found: the line, then the workbench, no install screen between
    expect(seen([{}, { pickableNow: false }, { pickableNow: false, searchDone: true, pickableAfter: true }])).toEqual(['searching', 'workbench'])
    // Nothing anywhere: the line, then the install screen, no workbench between
    expect(seen([{}, { pickableNow: false }, { pickableNow: false, searchDone: true, pickableAfter: false }])).toEqual(['searching', 'install'])
  })
})
