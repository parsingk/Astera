// The Host's own parts, read for what is at work (remote update design §5.2): whose turn is asked of whom.
import { describe, expect, it } from 'vitest'
import { workingReader } from './wiring'
import { emptyState } from '../../core/orchestration/state'
import type { HostSession } from '../../core/orchestration/command'

const row = (id: string, over: Partial<HostSession> = {}): HostSession => ({ id, kind: 'terminal', title: id, accountId: null, cwd: null, alive: true, state: 'unknown', ptyId: `pty_${id}`, ...over })

const read = (o: { sessions?: HostSession[]; conversations?: HostSession[]; hook?: Record<string, { state: 'working' | 'waiting' | 'unknown'; prompt: string | null }>; chat?: Record<string, { status: 'idle' | 'working' | 'waiting'; open?: boolean }>; output?: number | null; hookThrows?: boolean }) =>
  workingReader({
    state: () => emptyState(),
    sessions: async () => o.sessions ?? [],
    conversations: () => o.conversations ?? [],
    sessionTurn: async (id) => {
      if (o.hookThrows) throw new Error('EIO')
      const t = o.hook?.[id]
      return t ? { alive: true, ...t } : null
    },
    chatTurn: (id) => {
      const t = o.chat?.[id]
      return t ? { status: t.status, open: t.open ?? false } : null
    },
    heldTasks: () => new Set(),
    checking: () => false,
    lastOutputAt: () => (o.output === undefined ? null : o.output),
    runs: () => [],
    shells: () => [],
    now: () => 1_000_000
  })()

describe('what is at work, read from the registries', () => {
  it('a terminal session by its hook’s turn, at a permission prompt as in the middle of it', async () => {
    const at = async (hook: { state: 'working' | 'waiting' | 'unknown'; prompt: string | null }) => (await read({ sessions: [row('s1')], hook: { s1: hook } })).working.length
    expect(await at({ state: 'working', prompt: null })).toBe(1)
    expect(await at({ state: 'waiting', prompt: 'permission' })).toBe(1)
    expect(await at({ state: 'waiting', prompt: null })).toBe(0)
  })

  it('a chat and an agent conversation by the manager that runs them', async () => {
    const chat = row('c1', { kind: 'chat', ptyId: undefined, procId: 'p1' })
    const conversation = row('acp_1', { kind: 'chat', ptyId: undefined })
    const at = async (status: 'idle' | 'working' | 'waiting', open = false) =>
      (await read({ sessions: [chat], conversations: [conversation], chat: { c1: { status, open }, acp_1: { status, open } } })).working.length
    expect(await at('working')).toBe(2)
    expect(await at('waiting', true)).toBe(2)
    expect(await at('waiting')).toBe(0)
    expect(await at('idle')).toBe(0)
  })

  it('a session nobody can tell of goes by its screen, and one whose turn cannot be read is not idle', async () => {
    expect((await read({ sessions: [row('s1')], output: 1_000_000 - 59_000 })).working).toHaveLength(1)
    expect((await read({ sessions: [row('s1')], output: 1_000_000 - 60_000 })).working).toHaveLength(0)
    expect((await read({ sessions: [row('s1')], hookThrows: true })).working).toHaveLength(1)
  })

  it('an ended session is asked nothing', async () => {
    expect(await read({ sessions: [row('s1', { alive: false })], hookThrows: true })).toEqual({ working: [], ends: { sessions: 0, terminals: 0, coordinated: 0 } })
  })
})
