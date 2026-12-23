// A server project's test results for the Tests tab and the Problems list (server runs design §5.10, §5.11). The hook
// needs React's runtime to run, so its wiring is pinned by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const hook = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useServerTests.ts'), 'utf8')

describe('useServerTests', () => {
  it('asks tests-list of the project when the project, the count the watch names or a refresh moves', () => {
    expect(hook).toMatch(/remoteCall\(runtimeId, 'tests-list', \{ root: projectId \}\)/)
    expect(hook).toMatch(/\}, \[runtimeId, projectId, o\.seq, o\.revision, ask\]\)/)
    expect(hook).toMatch(/refresh: useCallback\(\(\) => setAsk\(\(n\) => n \+ 1\), \[\]\)/)
  })
  it('shows nothing for a new project until it answers, and only the latest answer', () => {
    expect(hook).toMatch(/useEffect\(\(\) => \{\s*setResults\(undefined\)\s*\}, \[runtimeId, projectId\]\)/)
    expect(hook).toMatch(/let over = false/)
    expect(hook).toMatch(/\.then\(\(r\) => \{\s*if \(over\) return/)
    expect(hook).toMatch(/return \(\) => \{\s*over = true\s*if \(again !== undefined\) clearTimeout\(again\)\s*\}/)
  })
  it('keeps what it showed when a read fails, else shows none', () => {
    expect(hook).toMatch(/if \(r\?\.status === 200\) setResults\(\(r\.body as \{ results: TestRunResult\[\] \}\)\.results\)\s*else \{\s*setResults\(\(prev\) => prev \?\? \[\]\)/)
  })
  // Final review (server tests), Minor 6: a read that got nothing (the link dropped between a new count and its read) was
  // never asked again, and the Tests tab has no refresh button
  it('asks again a while after a read that got nothing', () => {
    expect(hook).toMatch(/again = setTimeout\(\(\) => setAsk\(\(n\) => n \+ 1\), SERVER_TESTS_RETRY_MS\)/)
    expect(hook).toMatch(/const SERVER_TESTS_RETRY_MS = 10_000/)
  })
  // Final review (server tests), Minor 3: a configuration renamed or deleted by the server's own app, a hand edit or a
  // save that moved no result left the Tests tab on the old names
  it('asks again when the stored list the watch names moves', () => {
    expect(hook).toMatch(/useServerTests\(root: RemoteRoot \| null, o: \{ enabled: boolean; seq: number \| undefined; revision: string \| null \| undefined \}\)/)
  })
  // Final review (server tests), Minor 4: the Problems list's server project apart from the Run tab's had no watch, so a
  // run's end changed its rows only on a click
  it('watches a project no Run tab watches for its count and stored list', () => {
    expect(hook).toMatch(/export function useServerTestsWake\(root: RemoteRoot \| null, enabled: boolean\): ServerTestsWake/)
    expect(hook).toMatch(/remoteCall\(runtimeId, 'consoles-watch', \{ root: projectId, wait: 25_000, \.\.\.\(cursor !== undefined \? \{ cursor \} : \{\}\) \}\)/)
    expect(hook).toMatch(/onAnswer: \(a\) => setWake\(\(w\) => \(w\.seq === a\.testsSeq && w\.revision === a\.configs\?\.revision \? w : \{ seq: a\.testsSeq, revision: a\.configs\?\.revision \}\)\)/)
    expect(hook).toMatch(/return \(\) => l\.stop\(\)\s*\}, \[runtimeId, projectId\]\)/)
  })
  it('asks nothing while off', () => {
    expect(hook).toMatch(/const runtimeId = o\.enabled \? \(root\?\.runtimeId \?\? null\) : null/)
  })
})
