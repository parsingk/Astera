// Server runs (server runs design §5.2, §5.12): index.ts starts the whole Host and cannot run in a test, so its wiring is
// pinned by its text, as conversationHolder.wiring.test.ts does.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const index = readFileSync(path.join(here, '..', 'index.ts'), 'utf8')
const driving = readFileSync(path.join(here, '..', 'drivingWiring.ts'), 'utf8')

describe('the Host keeps one login shell PATH for its runs and checks', () => {
  it('asks the passwd entry for the login shell, warms the cache at start and hands it to the checks', () => {
    expect(index).toMatch(/const loginPath = createLoginPathCache\(\{[\s\S]*?os\.userInfo\(\)\.shell/)
    expect(index).toMatch(/void loginPath\.fresh\(\)/)
    expect(index).toMatch(/composeHostDriving\(\{[\s\S]*?loginPath,/)
    expect(driving).toMatch(/createHostChecks\(\{[\s\S]*?\.\.\.\(a\.loginPath \? \{ loginPath: a\.loginPath \} : \{\}\)/)
  })
})
