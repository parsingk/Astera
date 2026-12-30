// The Host's composition, read from its source as sessionEvents.wiring.test.ts reads it: without this wiring a Codex
// terminal's state is unknown everywhere, and no other test says so.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')

describe('the Host hears its Codex terminals', () => {
  it('before any session opens, with the questions their screens show, and tells its session rows', () => {
    const at = src.indexOf('const codexTurns = attachCodexTurns({ registry,')
    expect(at).toBeGreaterThan(src.indexOf('const blockedSessions = createBlockedSessions({'))
    expect(src.slice(at, at + 200)).toMatch(/blockOf: \(id\) => blockedSessions\.snapshot\(\)\.get\(id\)\?\.reason \?\? null/)
    const rows = src.indexOf('const hostSessions = registrySessions({')
    expect(rows).toBeGreaterThan(at)
    expect(src.slice(rows, rows + 400)).toMatch(/\n\s+codexTurns\n/)
  })
})
