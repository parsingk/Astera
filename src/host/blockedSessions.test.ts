import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createBlockedSessions } from './blockedSessions'
import type { PtyMeta } from '../core/host/protocol'

const fixture = (name: string): string[] =>
  JSON.parse(readFileSync(new URL(`../core/orchestration/__fixtures__/blocked/${name}.json`, import.meta.url), 'utf8'))
const CONSENT = fixture('claude-consent')
const IDLE = fixture('claude-idle-prompt')

/** A pty registry with notes, live session ptys and screens the test sets, and the timer the module throttles on. */
const rig = (o: { provider?: (accountId: string) => 'claude' | 'codex' | null } = {}) => {
  const dataCbs: Array<(id: string, d: string) => void> = []
  const exitCbs: Array<(id: string, code: number) => void> = []
  const metas = new Map<string, PtyMeta>()
  const live = new Map<string, string>()
  const screens = new Map<string, string[]>()
  const timers: Array<() => void> = []
  let reads = 0
  let providerReads = 0
  let now = '2026-12-20T00:00:00.000Z'
  const blocked = createBlockedSessions({
    registry: {
      onData: (cb) => (dataCbs.push(cb), () => {}),
      onExit: (cb) => (exitCbs.push(cb), () => {}),
      metaOf: (id) => metas.get(id) ?? null,
      sessionPty: (sid) => live.get(sid) ?? null,
      readScreen: async (id) => {
        reads++
        const s = screens.get(id)
        return s ? { cols: 120, rows: 40, screen: s, scrollback: [] } : null
      }
    },
    providerOf: async (accountId) => {
      providerReads++
      return o.provider ? o.provider(accountId) : 'claude'
    },
    now: () => now,
    log: () => {},
    schedule: (f) => void timers.push(f)
  })
  return {
    blocked,
    open: (ptyId: string, sessionId: string, kind: PtyMeta['kind'] = 'session') => {
      metas.set(ptyId, { kind, id: sessionId, restore: { accountId: 'acc1' } })
      if (kind === 'session') live.set(sessionId, ptyId)
    },
    show: (ptyId: string, screen: string[]) => screens.set(ptyId, screen),
    data: (ptyId: string) => dataCbs.forEach((cb) => cb(ptyId, 'x')),
    exit: (ptyId: string) => {
      const sid = metas.get(ptyId)?.id
      if (sid !== undefined && live.get(sid) === ptyId) live.delete(sid)
      exitCbs.forEach((cb) => cb(ptyId, 0))
    },
    keepLive: (sessionId: string, ptyId: string) => live.set(sessionId, ptyId),
    /** Runs the timers due and lets their reads settle. */
    tick: async () => {
      for (const f of timers.splice(0)) f()
      await new Promise((r) => setImmediate(r))
    },
    at: (t: string) => { now = t },
    reads: () => reads,
    providerReads: () => providerReads
  }
}

describe('createBlockedSessions (headless runtime design §4)', () => {
  it('marks a session whose screen shows a waiting screen, with when it began', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    await h.tick()
    expect([...h.blocked.snapshot()]).toEqual([['s1', { reason: 'consent', since: '2026-12-20T00:00:00.000Z' }]])
  })

  // Review Focus 2: a dialog that repaints is one mark, never cleared and set again.
  it('a repaint keeps the first since', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    await h.tick()
    h.at('2026-12-20T00:05:00.000Z')
    h.data('p1')
    await h.tick()
    expect(h.blocked.snapshot().get('s1')).toEqual({ reason: 'consent', since: '2026-12-20T00:00:00.000Z' })
  })

  it('clears the mark once the screen no longer shows it', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    await h.tick()
    h.show('p1', IDLE)
    h.data('p1')
    await h.tick()
    expect(h.blocked.snapshot().size).toBe(0)
  })

  // IDE-04: the app hears of a mark as it is set and as it goes (sessionAttentionPush.ts).
  it('tells its subscribers a mark set and a mark cleared, once each', async () => {
    const h = rig()
    const told: Array<[string, string | null]> = []
    const off = h.blocked.subscribe((id, b) => told.push([id, b?.reason ?? null]))
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    for (let i = 0; i < 2; i++) {
      h.data('p1')
      await h.tick()
    }
    h.show('p1', IDLE)
    for (let i = 0; i < 2; i++) {
      h.data('p1')
      await h.tick()
    }
    expect(told).toEqual([['s1', 'consent'], ['s1', null]])
    off()
    h.show('p1', CONSENT)
    h.data('p1')
    await h.tick()
    expect(told).toHaveLength(2)
  })

  it('reads the screen once per throttle window, however many chunks came', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    for (let i = 0; i < 20; i++) h.data('p1')
    await h.tick()
    expect(h.reads()).toBe(1)
  })

  // The accounts file is read once per account, not on every judgment: an account's provider never changes.
  it('asks an account’s provider once', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    for (let i = 0; i < 3; i++) {
      h.data('p1')
      await h.tick()
    }
    expect(h.reads()).toBe(3)
    expect(h.providerReads()).toBe(1)
  })

  // Final review: accounts.json holds only claude and codex accounts, so a session of any other agent asked for its
  // account's provider, and re-read the file, on every window of output. A miss is kept for a minute.
  it('asks again for an account it did not find only after a minute', async () => {
    const h = rig({ provider: () => null })
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    for (let i = 0; i < 3; i++) {
      h.data('p1')
      await h.tick()
    }
    expect(h.providerReads()).toBe(1)
    h.at('2026-12-20T00:01:01.000Z')
    h.data('p1')
    await h.tick()
    expect(h.providerReads()).toBe(2)
    expect(h.blocked.snapshot().size).toBe(0)
  })

  it('drops the mark when the session ends, and keeps it while another pty still holds the session', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    await h.tick()
    h.keepLive('s1', 'p2')
    h.exit('p1')
    expect(h.blocked.snapshot().has('s1')).toBe(true)
    h.open('p3', 's2')
    h.show('p3', CONSENT)
    h.data('p3')
    await h.tick()
    h.exit('p3')
    expect(h.blocked.snapshot().has('s2')).toBe(false)
  })

  it('does not judge a pty that is no longer its session’s live one', async () => {
    const h = rig()
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    h.exit('p1')
    await h.tick()
    expect(h.blocked.snapshot().size).toBe(0)
  })

  it('ignores a pty that is not an agent session, and a session of a provider it cannot read', async () => {
    const h = rig({ provider: () => null })
    h.open('p1', 's1')
    h.show('p1', CONSENT)
    h.data('p1')
    const t = rig()
    t.open('p2', 'term1', 'terminal')
    t.show('p2', CONSENT)
    t.data('p2')
    await h.tick()
    await t.tick()
    expect(h.blocked.snapshot().size).toBe(0)
    expect(t.blocked.snapshot().size).toBe(0)
    expect(t.reads()).toBe(0)
  })
})
