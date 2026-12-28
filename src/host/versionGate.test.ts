// Where the Host asks which version wrote the profile (remote update design §5.6): before it opens any store. main() is
// no function a test can call, so its order is read from the source, as the other wiring pins read theirs.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HOST_EXIT } from './exitCodes'

const src = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8')
const main = src.slice(src.indexOf('async function main()'))
const at = (text: string): number => {
  const i = main.indexOf(text)
  expect(i, text).toBeGreaterThan(0)
  return i
}

describe('the Host asks which version wrote the profile', () => {
  it('after its log is open and before the journal, the events, the worktrees and the sessions', () => {
    const asked = at('await openProfileVersion({')
    expect(asked).toBeGreaterThan(at('openHostLog({'))
    for (const store of ['hostJournal.start()', 'eventLog.load()', 'loadWorktreesIfSpawning({', 'acp.start()', 'agentTerminals.boot()', 'startHostServer({', 'new PtyRegistry({'])
      expect(asked, store).toBeLessThan(at(store))
  })

  it('leaves with a code of its own when a newer version wrote it', () => {
    expect(HOST_EXIT.newerRecords).toBe(5)
    expect(new Set(Object.values(HOST_EXIT)).size).toBe(Object.values(HOST_EXIT).length)
    expect(main).toMatch(/process\.exit\(HOST_EXIT\.newerRecords\)/)
  })

  it('is no longer marked as opening the profile once it listens', () => {
    expect(at('await doneOpening(profileDir)')).toBeGreaterThan(at('server = await startHostServer({'))
  })

  // Final review I1: it ended with 0 and no reason, which `serve` reads as another Host at the address
  it('a start that fails says why and does not end with 0', () => {
    expect(src).toMatch(/void main\(\)\.catch\(/)
    expect(src.slice(src.indexOf('void main().catch('))).toMatch(/if \(serving\) return[\s\S]*process\.exit\(HOST_EXIT\.uncaught\)/)
  })

  it('runs under the version of its own package, not of whoever started it', () => {
    expect(at('installedAt({ launchedAs: null')).toBeLessThan(at('const hostVersion = '))
    expect(main).toMatch(/const hostVersion = runningVersion/)
  })
})

describe('leaving for a new version', () => {
  it('ends the process with the code it was given, 0 unless told otherwise', () => {
    expect(main).toMatch(/const leave = \(why\?: string, code: number = 0\): void =>/)
    expect(main).toMatch(/setTimeout\(\(\) => process\.exit\(code\), EXIT_SETTLE_MS\)/)
    expect(HOST_EXIT.updated).toBe(75)
  })
})
