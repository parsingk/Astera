import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { adoptAgentTerminal, agentAttentionSteps, agentTerminalStateOf, createAgentTerminalStates } from './agentTerminals'
import { createAttentionState, type Attention } from '../core/sessions/attention'
import type { PtyLike } from '../core/sessions/pty'

const ID = 'agt_0123456789ab'
const pty = (): PtyLike => ({ pid: 1, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {}, pause: () => {}, resume: () => {} })

describe('agentTerminalStateOf: the Host push, narrowed (never trust the wire)', () => {
  it('reads a whole push, with its title when it has one', () => {
    expect(agentTerminalStateOf({ t: 'agent-terminal-state', id: ID, state: 'working', prompt: null, alive: true, notify: false })).toEqual({
      id: ID,
      state: 'working',
      prompt: null,
      alive: true,
      notify: false
    })
    expect(agentTerminalStateOf({ t: 'agent-terminal-state', id: ID, state: 'waiting', prompt: 'question', alive: true, notify: true, title: '빌드 고치기' })).toEqual({
      id: ID,
      state: 'waiting',
      prompt: 'question',
      alive: true,
      notify: true,
      title: '빌드 고치기'
    })
  })

  it('refuses anything else', () => {
    const good = { t: 'agent-terminal-state', id: ID, state: 'working', prompt: null, alive: true, notify: false }
    for (const bad of [
      null,
      { ...good, t: 'pty-opened' },
      { ...good, id: 'ses_1' },
      { ...good, id: 7 },
      { ...good, state: 'idle' },
      { ...good, prompt: 'auth' },
      { ...good, alive: 'yes' },
      { ...good, notify: 1 },
      { ...good, title: 5 }
    ])
      expect(agentTerminalStateOf(bad), JSON.stringify(bad)).toBeNull()
  })
})

describe('agentAttentionSteps: the attention verdict an agent terminal push makes', () => {
  const s = (state: 'working' | 'waiting' | 'unknown', notify = false, alive = true) => ({ state, notify, alive })
  it('working is working; a waiting the Host says to tell is a move into waiting, even from waiting', () => {
    expect(agentAttentionSteps('idle', s('working'))).toEqual(['working'])
    expect(agentAttentionSteps('working', s('working'))).toEqual([])
    expect(agentAttentionSteps('working', s('waiting', true))).toEqual(['waiting'])
    expect(agentAttentionSteps('idle', s('waiting', true))).toEqual(['waiting'])
    expect(agentAttentionSteps('waiting', s('waiting', true))).toEqual(['idle', 'waiting'])
  })
  it('a waiting the Host does not say to tell never becomes one, and one already told stays', () => {
    expect(agentAttentionSteps('idle', s('waiting'))).toEqual([])
    expect(agentAttentionSteps('working', s('waiting'))).toEqual(['idle'])
    expect(agentAttentionSteps('waiting', s('waiting'))).toEqual([])
  })
  it('unknown, and the end, are idle', () => {
    const all: Attention[] = ['idle', 'working', 'waiting']
    for (const cur of all) {
      expect(agentAttentionSteps(cur, s('unknown'))).toEqual(cur === 'idle' ? [] : ['idle'])
      expect(agentAttentionSteps(cur, s('unknown', false, false))).toEqual(cur === 'idle' ? [] : ['idle'])
    }
  })
})

describe('createAgentTerminalStates', () => {
  it('forwards each push to the renderer, keeps the live ones, and forgets an ended one', () => {
    const attention = createAttentionState()
    const sent: Array<[string, unknown]> = []
    const states = createAgentTerminalStates({ attention, send: (channel, payload) => sent.push([channel, payload]) })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'working', prompt: null, alive: true, notify: false, title: 'agy' })
    expect(sent).toEqual([['agentTerminal:state', { id: ID, state: 'working', prompt: null, alive: true, title: 'agy' }]])
    expect(states.stateOf(ID)).toEqual({ id: ID, state: 'working', prompt: null, alive: true, title: 'agy' })
    expect(attention.get(ID)).toBe('working')
    // Other messages and a push it cannot read change nothing
    states.pushed({ t: 'pty-exit', id: 'p1', exitCode: 0 })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'bogus' } as never)
    expect(sent).toHaveLength(1)
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'unknown', prompt: null, alive: false, notify: false })
    expect(sent[1]).toEqual(['agentTerminal:state', { id: ID, state: 'unknown', prompt: null, alive: false }])
    expect(states.stateOf(ID)).toBeNull()
    expect(attention.get(ID)).toBe('idle')
  })

  // Task 8's review, carried to Task 9: a push without a title (most of them) kept replacing the whole entry, so the title
  // an earlier push carried was gone from the state a window that mounts later reads (agentTerminal.list)
  it('keeps the title an earlier push carried when a later one carries none, and takes a new one', () => {
    const states = createAgentTerminalStates({ attention: createAttentionState(), send: () => {} })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'working', prompt: null, alive: true, notify: false, title: 'Fix the build' })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'waiting', prompt: 'permission', alive: true, notify: true })
    expect(states.stateOf(ID)).toEqual({ id: ID, state: 'waiting', prompt: 'permission', alive: true, title: 'Fix the build' })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'working', prompt: null, alive: true, notify: false, title: 'Fix the tests' })
    expect(states.stateOf(ID)?.title).toBe('Fix the tests')
    // Another session's title is its own
    states.pushed({ t: 'agent-terminal-state', id: 'agt_00000000000b', state: 'working', prompt: null, alive: true, notify: false })
    expect(states.stateOf('agt_00000000000b')).toEqual({ id: 'agt_00000000000b', state: 'working', prompt: null, alive: true })
  })
})

describe('adoptAgentTerminal: the reattach sweep’s agent adopter', () => {
  it('adopts through the terminal manager and announces it on agentTerminal:created; a refusal announces nothing', () => {
    const sent: Array<[string, unknown]> = []
    const asked: string[] = []
    const info = { id: ID, agentId: 'ext_1', cwd: 'D:/p', title: null }
    const terminals = { adoptAgent: (a: { id: string }) => (asked.push(a.id), a.id === ID ? info : null) }
    const d = { terminals, send: (channel: string, payload: unknown) => void sent.push([channel, payload]), log: () => {} }
    expect(adoptAgentTerminal({ id: ID, kind: 'agent', pty: pty(), restore: {} }, d)).toBe(true)
    expect(adoptAgentTerminal({ id: 'agt_ffffffffffff', kind: 'agent', pty: pty(), restore: {} }, d)).toBe(false)
    expect(asked).toEqual([ID, 'agt_ffffffffffff'])
    expect(sent).toEqual([['agentTerminal:created', info]])
  })

  it('a send that throws does not undo the adoption', () => {
    const logs: string[] = []
    const d = {
      terminals: { adoptAgent: () => ({ id: ID, agentId: 'ext_1', cwd: 'D:/p', title: null }) },
      send: () => {
        throw new Error('window gone')
      },
      log: (m: string) => void logs.push(m)
    }
    expect(adoptAgentTerminal({ id: ID, kind: 'agent', pty: pty(), restore: {} }, d)).toBe(true)
    expect(logs.join(' ')).toMatch(/agentTerminal:created/)
  })
})

// Final review, Important 1: a tab's close is refused FOLDER_UNKNOWN when the folder its calls go through is one main's
// check does not know (no project open, a session started from the CLI elsewhere). main allows the folder of an agent
// terminal session whose pty it holds, as it allows any session's: ipc.ts is not run by a test, so its text is pinned.
describe('main’s folder check allows the folders of the agent sessions it holds', () => {
  const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')
  it('takes them with the sessions’ own folders', () => {
    const check = ipc.slice(ipc.indexOf('const assertAllowedPath = async (p: string): Promise<string> => {'), ipc.indexOf("throw new Error(t(core.lang, 'files.error.pathNotAllowed'))"))
    expect(check).toContain('const roots = [...allSessions().map((s) => s.cwd), ...core.terminal.agentCwds()]')
  })
})
