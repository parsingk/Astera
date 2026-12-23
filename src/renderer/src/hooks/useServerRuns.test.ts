// How useServerRuns words a refused ▶ (server runs final review, Minor 3). The hook needs React's runtime to run, so its
// wiring is pinned by its text; serverRefusal itself is tested in lib/serverRuns.test.ts.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const hook = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useServerRuns.ts'), 'utf8')

describe('useServerRuns: a refused ▶', () => {
  it("says the refusal in this app's words, and the Host's detail only for one it cannot name", () => {
    const start = hook.slice(hook.indexOf('const start = useCallback('), hook.indexOf('const stop = useCallback('))
    expect(start).toMatch(/serverRefusal\(r === null \? 'OFFLINE' : codeOf\(r\.body\), t\) \?\?\s*t\('serverRun\.launchFailed', \{ name, reason: errorOf\(r\?\.body\) \|\| String\(r\?\.status\) \}\)/)
    expect(start).not.toMatch(/max: 16/)
  })
})
