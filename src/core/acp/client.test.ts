import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeProcFactory } from '../sessions/nodeProcFactory'
import type { ProcLike } from '../sessions/proc'
import { openAcpSession, AcpFailure, CANCEL_WAIT_MS, DECLINED_TURNS_MAX, SET_MODE_TIMEOUT_MS, TURN_TEXT_MAX, watchExit, type AcpSession } from './client'
import { JSONRPC_LINE_MAX_CHARS } from './jsonRpc'
import { dialectOf, type AcpDialect } from './dialect'
import { fakeAgent, recorded, type FakeStep } from './__fixtures__/fakeAcpV1.js'

const FAKE = fileURLToPath(new URL('./__fixtures__/fakeAgent.mjs', import.meta.url))

// 20 s: a real child process on a loaded machine.
const until = <T>(check: () => T | undefined, ms = 20_000): Promise<T> =>
  new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = (): void => {
      const v = check()
      if (v !== undefined) return resolve(v)
      if (Date.now() - t0 > ms) return reject(new Error('timed out'))
      setTimeout(tick, 20)
    }
    tick()
  })
const bounded = <T>(p: Promise<T>, ms = 20_000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))])
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const failureOf = async (p: Promise<unknown>): Promise<AcpFailure> => {
  const e = await bounded(p.then(() => null, (x: unknown) => x))
  expect(e).toBeInstanceOf(AcpFailure)
  return e as AcpFailure
}

const spawned: ProcLike[] = []
const sessions: AcpSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.close()
  for (const p of spawned.splice(0)) p.kill()
})

function launch(mode: string, extra: string[] = []): ProcLike {
  const proc = nodeProcFactory(process.execPath, [FAKE, mode, ...extra], { cwd: process.cwd(), env: process.env })
  spawned.push(proc)
  return proc
}

async function open(mode: string, extra: string[] = [], timeouts?: { initializeMs?: number; newSessionMs?: number; cancelMs?: number }): Promise<{ s: AcpSession; logs: string[]; proc: ProcLike }> {
  const proc = launch(mode, extra)
  const logs: string[] = []
  const s = await bounded(openAcpSession({ proc, cwd: process.cwd(), clientVersion: '9.9.9', log: (l) => logs.push(l), timeouts }))
  sessions.push(s)
  return { s, logs, proc }
}

/** A process the test scripts by hand: `answer` gets each request the client writes. */
function scripted(answer: (msg: { id: number; method: string; params: Record<string, unknown> }) => unknown): { proc: ProcLike; written: Array<Record<string, unknown>>; killed: () => number } {
  let cb: (line: string) => void = () => {}
  const written: Array<Record<string, unknown>> = []
  let kills = 0
  const proc: ProcLike = {
    pid: 1,
    onLine: (c) => {
      cb = c
    },
    onExit: () => {},
    write: (line) => {
      const msg = JSON.parse(line) as { id?: number; method: string; params: Record<string, unknown> }
      written.push(msg)
      if (msg.id === undefined) return
      let out: Record<string, unknown>
      try {
        out = { jsonrpc: '2.0', id: msg.id, result: answer(msg as { id: number; method: string; params: Record<string, unknown> }) }
      } catch (e) {
        out = { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: (e as Error).message } }
      }
      setImmediate(() => cb(JSON.stringify(out)))
    },
    kill: () => {
      kills++
    }
  }
  return { proc, written, killed: () => kills }
}
const INIT = { protocolVersion: 1, agentInfo: { name: 'n' } }

describe('openAcpSession over a scripted process', () => {
  it('sends the exact initialize and session/new params, ids from 1, and reports the agent', async () => {
    const { proc, written } = scripted((m) => (m.method === 'initialize' ? { ...INIT, agentInfo: { name: 'a', title: 'A', version: '1' } } : { sessionId: 's9' }))
    const s = await openAcpSession({ proc, cwd: 'C:/work', clientVersion: '1.2.3', log: () => {} })
    expect(written[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'Astera', version: '1.2.3' }
      }
    })
    expect(written[1]).toEqual({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: 'C:/work', mcpServers: [] } })
    expect(s.agent).toEqual({ name: 'a', title: 'A', version: '1' })
    s.close()
  })

  it('sends session/set_mode default when the agent starts in another mode that offers it', async () => {
    const { proc, written } = scripted((m) => {
      if (m.method === 'initialize') return INIT
      if (m.method === 'session/new') return { sessionId: 's9', modes: { currentModeId: 'auto', availableModes: [{ id: 'auto' }, { id: 'default' }] } }
      return {}
    })
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    expect(written[2]).toMatchObject({ method: 'session/set_mode', params: { sessionId: 's9', modeId: 'default' } })
    s.close()
  })

  // As a chat does (connection.ts): an agent that approves by itself and cannot be set to ask works on nothing
  it('refuses an agent that stays in the mode that approves by itself, and hands its questions on in words', async () => {
    const options = (v: string): unknown => ({ configOptions: [{ id: 'mode', name: 'Mode', type: 'select', currentValue: v, options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] }] })
    const kimi = (after: string): ReturnType<typeof scripted> => scripted((m) => (m.method === 'initialize' ? INIT : m.method === 'session/new' ? { sessionId: 's9', ...(options('auto') as object) } : options(after)))
    const open = (proc: ProcLike): Promise<AcpSession> => openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, worker: { decide: async () => null }, dialect: dialectOf('kimi') })
    await expect(open(kimi('auto').proc)).rejects.toMatchObject({ kind: 'unsupported-capability' })
    const asks = kimi('default')
    const s = await open(asks.proc)
    expect(asks.written[2]).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'default' } })
    s.close()
  })

  it('does not send set_mode when the agent is already in default or has no default mode', async () => {
    for (const modes of [{ currentModeId: 'default', availableModes: [{ id: 'default' }] }, { currentModeId: 'auto', availableModes: [{ id: 'auto' }] }, undefined]) {
      const { proc, written } = scripted((m) => (m.method === 'initialize' ? INIT : { sessionId: 's9', ...(modes ? { modes } : {}) }))
      const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
      expect(written.map((w) => w.method)).toEqual(['initialize', 'session/new'])
      s.close()
    }
  })

  it('logs a failed set_mode and goes on', async () => {
    const logs: string[] = []
    const { proc } = scripted((m) => {
      if (m.method === 'initialize') return INIT
      if (m.method === 'session/new') return { sessionId: 's9', modes: { currentModeId: 'auto', availableModes: [{ id: 'default' }] } }
      throw new Error('cannot switch')
    })
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: (l) => logs.push(l) })
    expect(logs.some((l) => l.includes('set_mode') && l.includes('cannot switch'))).toBe(true)
    s.close()
  })

  // Final fix wave D2: a set_mode that never answers must not hold the review until its whole budget is spent
  it('gives session/set_mode 30 s, then logs the timeout and goes on to the prompt', async () => {
    expect(SET_MODE_TIMEOUT_MS).toBe(30_000)
    const logs: string[] = []
    const { proc, written, killed } = scripted((m) => {
      if (m.method === 'initialize') return INIT
      if (m.method === 'session/new') return { sessionId: 's9', modes: { currentModeId: 'auto', availableModes: [{ id: 'default' }] } }
      return { stopReason: 'end_turn' }
    })
    const write = proc.write
    proc.write = (line) => {
      // never answer set_mode
      if (JSON.parse(line).method !== 'session/set_mode') write(line)
    }
    const s = await bounded(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: (l) => logs.push(l), timeouts: { setModeMs: 100 } }))
    expect(logs.some((l) => l.includes('session/set_mode') && l.includes('did not answer'))).toBe(true)
    expect(killed()).toBe(0)
    await expect(s.prompt('go')).resolves.toEqual({ stopReason: 'end_turn', text: '', finalText: '' })
    expect(written.at(-1)).toMatchObject({ method: 'session/prompt' })
    s.close()
  })

  it('keeps at most 2,000,000 characters of a turn, its tail', async () => {
    expect(TURN_TEXT_MAX).toBe(2_000_000)
    let cb: (line: string) => void = () => {}
    const say = (msg: Record<string, unknown>): void => cb(JSON.stringify({ jsonrpc: '2.0', ...msg }))
    const chunk = (text: string): void => say({ method: 'session/update', params: { sessionId: 's9', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
    const proc: ProcLike = {
      pid: 1,
      onLine: (c) => {
        cb = c
      },
      onExit: () => {},
      write: (line) => {
        const m = JSON.parse(line) as { id?: number; method: string }
        if (m.id === undefined) return
        setImmediate(() => {
          if (m.method === 'initialize') return say({ id: m.id, result: INIT })
          if (m.method === 'session/new') return say({ id: m.id, result: { sessionId: 's9' } })
          for (let i = 0; i < 5; i++) chunk('A'.repeat(500_000))
          chunk('B'.repeat(10))
          chunk('the verdict')
          say({ id: m.id, result: { stopReason: 'end_turn' } })
        })
      },
      kill: () => {}
    }
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    const turn = await bounded(s.prompt('x'))
    expect(turn.text.length).toBe(2_000_000)
    expect(turn.text.endsWith(`${'B'.repeat(10)}the verdict`)).toBe(true)
    expect(turn.text.startsWith('A')).toBe(true)
    s.close()
  })

  // Universal agents Task 21c: what an external agent reports about its own usage, as it reports it
  describe('usage', () => {
    const turnWith = async (updates: Array<Record<string, unknown>>, result: Record<string, unknown> = { stopReason: 'end_turn' }, dialect?: AcpDialect) => {
      let cb: (line: string) => void = () => {}
      const say = (msg: Record<string, unknown>): void => cb(JSON.stringify({ jsonrpc: '2.0', ...msg }))
      const proc: ProcLike = {
        pid: 1,
        onLine: (c) => {
          cb = c
        },
        onExit: () => {},
        write: (line) => {
          const m = JSON.parse(line) as { id?: number; method: string }
          if (m.id === undefined) return
          setImmediate(() => {
            if (m.method === 'initialize') return say({ id: m.id, result: INIT })
            if (m.method === 'session/new') return say({ id: m.id, result: { sessionId: 's9' } })
            for (const update of updates) say({ method: 'session/update', params: { sessionId: 's9', update } })
            say({ id: m.id, result: result })
          })
        },
        kill: () => {}
      }
      const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, ...(dialect ? { dialect } : {}) })
      const turn = await bounded(s.prompt('x'))
      s.close()
      return turn
    }

    it('keeps the last usage_update of the turn: context used and size, and the cost with its currency', async () => {
      const turn = await turnWith([
        { sessionUpdate: 'usage_update', used: 100, size: 1000 },
        { sessionUpdate: 'usage_update', used: 250, size: 1000, cost: { amount: 0.0123, currency: 'USD' } }
      ])
      expect(turn.usage).toEqual({ context: { used: 250, size: 1000 }, cost: { amount: 0.0123, currency: 'USD' } })
    })

    it('reads the token counts a prompt response carries', async () => {
      const turn = await turnWith([], { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, thoughtTokens: 2, cachedReadTokens: 6 } })
      expect(turn.usage).toEqual({ tokens: { input: 10, output: 4, total: 14, thought: 2, cachedRead: 6 } })
    })

    it('lastTurnUsage keeps what a turn reported when it never answered (the process exits mid-turn)', async () => {
      const { s } = await open('exit-mid-turn', ['--usage-update'])
      expect(s.lastTurnUsage()).toBeUndefined()
      await failureOf(s.prompt('x'))
      expect(s.lastTurnUsage()).toEqual({ context: { used: 500, size: 1000 }, cost: { amount: 0.42, currency: 'USD' } })
    })

    // What Grok Build 2.0.21 answered on 2026-12-18
    it('reads the token counts Grok Build gives in a place and with names of its own', async () => {
      const usage = { inputTokens: 2400, outputTokens: 24, totalTokens: 2424, cachedReadTokens: 7, cacheCreationTokens: 5, reasoningTokens: 3, modelCalls: 2 }
      const answer = { stopReason: 'end_turn', _meta: { sessionId: 's9', totalTokens: 1212, usage } }
      expect((await turnWith([], answer, dialectOf('grok'))).usage).toEqual({ tokens: { input: 2400, output: 24, total: 2424, thought: 3, cachedRead: 7, cachedWrite: 5 } })
      expect(await turnWith([], answer)).not.toHaveProperty('usage')
      expect(await turnWith([], { stopReason: 'end_turn', _meta: {} }, dialectOf('grok'))).not.toHaveProperty('usage')
    })
    it('records nothing, not zeros, when the agent reported no usage or a malformed one', async () => {
      expect(await turnWith([])).not.toHaveProperty('usage')
      const bad = await turnWith([{ sessionUpdate: 'usage_update', used: 'many', size: -1, cost: { amount: 'x' } }], { stopReason: 'end_turn', usage: { inputTokens: -3 } })
      expect(bad).not.toHaveProperty('usage')
    })
  })

  it('cancel with no turn in flight sends nothing and resolves at once', async () => {
    const { proc, written } = scripted((m) => (m.method === 'initialize' ? INIT : { sessionId: 's9' }))
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    await bounded(s.cancel(), 1000)
    expect(written.some((m) => m.method === 'session/cancel')).toBe(false)
    s.close()
    await bounded(s.cancel(), 1000)
  })

  it('close kills the process tree once and is idempotent', async () => {
    const { proc, killed } = scripted((m) => (m.method === 'initialize' ? INIT : { sessionId: 's9' }))
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    s.close()
    s.close()
    expect(killed()).toBe(1)
  })

  it('sends the prompt as a text block', async () => {
    const { proc, written } = scripted((m) => (m.method === 'initialize' ? INIT : m.method === 'session/new' ? { sessionId: 's9' } : { stopReason: 'end_turn' }))
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    await expect(s.prompt('hello')).resolves.toEqual({ stopReason: 'end_turn', text: '', finalText: '' })
    expect(written[2]).toMatchObject({ method: 'session/prompt', params: { sessionId: 's9', prompt: [{ type: 'text', text: 'hello' }] } })
    s.close()
  })
})

describe('openAcpSession over the fake agent', () => {
  it('runs a turn: agent info from initialize, the chunks joined, the stop reason', async () => {
    const { s } = await open('approve')
    expect(s.agent).toEqual({ name: 'fake-agent', title: 'Fake Agent', version: '0.0.1' })
    await expect(bounded(s.prompt('review this'))).resolves.toEqual({ stopReason: 'end_turn', text: 'APPROVE', finalText: 'APPROVE', usage: { tokens: { input: 1, output: 1 } } })
  })

  it('prints the --message text as the final message', async () => {
    const { s } = await open('reject', ['--message', 'hello there'])
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ text: 'hello there' })
  })

  it('a second prompt on the same session starts a fresh message', async () => {
    const { s } = await open('no-verdict-then-verdict')
    expect((await bounded(s.prompt('1'))).text).toBe('no verdict yet')
    expect((await bounded(s.prompt('2'))).text).toBe('verdict given')
  })

  it('an agent that never gives a verdict answers the same twice', async () => {
    const { s } = await open('no-verdict-twice')
    expect((await bounded(s.prompt('1'))).text).toBe('no verdict yet')
    expect((await bounded(s.prompt('2'))).text).toBe('no verdict yet')
  })

  it('rejects unsupported-version when the agent speaks another protocol version', async () => {
    const proc = launch('bad-version')
    const f = await failureOf(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} }))
    expect(f.kind).toBe('unsupported-version')
    expect(f.message).toContain('unsupported ACP protocol version 2')
    await until(() => (alive(proc.pid) ? undefined : true))
  })

  it('maps -32000 from session/new to sign-in with the agent message, and kills the agent', async () => {
    const proc = launch('auth-required')
    const f = await failureOf(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} }))
    expect(f.kind).toBe('sign-in')
    expect(f.message).toBe('Gemini API key is missing or not configured.')
    await until(() => (alive(proc.pid) ? undefined : true))
  })

  it('switches an auto-mode agent to default before the prompt (the agent exits 2 otherwise)', async () => {
    const { s } = await open('auto-mode')
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ text: 'mode set' })
  })

  it('skips non-JSON lines, accepts string ids, refuses fs/* with -32601 and never logs a notification payload', async () => {
    const { s, logs } = await open('noisy')
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ text: 'noisy ok fs:-32601' })
    expect(logs).toContain('ignored a line that is not JSON')
    expect(logs.join('\n')).not.toContain('someone@example.com')
    expect(logs.join('\n')).not.toContain('auth/status_update')
  })

  it('refuses an edit the agent asks about, logs it, and the turn goes on to its end', async () => {
    const { s, logs } = await open('asks-edit')
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ stopReason: 'end_turn', text: 'outcome:reject' })
    expect(logs).toContain('permission edit Edit a.txt: refused')
    expect(logs).toContain('edit pending Edit a.txt')
    expect(logs.some((l) => l.startsWith('edit failed'))).toBe(true)
  })

  it('allows a read the agent asks about with allow_once (the agent exits 4 otherwise)', async () => {
    const { s, logs } = await open('asks-read')
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ text: 'read allowed' })
    expect(logs).toContain('permission read Read a.txt: allowed')
    expect(logs).toContain('read completed Read a.txt')
  })

  it('a write that runs without asking rejects the in-flight prompt with violation and closes the session', async () => {
    const { s, proc } = await open('edits-without-asking')
    const f = await failureOf(s.prompt('x'))
    expect(f.kind).toBe('violation')
    expect(f.message).toBe('Edit b.txt')
    await until(() => (alive(proc.pid) ? undefined : true))
    expect((await failureOf(s.prompt('again'))).kind).toBe('violation')
  })

  it('a process that exits mid-turn rejects the prompt with exited and the stderr tail', async () => {
    const { s } = await open('exit-mid-turn')
    const f = await failureOf(s.prompt('x'))
    expect(f.kind).toBe('exited')
    expect(f.stderrTail).toContain('out of memory')
    expect(f.message).toContain('3')
  })

  it('cancel sends session/cancel for the session and resolves when the agent ends the turn cancelled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-acp-cancel-'))
    try {
      const record = path.join(dir, 'record.jsonl')
      const { s } = await open('cancellable', ['--record', record])
      const turn = s.prompt('x')
      await until(() => (fs.existsSync(record) ? true : undefined))
      const t0 = Date.now()
      await bounded(s.cancel())
      expect(Date.now() - t0).toBeLessThan(CANCEL_WAIT_MS)
      expect(await bounded(turn)).toMatchObject({ stopReason: 'cancelled' })
      expect(fs.readFileSync(record, 'utf8')).toContain(JSON.stringify('cancel s1'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('cancel gives an agent that ignores it the wait, then resolves with the turn still open', async () => {
    const { s, proc } = await open('hang-prompt', [], { cancelMs: 300 })
    const turn = s.prompt('x')
    let settled = false
    turn.then(() => (settled = true), () => (settled = true))
    await new Promise((r) => setTimeout(r, 100))
    const t0 = Date.now()
    await bounded(s.cancel())
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250)
    expect(settled).toBe(false)
    expect(alive(proc.pid)).toBe(true)
  })

  it('waits 5 seconds for a cancelled turn by default', () => {
    expect(CANCEL_WAIT_MS).toBe(5_000)
  })

  it('close during a pending prompt rejects quietly with protocol/closed, never exited', async () => {
    const { s, proc } = await open('hang-prompt')
    const turn = s.prompt('x')
    const settled = failureOf(turn)
    await new Promise((r) => setTimeout(r, 100))
    s.close()
    const f = await settled
    expect(f.kind).not.toBe('exited')
    expect(f).toMatchObject({ kind: 'protocol', message: 'closed' })
    await until(() => (alive(proc.pid) ? undefined : true))
    // The exit that close() caused arrives after; it must not turn a later call into 'exited' either.
    await new Promise((r) => setTimeout(r, 300))
    const later = await failureOf(s.prompt('y'))
    expect(later.kind).not.toBe('exited')
  })

  it('initialize that never answers rejects with timeout and kills the agent', async () => {
    const proc = launch('hang-initialize')
    const f = await failureOf(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, timeouts: { initializeMs: 200 } }))
    expect(f.kind).toBe('timeout')
    await until(() => (alive(proc.pid) ? undefined : true))
  })

  it('session/new that never answers rejects with timeout', async () => {
    const { proc } = scripted(() => INIT)
    // Never answer session/new: drop that write.
    const write = proc.write
    proc.write = (line) => {
      if (JSON.parse(line).method !== 'session/new') write(line)
    }
    const f = await failureOf(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, timeouts: { newSessionMs: 200 } }))
    expect(f.kind).toBe('timeout')
  })

  // Hermes (spec 2026-12-19): its dialect's open limit holds for a worker too, under the caller's own
  it("session/new waits as long as the dialect says when the caller sets no limit", async () => {
    const { proc } = scripted(() => INIT)
    const write = proc.write
    proc.write = (line) => {
      if (JSON.parse(line).method !== 'session/new') write(line)
    }
    const t0 = Date.now()
    const f = await failureOf(openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, dialect: { held: [], withheldCommands: [], openMs: 200 } }))
    expect(f.kind).toBe('timeout')
    expect(Date.now() - t0).toBeLessThan(10_000)
  })

  // S5 Task 12: the one-turn session rides the multi-turn connection, so the connection's line cap holds for a review too
  it('rides the shared connection: an oversize frame fails a review as protocol', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-acp-oversize-'))
    try {
      // Spawned as the drivers spawn an agent, with no line cap on the process: the connection's own cap is the one that holds
      const f = fakeAgent({ turns: [[{ oversizeChars: JSONRPC_LINE_MAX_CHARS + 1 }, { stop: 'end_turn' }]] }, dir)
      const proc = nodeProcFactory(f.command, f.args, { cwd: dir, env: process.env })
      spawned.push(proc)
      const s = await bounded(openAcpSession({ proc, cwd: dir, clientVersion: '9.9.9', log: () => {} }))
      sessions.push(s)
      const failure = await failureOf(s.prompt('review this'))
      expect(failure.kind).toBe('protocol')
      expect(failure.message).toContain(String(JSONRPC_LINE_MAX_CHARS))
      // Nothing after the lost frame is read (the turn's stop is not taken), and the agent is ended, not left running
      await until(() => (alive(proc.pid) ? undefined : true))
      expect((await failureOf(s.prompt('again'))).kind).toBe('protocol')
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        // a fake still closing holds its record file a moment longer
      }
    }
  })
})

// Phase 5 A1: the same client works a Task when the caller says how permissions are answered, and writes are allowed
describe('openAcpSession as a worker', () => {
  const openWorker = async (mode: string, decide: (req: { kind?: string; title?: string; options: { optionId: string; kind: string; name?: string }[] }) => Promise<string | null>): Promise<{ s: AcpSession; logs: string[] }> => {
    const proc = launch(mode)
    const logs: string[] = []
    const s = await bounded(openAcpSession({ proc, cwd: process.cwd(), clientVersion: '9.9.9', log: (l) => logs.push(l), worker: { decide } }))
    sessions.push(s)
    return { s, logs }
  }

  it('answers a permission request with the option the caller picks, asynchronously', async () => {
    const asked: string[] = []
    const { s, logs } = await openWorker('asks-edit', async (req) => {
      asked.push(`${req.kind} ${req.title}`)
      await new Promise((r) => setTimeout(r, 20))
      return req.options.find((o) => o.kind === 'allow_once')?.optionId ?? null
    })
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ stopReason: 'end_turn', text: 'outcome:allow-once' })
    expect(asked).toEqual(['edit Edit a.txt'])
    expect(logs).toContain('permission edit Edit a.txt: allow-once')
  })

  // S5 Task 12 follow-up: a cancel answers an open request cancelled; a decision that comes after is not written as its answer
  it('does not write a decision that came after a cancel answered the request', async () => {
    let asked = false
    let decided: (optionId: string | null) => void = () => {}
    const { s, logs } = await openWorker('asks-edit', () => {
      asked = true
      return new Promise((r) => (decided = r))
    })
    const turn = s.prompt('x')
    await until(() => (asked ? true : undefined))
    await bounded(s.cancel())
    await expect(bounded(turn)).resolves.toMatchObject({ text: 'outcome:cancelled' })
    decided('allow-once')
    await until(() => (logs.some((l) => l.startsWith('dropped a late answer to permission')) ? true : undefined))
    expect(logs).toContain('a permission for edit: cancelled (cancelled); the agent wrote: Edit a.txt')
    expect(logs.filter((l) => l.startsWith('a permission for edit: allow-once'))).toEqual([])
  })

  it('cancels the request when the caller picks nothing', async () => {
    const { s } = await openWorker('asks-edit', async () => null)
    await expect(bounded(s.prompt('x'))).resolves.toMatchObject({ text: 'outcome:cancelled' })
  })

  it('lets a worker write without ending the session', async () => {
    const { s } = await openWorker('edits-without-asking', async () => null)
    const turn = s.prompt('x')
    const raced = await Promise.race([turn.then(() => 'ended', () => 'failed'), new Promise((r) => setTimeout(() => r('still working'), 500))])
    expect(raced).toBe('still working')
  })

  it('keeps the last message apart from what the agent said before its last tool call', async () => {
    const { s } = await openWorker('narrates-then-fails', async () => null)
    const turn = await bounded(s.prompt('x'))
    expect(turn.text.startsWith('I will look at the files first.')).toBe(true)
    expect(turn.finalText.startsWith('FAILED: a.txt is missing')).toBe(true)
    expect(turn.finalText).not.toContain('I will look')
  })

  // Measured 2026-12-18 (Copilot 1.0.128) on a model that answered 429: the turn ends as any other, and what Copilot says by
  // itself is a message without the `messageId` the model's have
  describe('a turn Copilot ends with an error of its own', () => {
    const dirs: string[] = []
    afterEach(() => {
      for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })
    const turnOn = async (steps: FakeStep[], preset: Parameters<typeof dialectOf>[0] = 'copilot') => {
      const dialect = dialectOf(preset)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-acp-own-error-'))
      dirs.push(dir)
      const f = fakeAgent({ turns: [[...steps, { stop: 'end_turn' }]] }, dir)
      const proc = nodeProcFactory(f.command, f.args, { cwd: process.cwd(), env: process.env })
      spawned.push(proc)
      const s = await bounded(openAcpSession({ proc, cwd: process.cwd(), clientVersion: '1', log: () => {}, ...(dialect ? { dialect } : {}) }))
      sessions.push(s)
      return bounded(s.prompt('work'))
    }
    const own = (text: string): FakeStep => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
    const model = (text: string): FakeStep => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'm1' } })
    const QUOTA = 'Failed to get response from the AI model; retried 5 times Last error: 429 Weekly quota used up.'
    it('is a failure that says why', async () => {
      await expect(turnOn([model('I will look.'), own(`Error: ${QUOTA}`)])).rejects.toMatchObject({ kind: 'protocol', message: QUOTA })
    })
    it('is not one when the model goes on after it, or wrote the word itself', async () => {
      expect((await turnOn([own(`Error: ${QUOTA}`), model('Done.')])).finalText).toContain('Done.')
      expect((await turnOn([model('Error: the test still fails.')])).finalText).toBe('Error: the test still fails.')
      expect((await turnOn([own('Info: Retrying...')])).stopReason).toBe('end_turn')
    })
    it('is only Copilot\'s way', async () => {
      expect((await turnOn([own('Error: x')], null)).finalText).toBe('Error: x')
      expect((await turnOn([own('Error: x')], 'kimi')).finalText).toBe('Error: x')
    })
  })

  // Measured 2026-12-17 (Copilot 1.0.128, Grok Build 2.0.21, Qwen Code 0.30.5): a declined request ends the whole turn there, as `end_turn` for two of them
  describe('a turn that ends because a request was declined', () => {
    const dirs: string[] = []
    afterEach(() => {
      for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })
    const say = (text: string): FakeStep => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
    const asks = (toolCall: Record<string, unknown> = { toolCallId: 't1', title: 'npm test', kind: 'execute' }): FakeStep => ({
      permission: { toolCall, options: [{ optionId: 'y', kind: 'allow_once', name: 'Yes' }, { optionId: 'n', kind: 'reject_once', name: 'No' }] }
    })
    const used = (used: number): FakeStep => ({ update: { sessionUpdate: 'usage_update', used, size: 100 } })
    const openOn = async (turns: FakeStep[][], o: Partial<Parameters<typeof openAcpSession>[0]> = {}) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-acp-declined-'))
      dirs.push(dir)
      const f = fakeAgent({ turns }, dir)
      const proc = nodeProcFactory(f.command, f.args, { cwd: process.cwd(), env: process.env })
      spawned.push(proc)
      const s = await bounded(openAcpSession({ proc, cwd: process.cwd(), clientVersion: '1', log: () => {}, worker: { decide: async () => 'n' }, carryOn: (what) => `go on without ${what}`, ...o }))
      sessions.push(s)
      const prompts = (): unknown[] => recorded(f.record).filter((r) => r.msg.method === 'session/prompt').map((r) => (r.msg.params as { prompt: { text: string }[] }).prompt[0].text)
      return { s, prompts }
    }

    it('asks the agent to go on without it, and the turn is what came of that', async () => {
      const { s, prompts } = await openOn([[say('I will test it.'), used(10), asks(), { stop: 'end_turn' }], [used(30), say('Done without the tests.'), { stop: 'end_turn' }]])
      await expect(bounded(s.prompt('work'))).resolves.toEqual({ stopReason: 'end_turn', text: 'I will test it.\nDone without the tests.', finalText: 'Done without the tests.', usage: { context: { used: 30, size: 100 } } })
      expect(prompts()).toEqual(['work', 'go on without npm test'])
    })

    it('whatever stop reason it gives, and whatever notice of its own it ends on', async () => {
      const grok = await openOn([[asks(), { stop: 'cancelled' }], [say('ok'), { stop: 'end_turn' }]])
      await expect(bounded(grok.s.prompt('work'))).resolves.toMatchObject({ stopReason: 'end_turn', finalText: 'ok' })
      const copilot = await openOn([[asks(), say('Info: Operation cancelled by user'), { stop: 'end_turn' }], [say('ok'), { stop: 'end_turn' }]], { dialect: dialectOf('copilot') })
      await expect(bounded(copilot.s.prompt('work'))).resolves.toMatchObject({ stopReason: 'end_turn', finalText: 'ok' })
    })

    it('a reviewer, whose requests the policy declines, too', async () => {
      const { s, prompts } = await openOn([[asks(), { stop: 'cancelled' }], [say('verdict'), { stop: 'end_turn' }]], { worker: undefined })
      await expect(bounded(s.prompt('review'))).resolves.toMatchObject({ stopReason: 'end_turn', finalText: 'verdict' })
      expect(prompts()).toHaveLength(2)
    })

    it('leaves an agent alone that had something to say after the refusal', async () => {
      const { s, prompts } = await openOn([[asks(), say('FAILED: it needs the tests.'), { stop: 'end_turn' }]])
      await expect(bounded(s.prompt('work'))).resolves.toMatchObject({ finalText: 'FAILED: it needs the tests.' })
      expect(prompts()).toEqual(['work'])
    })

    it('gives up after a few, and says which request ended the turn', async () => {
      const { s, prompts } = await openOn([[asks(), { stop: 'end_turn' }]])
      await expect(bounded(s.prompt('work'))).resolves.toMatchObject({ stopReason: 'end_turn', declined: 'npm test' })
      expect(prompts()).toHaveLength(1 + DECLINED_TURNS_MAX)
    })

    it('is not carried on past a cancel', async () => {
      let asked = false
      const { s, prompts } = await openOn([[asks(), asks({ toolCallId: 't2', title: 'ls', kind: 'execute' }), { stop: 'cancelled' }]], {
        worker: { decide: (req) => (req.title === 'ls' ? ((asked = true), new Promise(() => {})) : Promise.resolve('n')) }
      })
      const turn = s.prompt('work')
      await until(() => (asked ? true : undefined))
      await bounded(s.cancel())
      expect((await bounded(turn)).declined).toBeUndefined()
      expect(prompts()).toEqual(['work'])
    })
  })

  it('names the file of a request whose title does not', async () => {
    const asked: (string | undefined)[] = []
    const { proc } = scripted(() => ({}))
    let line: (l: string) => void = () => {}
    const on = proc.onLine
    proc.onLine = (cb) => {
      line = cb
      on(cb)
    }
    const write = proc.write
    proc.write = (l, by) => {
      const m = JSON.parse(l) as { id?: number; method?: string }
      const answer = (result: unknown): void => void setImmediate(() => line(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })))
      if (m.method === 'initialize') return answer(INIT)
      if (m.method === 'session/new') return answer({ sessionId: 's9' })
      if (m.method !== 'session/prompt') return write(l, by)
      const ask = (id: string, title: string): void => line(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's9', toolCall: { toolCallId: id, title, kind: 'edit', locations: [{ path: 'F:\\w\\sum.js' }] }, options: [{ optionId: 'y', kind: 'allow_once' }] } }))
      ask('p1', 'Edit file')
      ask('p2', 'Writing to sum.js')
      setImmediate(() => answer({ stopReason: 'end_turn' }))
    }
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {}, worker: { decide: async (req) => (asked.push(req.title), 'y') } })
    await s.prompt('x')
    expect(asked).toEqual(['Edit file: F:\\w\\sum.js', 'Writing to sum.js'])
    s.close()
  })

  it('says whether the agent can resume a session (loadSession)', async () => {
    const { s } = await openWorker('approve', async () => null)
    expect(s.capabilities).toEqual({ loadSession: false })
  })

  it('exposes the handshake facts of the initialize answer', async () => {
    const { proc } = scripted((m) =>
      m.method === 'initialize'
        ? { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} }, mcpCapabilities: { http: true } }, agentInfo: { name: 'a' }, authMethods: [{ id: 'k' }] }
        : { sessionId: 's9' }
    )
    const s = await openAcpSession({ proc, cwd: '.', clientVersion: '1', log: () => {} })
    expect(s.capabilities).toEqual({ loadSession: true })
    expect(s.handshake.sessionCapabilities.fork).toBe(true)
    expect(s.handshake.mcp).toEqual({ stdio: true, http: true, sse: false })
    expect(s.handshake.authMethods).toEqual([{ id: 'k' }])
    s.close()
  })
})

// Universal agents Task 14: what a cancel reads as an observed end of an external agent's process
describe('watchExit', () => {
  /** A proc whose exit the test reports by hand. */
  const fake = (): { proc: ProcLike; report: (e: { exitCode: number; endNotSeen?: true }) => void } => {
    let cb: (e: { exitCode: number; endNotSeen?: true }) => void = () => {}
    return {
      proc: { pid: 7, onLine: () => {}, onExit: (f) => void (cb = f), write: () => {}, kill: () => {} },
      report: (e) => cb(e)
    }
  }
  const settled = async (p: Promise<void>): Promise<boolean> => {
    let done = false
    void p.then(() => (done = true))
    await new Promise((r) => setImmediate(r))
    return done
  }

  it('settles on a reported exit, and hands it on to the one listener', async () => {
    const f = fake()
    const w = watchExit(f.proc)
    const heard: unknown[] = []
    w.proc.onExit((e) => heard.push(e))
    expect(await settled(w.exited)).toBe(false)
    expect(w.hasExited()).toBe(false)
    f.report({ exitCode: 0 })
    // At once, for a record made with no await before it (fix round 2)
    expect(w.hasExited()).toBe(true)
    expect(await settled(w.exited)).toBe(true)
    expect(heard).toEqual([{ exitCode: 0 }])
  })

  it('an end marked endNotSeen (a kill that could not be delivered) is handed on but is no observed end', async () => {
    const f = fake()
    const w = watchExit(f.proc)
    const heard: unknown[] = []
    w.proc.onExit((e) => heard.push(e))
    f.report({ exitCode: 1, endNotSeen: true })
    expect(heard).toEqual([{ exitCode: 1, endNotSeen: true }])
    expect(w.hasExited()).toBe(false)
    expect(await settled(w.exited)).toBe(false)
  })
})
