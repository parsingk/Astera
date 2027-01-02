// The Host's composition, read from its source as sessionEvents.wiring.test.ts reads it: without this wiring a Codex
// terminal's state is unknown everywhere, and no other test says so.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { attachCodexTurns } from './codexTurns'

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
  it('and has its session events told of what they turn to', () => {
    const at = src.indexOf('sessionEvents = createHostSessionEvents({')
    expect(src.slice(at, src.indexOf('\n  })', at))).toContain('codex: codexTurns,')
  })
  it('names the session of a terminal, and hears no other pty', () => {
    let data: (id: string, d: string) => void = () => {}
    const turns = attachCodexTurns({
      registry: { onData: (cb) => ((data = cb), () => {}), onExit: () => () => {}, metaOf: (id) => (id === 'p1' ? { kind: 'session', id: 's1', restore: {} } : null) as never, openedAt: () => null },
      blockOf: () => null
    })
    const moves: unknown[] = []
    const off = turns.subscribe((id, m) => void moves.push([id, m]))
    const works = '\x1b]7501;state=working:app=codex\x1b\\'
    data('p1', works)
    data('p2', works)
    off()
    data('p1', works)
    expect(moves).toEqual([['s1', { to: 'works' }]])
  })
})
