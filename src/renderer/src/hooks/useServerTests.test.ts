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
    expect(hook).toMatch(/\}, \[runtimeId, projectId, o\.seq, ask\]\)/)
    expect(hook).toMatch(/refresh: useCallback\(\(\) => setAsk\(\(n\) => n \+ 1\), \[\]\)/)
  })
  it('shows nothing for a new project until it answers, and only the latest answer', () => {
    expect(hook).toMatch(/useEffect\(\(\) => \{\s*setResults\(undefined\)\s*\}, \[runtimeId, projectId\]\)/)
    expect(hook).toMatch(/const n = \+\+asked\.current/)
    expect(hook).toMatch(/if \(asked\.current !== n\) return/)
  })
  it('keeps what it showed when a read fails, else shows none', () => {
    expect(hook).toMatch(/if \(r\?\.status === 200\) setResults\(\(r\.body as \{ results: TestRunResult\[\] \}\)\.results\)\s*else setResults\(\(prev\) => prev \?\? \[\]\)/)
  })
  it('asks nothing while off', () => {
    expect(hook).toMatch(/const runtimeId = o\.enabled \? \(root\?\.runtimeId \?\? null\) : null/)
  })
})
