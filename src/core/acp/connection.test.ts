import { withoutForeign } from '../log/foreign'
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodeProcFactory } from '../sessions/nodeProcFactory'
import type { ProcLike } from '../sessions/proc'
import { agentErrorOf } from '../agents/errors'
import { JSONRPC_INCOMING_MAX, JSONRPC_LINE_MAX_CHARS } from './jsonRpc'
import { AcpFailure } from './shared'
import { parseInitialize, type HandshakeFacts } from './handshake'
import { dialectOf } from './dialect'
import { openAcpConnection, pastOpenOf, promptBlocksOf, type AcpConnection, type AcpConnectionOptions, type AcpOpen, type AcpPermissionAsk, type AcpPermissionOutcome, type AcpUpdate } from './connection'
import { fakeAgent, recorded, type FakeScenario } from './__fixtures__/fakeAcpV1.js'

// 20 s: a real child process on a loaded machine.
const bounded = <T>(p: Promise<T>, ms = 20_000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))])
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
const failureOf = async (p: Promise<unknown>): Promise<AcpFailure> => {
  const e = await bounded(p.then(() => null, (x: unknown) => x))
  expect(e).toBeInstanceOf(AcpFailure)
  return e as AcpFailure
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const text = (t: string): Record<string, unknown> => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } })
const textOf = (u: AcpUpdate): string => (u.update.content as { text: string }).text
const OPTIONS = [
  { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
  { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
]
const TOOL = { toolCallId: 't1', kind: 'edit', title: 'Edit a.txt', status: 'pending' }
const MODEL = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }

type Rec = ReturnType<typeof recorded>
const ins = (r: Rec): Array<Record<string, unknown>> => r.filter((x) => x.dir === 'in').map((x) => x.msg)
const methods = (r: Rec): unknown[] => ins(r).map((m) => m.method)
const sentOf = (r: Rec, method: string): unknown[] => ins(r).filter((m) => m.method === method).map((m) => m.params)
const answersTo = (r: Rec, id: unknown): Array<Record<string, unknown>> => r.filter((x) => x.dir === 'answer' && x.msg.id === id).map((x) => x.msg)

let dir = ''
const conns: AcpConnection[] = []
const procs: ProcLike[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-conn-'))
})
afterEach(() => {
  for (const c of conns.splice(0)) c.dispose()
  for (const p of procs.splice(0)) p.kill()
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    // a fake still closing holds its record file a moment longer
  }
})

/** Spawns the fake on `s` and starts opening a connection over it; `opening` is what openAcpConnection answers. */
function launch(s: FakeScenario, o: Partial<AcpConnectionOptions> = {}) {
  const f = fakeAgent(s, dir)
  const proc = nodeProcFactory(f.command, f.args, { cwd: dir, env: process.env, maxLineChars: JSONRPC_LINE_MAX_CHARS })
  procs.push(proc)
  const logs: string[] = []
  const updates: AcpUpdate[] = []
  const asks: AcpPermissionAsk[] = []
  const ends: Array<Parameters<NonNullable<AcpConnectionOptions['onEnd']>>[0]> = []
  const opening = openAcpConnection({
    proc,
    cwd: dir,
    clientVersion: '9.9.9',
    open: { kind: 'new' },
    log: (l) => logs.push(l),
    onUpdate: (u) => updates.push(u),
    onPermission: async (a) => {
      asks.push(a)
      return { outcome: 'cancelled' }
    },
    onEnd: (e) => ends.push(e),
    ...o
  })
  opening.then((c) => conns.push(c), () => {})
  return { opening, f, proc, logs, updates, asks, ends, rec: () => recorded(f.record) }
}

async function start(s: FakeScenario, o: Partial<AcpConnectionOptions> = {}) {
  const l = launch(s, o)
  return { ...l, c: await bounded(l.opening) }
}

describe('openAcpConnection over the scenario fake', () => {
  it('opens a v1 session: client capabilities false, mcpServers empty, the handshake kept', async () => {
    const { c, rec } = await start({ turns: [] })
    const sent = ins(rec())
    expect(sent.map((m) => m.method)).toEqual(['initialize', 'session/new'])
    expect(sent[0].params).toEqual({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'Astera', version: '9.9.9' }
    })
    expect(sent[1].params).toEqual({ cwd: dir, mcpServers: [] })
    expect(c.providerSessionId).toBe('p1')
    expect(c.handshake).toMatchObject({ protocolVersion: 1, agent: { name: 'fake-v1', version: '1.0.0' }, loadSession: false })
    expect(c.configOptions()).toEqual([])
    expect(c.hasExited()).toBe(false)
  })

  describe('the Astera MCP server', () => {
    const ENTRY = { name: 'astera' as const, command: 'astera', args: ['mcp', 'serve'], env: [{ name: 'ASTERA_GATEWAY_TOKEN', value: 'tok_secret' }] }

    it('sends the given MCP servers on session/new, load and resume', async () => {
      const made = await start({ turns: [] }, { mcpServers: [ENTRY] })
      expect(sentOf(made.rec(), 'session/new')).toEqual([{ cwd: dir, mcpServers: [ENTRY] }])
      expect(made.c.tools).toBe('handed')
      for (const kind of ['load', 'resume'] as const) {
        const s = await start({ loadSession: true, sessionCapabilities: { resume: true }, turns: [] }, { open: { kind, providerSessionId: 'p9' }, mcpServers: [ENTRY] })
        expect(sentOf(s.rec(), `session/${kind}`)).toEqual([{ sessionId: 'p9', cwd: dir, mcpServers: [ENTRY] }])
        expect(s.c.tools).toBe('handed')
      }
      const none = await start({ turns: [] })
      expect(none.c.tools).toBe('none')
      const empty = await start({ turns: [] }, { mcpServers: [] })
      expect(empty.c.tools).toBe('none')
    })

    it('opens with [] once when the agent refuses the servers, and says so', async () => {
      const { c, rec, logs } = await start({ refuseMcp: { code: -32602, message: 'mcpServers not supported' }, turns: [] }, { mcpServers: [ENTRY] })
      expect(methods(rec())).toEqual(['initialize', 'session/new', 'session/new'])
      expect(sentOf(rec(), 'session/new')[1]).toEqual({ cwd: dir, mcpServers: [] })
      expect(c.tools).toBe('refused')
      expect(logs.some((l) => l.includes('the agent refused the Astera tools; opened without them'))).toBe(true)
      expect(logs.some((l) => l.includes('mcpServers not supported'))).toBe(false)
    })

    // Measured: Copilot answers the same error to both for a user who may not use it, and the tools had nothing to do with it
    it('does not say it opened without them when it did not open', async () => {
      const { opening, logs } = launch({ newSession: { error: { code: -32603, message: '403 not authorized' } }, turns: [] }, { mcpServers: [ENTRY] })
      expect((await failureOf(opening)).message).toContain('403 not authorized')
      expect(logs.some((l) => l.includes('opened without them'))).toBe(false)
    })

    it('a failure from an open that carried the servers never holds their env values', async () => {
      const { opening } = launch({ newSession: { error: { code: -32000, message: 'bad env ASTERA_GATEWAY_TOKEN=tok_secret' } }, turns: [] }, { mcpServers: [ENTRY] })
      const f = await failureOf(opening)
      expect(f.kind).toBe('sign-in')
      expect(f.message).toContain('[redacted]')
      expect(f.message).not.toContain('tok_secret')
    })
  })

  it('a token that crosses the 500 character cut leaves no part of itself in the failure', async () => {
    const token = 'Zk3pQ9vL2xR7mT5wY8nB4cF6hJ1dG0sA'
    const entry = { name: 'astera' as const, command: 'astera', args: ['mcp', 'serve'], env: [{ name: 'ASTERA_GATEWAY_TOKEN', value: token }] }
    const message = 'x '.repeat(245) + token
    expect(message.indexOf(token)).toBe(490)
    const { opening } = launch({ newSession: { error: { code: -32000, message } }, turns: [] }, { mcpServers: [entry] })
    const f = await failureOf(opening)
    for (let i = 0; i + 8 <= token.length; i++) expect(f.message).not.toContain(token.slice(i, i + 8))
  })

  it('refuses protocolVersion 2 as unsupported-version before session/new', async () => {
    const { opening, rec } = launch({ protocolVersion: 2, turns: [] })
    const f = await failureOf(opening)
    expect(f.kind).toBe('unsupported-version')
    expect(f.message).toBe('unsupported ACP protocol version 2')
    expect(methods(rec())).toEqual(['initialize'])
  })

  it('reads -32000 at session/new as sign-in with the agent text, never calls authenticate', async () => {
    const plain = launch({ newSession: { error: { code: -32000, message: 'Gemini API key is missing or not configured.' } }, turns: [] })
    const f = await failureOf(plain.opening)
    expect(f.kind).toBe('sign-in')
    expect(f.message).toBe('Gemini API key is missing or not configured.')
    const secret = launch({ newSession: { error: { code: -32000, message: 'sign in first: {"token":"abc"}' } }, turns: [] })
    const g = await failureOf(secret.opening)
    expect(g.kind).toBe('sign-in')
    expect(g.message).toBe('sign in first: {"token":"[redacted]"}')
    for (const r of [plain, secret]) expect(methods(r.rec())).toEqual(['initialize', 'session/new'])
  })

  it('an agent error answering session/new or a prompt is agent-error, read as UNKNOWN', async () => {
    const quota = { code: -32603, message: 'quota exceeded for this plan' }
    const read = (f: AcpFailure): void => {
      expect(f.kind).toBe('agent-error')
      expect(f.agentCode).toBe(-32603)
      expect(f.message).toBe('quota exceeded for this plan')
      expect(agentErrorOf(f).code).toBe('UNKNOWN')
      expect(JSON.stringify(f)).not.toContain('RATE_LIMITED')
      expect(JSON.stringify(f)).not.toContain('ENTITLEMENT_REQUIRED')
    }
    read(await failureOf(launch({ newSession: { error: quota }, turns: [] }).opening))
    const { c } = await start({ turns: [[{ promptError: quota }], [{ stop: 'end_turn' }]] })
    read(await failureOf(c.prompt('go')))
    // An error answer ends the turn, not the connection
    expect(await bounded(c.prompt('again'))).toEqual({ stopReason: 'end_turn' })
  })

  // What each said of a model that answered 429, 401 or 500 (2026-12-18); the last two name the reason in their message already
  it.each([
    ['Qwen Code', { message: 'Internal error', data: { details: '429 Weekly quota used up.' } }, 'Internal error: 429 Weekly quota used up.'],
    ['Grok Build, at a limit', { message: 'Rate limited', data: 'API error (status 429): Weekly quota used up.' }, 'Rate limited: API error (status 429): Weekly quota used up.'],
    ['Grok Build, signed out', { message: 'Internal error', data: { message: 'Unauthorized (401): bad key\n\n  Model:     x\n  Available: x, y', http_status: 401 } }, 'Internal error: Unauthorized (401): bad key'],
    ['Kimi Code', { message: 'Weekly quota used up.', data: { code: 'provider.api_error' } }, 'Weekly quota used up.'],
    ['one that repeats itself', { message: 'Weekly quota used up.', data: { details: 'Weekly quota used up.' } }, 'Weekly quota used up.']
  ])('says why the agent failed when only the data of its error does: %s', async (_, error, said) => {
    const { c } = await start({ turns: [[{ promptError: { code: -32603, ...error } }]] })
    expect((await failureOf(c.prompt('go'))).message).toBe(said)
  })

  it('runs three turns in order, each update delivered before its prompt resolves', async () => {
    const events: string[] = []
    const { c, rec, updates } = await start(
      {
        turns: [
          [{ update: text('one') }, { stop: 'end_turn' }],
          [{ update: text('two') }, { stop: 'end_turn' }],
          [{ update: text('three') }, { stop: 'max_tokens' }]
        ]
      },
      { onUpdate: (u) => (updates.push(u), events.push(`update ${textOf(u)}`)) }
    )
    const first = c.prompt('first')
    await expect(c.prompt('overlap')).rejects.toThrow('a turn is already running')
    events.push(`resolved ${(await bounded(first)).stopReason}`)
    for (const t of ['second', 'third']) events.push(`resolved ${(await bounded(c.prompt(t))).stopReason}`)
    expect(events).toEqual(['update one', 'resolved end_turn', 'update two', 'resolved end_turn', 'update three', 'resolved max_tokens'])
    expect(updates.map((u) => u.replaying)).toEqual([false, false, false])
    expect(sentOf(rec(), 'session/prompt')).toEqual(['first', 'second', 'third'].map((t) => ({ sessionId: 'p1', prompt: [{ type: 'text', text: t }] })))
  })

  it('sends the text block, then a resource link and an image block', async () => {
    const { c, rec } = await start({ turns: [[{ stop: 'end_turn' }]] })
    const doc = path.join(dir, 'notes', 'a b.md')
    const pic = path.join(dir, 'shot.png')
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
    fs.writeFileSync(pic, bytes)
    const blocks = await promptBlocksOf([
      { kind: 'link', path: doc },
      { kind: 'image', path: pic, mime: 'image/png' }
    ])
    await bounded(c.prompt('look', blocks))
    expect(sentOf(rec(), 'session/prompt')).toEqual([
      {
        sessionId: 'p1',
        prompt: [
          { type: 'text', text: 'look' },
          { type: 'resource_link', uri: pathToFileURL(doc).href, name: 'a b.md' },
          { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }
        ]
      }
    ])
  })

  it('a multibyte character split across two writes arrives whole', async () => {
    const { c, updates } = await start({ turns: [[{ splitUtf8: text('한글 ✓ 終わり'), gapMs: 50 }, { stop: 'end_turn' }]] })
    await bounded(c.prompt('go'))
    expect(updates.map(textOf)).toEqual(['한글 ✓ 終わり'])
  })

  it('an oversize frame ends the connection as a violation and rejects the turn as protocol', async () => {
    const { c, ends } = await start({ turns: [[{ oversizeChars: 9 * 1024 * 1024 }, { sleepMs: 10_000 }, { stop: 'end_turn' }]] })
    const f = await failureOf(c.prompt('go'))
    expect(f.kind).toBe('protocol')
    // The connection killed the agent: nothing it says after the lost frame can be trusted
    await bounded(c.exited)
    expect(c.hasExited()).toBe(true)
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({ kind: 'violation' })
    expect(ends[0].detail).toContain(String(JSONRPC_LINE_MAX_CHARS))
    expect((await failureOf(c.prompt('again'))).kind).toBe('protocol')
  })

  it('a prompt response written twice resolves once and the next turn still runs', async () => {
    const { c, logs, updates } = await start({
      turns: [
        [{ respondTwice: true }, { stop: 'end_turn' }],
        [{ update: text('next') }, { stop: 'end_turn' }]
      ]
    })
    expect(await bounded(c.prompt('one'))).toEqual({ stopReason: 'end_turn' })
    expect(await bounded(c.prompt('two'))).toEqual({ stopReason: 'end_turn' })
    expect(updates.map(textOf)).toEqual(['next'])
    expect(logs.some((l) => l.startsWith('duplicate response to'))).toBe(true)
  })

  it('refuses fs/read_text_file and terminal/create with -32601', async () => {
    const { c, rec } = await start({
      turns: [
        [
          { request: { method: 'fs/read_text_file', params: { sessionId: 'p1', path: 'a.txt' } } },
          { request: { method: 'terminal/create', params: { sessionId: 'p1', command: 'ls' } } },
          { stop: 'end_turn' }
        ]
      ]
    })
    await bounded(c.prompt('go'))
    const answers = rec().filter((x) => x.dir === 'answer')
    expect(answers.map((x) => (x.msg.error as { code: number }).code)).toEqual([-32601, -32601])
  })

  it('answers a permission for another sessionId with -32602 without asking onPermission', async () => {
    const elsewhere = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'p-other', update: text('not mine') } })
    const { c, rec, asks, updates, logs } = await start({
      turns: [[{ permission: { toolCall: TOOL, options: OPTIONS }, id: 'q1', sessionId: 'p-other' }, { raw: elsewhere }, { update: text('mine') }, { stop: 'end_turn' }]]
    })
    await bounded(c.prompt('go'))
    expect(answersTo(rec(), 'q1').map((m) => (m.error as { code: number }).code)).toEqual([-32602])
    expect(asks).toEqual([])
    // A session/update for another session is dropped and logged
    expect(updates.map(textOf)).toEqual(['mine'])
    expect(logs.some((l) => l.includes('another session'))).toBe(true)
  })

  // Remote logs and diagnosis, final review C1: a title is often the whole command an agent wants to run
  it('logs how a permission ended first, and its title as the words of the agent', async () => {
    const { c, logs } = await start(
      { turns: [[{ permission: { toolCall: { ...TOOL, kind: 'execute', title: 'node -e "plan()"' }, options: OPTIONS }, id: 'perm-1' }, { stop: 'end_turn' }]] },
      { onPermission: async () => ({ outcome: 'selected', optionId: OPTIONS[0].optionId }) }
    )
    await c.prompt('go')
    const line = logs.find((l) => l.startsWith('a permission for execute: ')) ?? ''
    expect(line).toContain(OPTIONS[0].optionId)
    expect(line).toContain('; the agent wrote: node -e "plan()"')
    expect(withoutForeign([`2026-12-26T05:03:21.000Z ${line}`])[0]).toMatch(/; the agent wrote: \[left out: 16 characters/)
  })
  it('cancel answers an open permission cancelled and confirms when the agent stops', async () => {
    let late: (o: AcpPermissionOutcome) => void = () => {}
    const asked: AcpPermissionAsk[] = []
    const { c, rec } = await start(
      { turns: [[{ permission: { toolCall: { ...TOOL, locations: [{ path: '/p/a.txt', line: 3 }, { line: 1 }] }, options: OPTIONS }, id: 'perm-7' }, { waitCancel: true }], [{ stop: 'end_turn' }]] },
      {
        onPermission: (a) => {
          asked.push(a)
          return new Promise((r) => (late = r))
        }
      }
    )
    const turn = c.prompt('go')
    await until(() => (asked.length > 0 ? true : undefined))
    expect(asked[0]).toEqual({
      requestKey: 'perm-7',
      toolCall: { toolCallId: 't1', kind: 'edit', title: 'Edit a.txt', paths: ['/p/a.txt'] },
      options: OPTIONS
    })
    expect(await bounded(c.cancel())).toBe('confirmed')
    expect(await bounded(turn)).toEqual({ stopReason: 'cancelled' })
    // The person's answer comes after the cancel: it is dropped
    late({ outcome: 'selected', optionId: 'allow-1' })
    await new Promise((r) => setTimeout(r, 100))
    expect(await bounded(c.prompt('next'))).toEqual({ stopReason: 'end_turn' })
    const r = rec()
    expect(answersTo(r, 'perm-7').map((m) => m.result)).toEqual([{ outcome: { outcome: 'cancelled' } }])
    expect(sentOf(r, 'session/cancel')).toEqual([{ sessionId: 'p1' }])
    const at = (p: (x: Rec[number]) => boolean): number => r.findIndex(p)
    expect(at((x) => x.msg.method === 'session/cancel')).toBeLessThan(at((x) => x.dir === 'answer' && x.msg.id === 'perm-7'))
  })

  it('cancel resolves unconfirmed when the agent ignores it, and kills nothing', async () => {
    const { c, proc, updates, rec } = await start(
      { turns: [[{ update: text('working') }, { waitCancel: true, ignore: true }, { sleepMs: 1_500 }, { stop: 'end_turn' }]] },
      { timeouts: { cancelMs: 200 } }
    )
    const turn = c.prompt('go')
    await until(() => (updates.length > 0 ? true : undefined))
    expect(await bounded(c.cancel())).toBe('unconfirmed')
    expect(c.hasExited()).toBe(false)
    expect(sentOf(rec(), 'session/cancel')).toEqual([{ sessionId: 'p1' }])
    // The agent went on and ended its turn later: nothing was killed
    expect(await bounded(turn)).toEqual({ stopReason: 'end_turn' })
    expect(c.hasExited()).toBe(false)
    expect(alive(proc.pid)).toBe(true)
  })

  // Hermes answers a cancel about 3 s after it when idle and past 5 s when busy (measured 2026-12-19): its dialect says how
  // long a cancel is waited for, as it says how long an open is
  it("cancel waits as long as the agent's dialect says when no timeout is given", async () => {
    const { c, updates } = await start(
      { turns: [[{ update: text('working') }, { waitCancel: true, ignore: true }, { sleepMs: 1_500 }, { stop: 'end_turn' }]] },
      { dialect: { held: [], withheldCommands: [], cancelMs: 200 } }
    )
    void c.prompt('go').catch(() => {})
    await until(() => (updates.length > 0 ? true : undefined))
    const at = Date.now()
    expect(await bounded(c.cancel())).toBe('unconfirmed')
    expect(Date.now() - at).toBeLessThan(1_000)
  })

  it('the process exiting mid-turn rejects the turn as exited and calls onEnd once', async () => {
    const { c, ends, updates } = await start({ turns: [[{ update: text('partial') }, { exit: 3 }]] })
    const f = await failureOf(c.prompt('go'))
    expect(f.kind).toBe('exited')
    expect(updates.map(textOf)).toEqual(['partial'])
    expect(await bounded(c.exited)).toMatchObject({ exitCode: 3 })
    expect(c.hasExited()).toBe(true)
    c.dispose()
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({ kind: 'exited', exitCode: 3 })
    expect((await failureOf(c.prompt('again'))).kind).toBe('exited')
  })

  it('setConfigOption sends set_config_option and takes the answered options', async () => {
    const effort = { id: 'effort', name: 'Effort', type: 'select', currentValue: 'low', options: [{ group: 'g', name: 'Levels', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] }
    const { c, rec } = await start({
      newSession: { configOptions: [MODEL, effort] },
      turns: [[{ update: { sessionUpdate: 'config_option_update', configOptions: [{ ...MODEL, currentValue: 'b' }] } }, { stop: 'end_turn' }]]
    })
    expect(c.configOptions().map((o) => [o.id, o.currentValue])).toEqual([['model', 'a'], ['effort', 'low']])
    // A grouped select offers the values of its groups
    expect(c.configOptions()[1].options?.map((o) => o.value)).toEqual(['low', 'high'])
    await bounded(c.prompt('go'))
    // config_option_update replaced the held options
    expect(c.configOptions()).toEqual([MODEL].map((m) => ({ ...m, currentValue: 'b' })))
    const answered = await bounded(c.setConfigOption('model', 'a'))
    expect(sentOf(rec(), 'session/set_config_option')).toEqual([{ sessionId: 'p1', configId: 'model', value: 'a' }])
    // The fake answers every option it holds: the effort option is back, and the model reads 'a'
    expect(answered.map((o) => [o.id, o.currentValue])).toEqual([['model', 'a'], ['effort', 'low']])
    expect(c.configOptions()).toEqual(answered)
  })

  it('setConfigOption refuses when no options were offered, and a value not offered', async () => {
    const none = await start({ turns: [] })
    const f = await failureOf(none.c.setConfigOption('model', 'a'))
    expect(f.kind).toBe('unsupported-capability')
    const { c, rec } = await start({ newSession: { configOptions: [MODEL, { id: 'fast', name: 'Fast', type: 'boolean', currentValue: false }] }, turns: [] })
    await expect(c.setConfigOption('model', 'z')).rejects.toBeInstanceOf(RangeError)
    await expect(c.setConfigOption('nope', 'a')).rejects.toBeInstanceOf(RangeError)
    await expect(c.setConfigOption('fast', 'yes')).rejects.toBeInstanceOf(RangeError)
    await expect(c.setConfigOption('model', true)).rejects.toBeInstanceOf(RangeError)
    for (const r of [none.rec(), rec()]) expect(methods(r)).toEqual(['initialize', 'session/new'])
  })

  it('closeSession sends session/close only when offered and reads -32002 as closed', async () => {
    const plain = await start({ turns: [] })
    expect(await bounded(plain.c.closeSession())).toBe('not-offered')
    expect(methods(plain.rec())).toEqual(['initialize', 'session/new'])
    const offered = await start({ sessionCapabilities: { close: true }, turns: [] })
    expect(await bounded(offered.c.closeSession())).toBe('closed')
    expect(sentOf(offered.rec(), 'session/close')).toEqual([{ sessionId: 'p1' }])
    const gone = await start({ sessionCapabilities: { close: true }, closeError: { code: -32002, message: 'session not found' }, turns: [] })
    expect(await bounded(gone.c.closeSession())).toBe('closed')
    const refused = await start({ sessionCapabilities: { close: true }, closeError: { code: -32603, message: 'cannot close' }, turns: [] })
    const f = await failureOf(refused.c.closeSession())
    expect(f.kind).toBe('agent-error')
    expect(f.agentCode).toBe(-32603)
  })
})

const LOAD: AcpOpen = { kind: 'load', providerSessionId: 'p-old' }
const RESUME: AcpOpen = { kind: 'resume', providerSessionId: 'p-old' }
const replayOf = (us: AcpUpdate[]): Array<[string, boolean]> => us.map((u) => [textOf(u), u.replaying])

const commandsUpdate = (rows: unknown[]): Record<string, unknown> => ({ sessionUpdate: 'available_commands_update', availableCommands: rows })

describe('the agent\'s command list', () => {
  it('keeps the agent\'s command list and replaces it on the next update', async () => {
    const { c } = await start({
      turns: [[{ update: commandsUpdate([{ name: '/init', description: 'set up', input: { hint: 'a path' } }, { name: 'help', description: 'h' }]) }, { update: commandsUpdate([{ name: 'compact', description: 'shrink' }]) }, { stop: 'end_turn' }]]
    })
    await bounded(c.prompt('go'))
    expect(c.commands()).toEqual([{ name: 'compact', description: 'shrink' }])
    expect(c.commandsRev()).toBe(2)
    // a copy: changing it changes nothing held
    c.commands().pop()
    expect(c.commands()).toHaveLength(1)
  })

  it('keeps a command list sent during a load replay', async () => {
    const { c, updates } = await start(
      { loadSession: true, history: [commandsUpdate([{ name: '/init', description: 'set up', input: { hint: 'a path' } }])], turns: [] },
      { open: LOAD }
    )
    expect(updates.map((u) => u.replaying)).toEqual([true])
    expect(c.commands()).toEqual([{ name: 'init', description: 'set up', hint: 'a path' }])
    expect(c.commandsRev()).toBe(1)
  })

  it('caps the command list', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ name: `c${i}`, description: i === 0 ? `first line\n${'x'.repeat(1500)}` : 'd' }))
    rows.push({ name: 'long', description: 'y'.repeat(1500) })
    const { c } = await start({ turns: [[{ update: commandsUpdate(rows) }, { stop: 'end_turn' }]] })
    await bounded(c.prompt('go'))
    const got = c.commands()
    expect(got).toHaveLength(300)
    expect(got[0].description).toBe('first line')
    expect(got.every((x) => x.description.length <= 200 && !x.description.includes('\n'))).toBe(true)
    const { c: c2 } = await start({ turns: [[{ update: commandsUpdate([{ name: 'z'.repeat(300), description: 'y'.repeat(1500) }]) }, { stop: 'end_turn' }]] })
    await bounded(c2.prompt('go'))
    expect(c2.commands()[0].name).toHaveLength(100)
    expect(c2.commands()[0].description).toHaveLength(200)
  })
})

describe('an agent that can approve by itself (the Copilot dialect)', () => {
  const copilot = dialectOf('copilot')!
  const MODE = 'https://agentclientprotocol.com/protocol/session-modes#'
  const option = (id: string, currentValue: string, values: string[]): Record<string, unknown> => ({ id, name: id, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) })
  const allowAll = (now: string): Record<string, unknown> => option('allow_all', now, ['off', 'auto', 'on'])
  const modeOf = (now: string): Record<string, unknown> => option('mode', MODE + now, [`${MODE}agent`, `${MODE}plan`, `${MODE}autopilot`])
  const sets = (r: Rec): unknown[] => sentOf(r, 'session/set_config_option').map((p) => [(p as { configId: string }).configId, (p as { value: string }).value])

  it('a conversation reopened with everything allowed asks again before it is handed over', async () => {
    const { c, rec } = await start({ loadSession: true, newSession: { configOptions: [modeOf('autopilot'), allowAll('on'), MODEL] }, turns: [] }, { open: LOAD, dialect: copilot })
    expect(sets(rec())).toEqual([['mode', `${MODE}agent`], ['allow_all', 'off']])
    expect(c.configOptions().map((o) => [o.id, o.currentValue])).toEqual([['mode', `${MODE}agent`], ['model', 'a']])
  })

  it('a session that asks is opened with nothing sent, and its approvals option is neither shown nor set', async () => {
    const { c, rec } = await start({ newSession: { configOptions: [modeOf('agent'), allowAll('off')] }, turns: [] }, { dialect: copilot })
    expect(sets(rec())).toEqual([])
    expect(c.configOptions().map((o) => o.id)).toEqual(['mode'])
    await expect(c.setConfigOption('allow_all', 'on')).rejects.toBeInstanceOf(RangeError)
    await expect(c.setConfigOption('mode', `${MODE}autopilot`)).rejects.toBeInstanceOf(RangeError)
    const after = await bounded(c.setConfigOption('mode', `${MODE}plan`))
    expect(after.map((o) => o.id)).toEqual(['mode'])
  })

  it('what turns itself on in a turn is turned off again, and never told on', async () => {
    const { c, rec, updates } = await start(
      { newSession: { configOptions: [modeOf('agent'), allowAll('off')] }, turns: [[{ update: { sessionUpdate: 'config_option_update', configOptions: [modeOf('agent'), allowAll('on')] } }, { stop: 'end_turn' }]] },
      { dialect: copilot }
    )
    await bounded(c.prompt('go'))
    await until(() => (sets(rec()).length > 0 ? true : undefined))
    expect(sets(rec())).toEqual([['allow_all', 'off']])
    const told = updates.filter((u) => u.update.sessionUpdate === 'config_option_update').map((u) => (u.update.configOptions as { id: string }[]).map((o) => o.id))
    expect(told).toEqual([['mode']])
  })

  it('an agent that does not turn it off is not opened', async () => {
    const on = { configOptions: [allowAll('on')] }
    expect((await failureOf(launch({ newSession: on, setConfig: 'ignored', turns: [] }, { dialect: copilot }).opening)).kind).toBe('unsupported-capability')
    expect((await failureOf(launch({ newSession: on, setConfig: { code: -32603, message: 'no' }, turns: [] }, { dialect: copilot }).opening)).kind).toBe('agent-error')
  })

  it('an agent that turns it on and does not turn it off again is ended', async () => {
    const { c, ends } = await start(
      { newSession: { configOptions: [allowAll('off')] }, setConfig: { code: -32603, message: 'no' }, turns: [[{ update: { sessionUpdate: 'config_option_update', configOptions: [allowAll('on')] } }, { waitCancel: true }]] },
      { dialect: copilot }
    )
    await failureOf(c.prompt('go'))
    expect(ends).toMatchObject([{ kind: 'violation' }])
  })

  it('the commands that turn approvals on are left out of the list', async () => {
    const { c, updates } = await start({ turns: [[{ update: commandsUpdate([{ name: 'allow-all', description: '' }, { name: 'compact', description: '' }]) }, { stop: 'end_turn' }]] }, { dialect: copilot })
    await bounded(c.prompt('go'))
    expect(updates).toHaveLength(1)
    expect(c.commands().map((x) => x.name)).toEqual(['compact'])
  })
})

describe('a permission in an agent\'s own words', () => {
  it('is asked as its dialect reads it, and answered with the option the agent offered', async () => {
    const asks: AcpPermissionAsk[] = []
    const permission = { toolCall: { toolCallId: '0:1', title: 'Bash', content: [{ type: 'content', content: { type: 'text', text: 'Requesting approval to Running: ls' } }] }, options: [{ optionId: 'approve_once', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }] }
    const { c, rec } = await start(
      { turns: [[{ permission }, { stop: 'end_turn' }]] },
      { dialect: dialectOf('kimi')!, onPermission: async (a) => { asks.push(a); return { outcome: 'selected', optionId: 'approve_once' } } }
    )
    await bounded(c.prompt('go'))
    expect(asks[0].toolCall).toMatchObject({ toolCallId: '0:1', title: 'ls', kind: 'execute' })
    expect(JSON.stringify(rec())).toContain('approve_once')
  })
})

// DeepSeek Harness names only the tool call in its request (measured, 0.3.0-rc.2): what it asks about is in the tool_call sent
// just before under the same id
describe('a permission that names only its tool call', () => {
  const ESCALATION = { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'write', kind: 'other', status: 'in_progress', rawInput: { file_path: 'd-allow.txt', content: 'hi\n', sandbox_permissions: 'danger-full-access', justification: 'The sandbox blocked this, so it needs wider access.' } }
  const DSH_OPTIONS = [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]

  it('is filled from the tool call before it, for any agent', async () => {
    const { c, asks } = await start({ turns: [[{ update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit a.txt', kind: 'edit', status: 'pending', locations: [{ path: 'a.txt' }] } }, { permission: { toolCall: { toolCallId: 'c1' }, options: OPTIONS } }, { stop: 'end_turn' }]] })
    await bounded(c.prompt('go'))
    expect(asks[0].toolCall).toEqual({ toolCallId: 'c1', title: 'Edit a.txt', kind: 'edit', paths: ['a.txt'] })
  })

  it('keeps what the request itself says, and fills nothing from another tool call', async () => {
    const { c, asks } = await start({ turns: [[
      { update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit a.txt', kind: 'edit', status: 'pending' } },
      { permission: { toolCall: { toolCallId: 'c1', title: 'Edit b.txt' }, options: OPTIONS } },
      { permission: { toolCall: { toolCallId: 'c2' }, options: OPTIONS } },
      { stop: 'end_turn' }
    ]] })
    await bounded(c.prompt('go'))
    expect(asks.map((a) => a.toolCall)).toEqual([{ toolCallId: 'c1', title: 'Edit b.txt', kind: 'edit' }, { toolCallId: 'c2' }])
  })

  it('reads as what DeepSeek asks to do, with the reason it gave', async () => {
    const { c, asks } = await start({ turns: [[{ update: ESCALATION }, { permission: { toolCall: { toolCallId: 'call_1' }, options: DSH_OPTIONS } }, { stop: 'end_turn' }]] }, { dialect: dialectOf('deepseek-harness')! })
    await bounded(c.prompt('go'))
    expect(asks[0].toolCall).toEqual({ toolCallId: 'call_1', title: 'd-allow.txt: The sandbox blocked this, so it needs wider access.', kind: 'edit', paths: ['d-allow.txt'] })
    expect(asks[0].options.map((o) => o.optionId)).toEqual(['allow-once', 'reject-once'])
  })
})

// DeepSeek Harness answers a turn with no key with -32603 and offers no sign-in method (measured, 0.3.0-rc.3)
describe('a sign-in an agent says in its own words', () => {
  const NO_KEY = { code: -32603, message: 'Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment' }
  const dsh = { dialect: dialectOf('deepseek-harness')! }

  it('is a sign-in at a prompt and at the open, and the next turn still runs', async () => {
    const { c } = await start({ turns: [[{ promptError: NO_KEY }], [{ stop: 'end_turn' }]] }, dsh)
    const f = await failureOf(c.prompt('go'))
    expect(f.kind).toBe('sign-in')
    expect(f.message).toContain('no API key for provider route')
    expect(await bounded(c.prompt('again'))).toEqual({ stopReason: 'end_turn' })
    expect((await failureOf(launch({ newSession: { error: NO_KEY }, turns: [] }, dsh).opening)).kind).toBe('sign-in')
  })

  it('is no sign-in for a limit, nor for an agent without that dialect', async () => {
    const limit = { code: -32603, message: 'Internal error: turn failed: 429: {"message":"You have exceeded your usage limit. Resets in 3h.","type":"rate_limit","code":"rate_limit_exceeded"}' }
    const { c } = await start({ turns: [[{ promptError: limit }]] }, dsh)
    expect((await failureOf(c.prompt('go'))).kind).toBe('agent-error')
    const plain = await start({ turns: [[{ promptError: NO_KEY }]] })
    expect((await failureOf(plain.c.prompt('go'))).kind).toBe('agent-error')
  })
})

describe('openAcpConnection by session/load and session/resume', () => {
  it('load replays history as replaying updates, then later updates are live', async () => {
    const shown: HandshakeFacts[] = []
    const { c, rec, updates } = await start(
      { loadSession: true, newSession: { configOptions: [MODEL] }, history: [text('h1'), text('h2'), text('h3')], turns: [[{ update: text('live') }, { stop: 'end_turn' }]] },
      { open: LOAD, checkHandshake: (h) => void shown.push(h) }
    )
    // UA-21: the history, in order, before the open resolves, every update of it replaying
    expect(replayOf(updates)).toEqual([['h1', true], ['h2', true], ['h3', true]])
    expect(c.providerSessionId).toBe('p-old')
    expect(shown.map((h) => h.agent)).toEqual([{ name: 'fake-v1', version: '1.0.0' }])
    const r = rec()
    expect(methods(r)).toEqual(['initialize', 'session/load'])
    expect(sentOf(r, 'session/load')).toEqual([{ sessionId: 'p-old', cwd: dir, mcpServers: [] }])
    // The load answer's configOptions are taken
    expect(c.configOptions()).toEqual([MODEL])
    await bounded(c.prompt('go'))
    expect(replayOf(updates.slice(3))).toEqual([['live', false]])
    expect(sentOf(rec(), 'session/prompt')).toEqual([{ sessionId: 'p-old', prompt: [{ type: 'text', text: 'go' }] }])
  })

  it('a permission asked during load is answered cancelled and never reaches onPermission', async () => {
    const { c, rec, asks, updates } = await start({ loadSession: true, loadPermission: true, history: [text('h1')], turns: [] }, { open: LOAD })
    // UA-21: a past approval is not asked again
    expect(asks).toEqual([])
    expect(answersTo(rec(), 'load-perm').map((m) => m.result)).toEqual([{ outcome: { outcome: 'cancelled' } }])
    expect(replayOf(updates)).toEqual([['h1', true]])
    expect(c.providerSessionId).toBe('p-old')
  })

  it('resume sends session/resume and replays nothing', async () => {
    const { c, rec, updates } = await start(
      { sessionCapabilities: { resume: true }, newSession: { configOptions: [MODEL] }, history: [text('h1')], turns: [[{ update: text('live') }, { stop: 'end_turn' }]] },
      { open: RESUME }
    )
    expect(updates).toEqual([])
    const r = rec()
    expect(methods(r)).toEqual(['initialize', 'session/resume'])
    expect(sentOf(r, 'session/resume')).toEqual([{ sessionId: 'p-old', cwd: dir, mcpServers: [] }])
    expect(c.providerSessionId).toBe('p-old')
    // The resume answer's configOptions are taken
    expect(c.configOptions()).toEqual([MODEL])
    await bounded(c.prompt('go'))
    expect(replayOf(updates)).toEqual([['live', false]])
  })

  it('load or resume not offered fails as unsupported-capability before any session request', async () => {
    // Each stands alone: resume offered does not open by load, nor load offered by resume
    const load = launch({ sessionCapabilities: { resume: true }, turns: [] }, { open: LOAD })
    const resume = launch({ loadSession: true, turns: [] }, { open: RESUME })
    const f = await failureOf(load.opening)
    const g = await failureOf(resume.opening)
    expect([f.kind, f.message]).toEqual(['unsupported-capability', 'the agent did not offer session/load'])
    expect([g.kind, g.message]).toEqual(['unsupported-capability', 'the agent did not offer session/resume'])
    // UA-06/22: the same code the API answers
    expect(agentErrorOf(f).code).toBe('UNSUPPORTED_CAPABILITY')
    for (const l of [load, resume]) expect(methods(l.rec())).toEqual(['initialize'])
  })

  // Round 3, R10: a new chat session on a past conversation of the agent's (History's 세션 이어하기 › 대화) is opened as the
  // agent's handshake allows: session/load when offered, whose replay is the conversation the chat shows, else
  // session/resume, else neither and the process ends
  it('a past conversation opens by session/load when the agent offers it, else by session/resume, else not at all', async () => {
    const PAST: AcpOpen = { kind: 'past', providerSessionId: 'p-old' }
    const both = await start({ loadSession: true, sessionCapabilities: { resume: true }, history: [text('h1')], turns: [] }, { open: PAST })
    expect(methods(both.rec())).toEqual(['initialize', 'session/load'])
    expect(sentOf(both.rec(), 'session/load')).toEqual([{ sessionId: 'p-old', cwd: dir, mcpServers: [] }])
    expect(replayOf(both.updates)).toEqual([['h1', true]])
    expect(both.c.providerSessionId).toBe('p-old')
    const resumeOnly = await start({ sessionCapabilities: { resume: true }, history: [text('h1')], turns: [] }, { open: PAST })
    expect(methods(resumeOnly.rec())).toEqual(['initialize', 'session/resume'])
    expect(resumeOnly.updates).toEqual([])
    expect(resumeOnly.c.providerSessionId).toBe('p-old')
    const neither = launch({ turns: [] }, { open: PAST })
    const f = await failureOf(neither.opening)
    expect(f.kind).toBe('unsupported-capability')
    expect(agentErrorOf(f).code).toBe('UNSUPPORTED_CAPABILITY')
    expect(methods(neither.rec())).toEqual(['initialize'])
    await until(() => (alive(neither.proc.pid) ? undefined : true))
  })

  it('pastOpenOf says which open a past conversation takes from what the handshake offers', () => {
    expect(pastOpenOf({ loadSession: true, sessionCapabilities: { resume: true, close: false, list: false, fork: false } }, 'x')).toEqual({ kind: 'load', providerSessionId: 'x' })
    expect(pastOpenOf({ loadSession: false, sessionCapabilities: { resume: true, close: false, list: false, fork: false } }, 'x')).toEqual({ kind: 'resume', providerSessionId: 'x' })
    expect(() => pastOpenOf({ loadSession: false, sessionCapabilities: { resume: false, close: false, list: false, fork: false } }, 'x')).toThrow(AcpFailure)
    // DeepSeek Harness 0.3.0-rc.2's initialize: no loadSession, a resume
    const dsh = parseInitialize({ protocolVersion: 1, agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' }, agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: false, audio: false, embeddedContext: false }, sessionCapabilities: { close: {}, list: {}, resume: {} } }, authMethods: [] })
    expect(pastOpenOf(dsh, 'x')).toEqual({ kind: 'resume', providerSessionId: 'x' })
  })

  it('a checkHandshake throw refuses after initialize and sends no session request', async () => {
    const refusal = new Error('the session was started with another agent-version')
    const seen: HandshakeFacts[] = []
    const l = launch(
      { turns: [] },
      {
        checkHandshake: (h) => {
          seen.push(h)
          throw refusal
        }
      }
    )
    // The caller's own error, as thrown
    await expect(bounded(l.opening)).rejects.toBe(refusal)
    expect(seen.map((h) => h.agent)).toEqual([{ name: 'fake-v1', version: '1.0.0' }])
    expect(methods(l.rec())).toEqual(['initialize'])
    expect(l.ends).toEqual([])
    await until(() => (alive(l.proc.pid) ? undefined : true))
    // It runs before the capability check: a changed agent is refused as such, even one that no longer offers load
    const m = launch(
      { turns: [] },
      {
        open: LOAD,
        checkHandshake: () => {
          throw refusal
        }
      }
    )
    await expect(bounded(m.opening)).rejects.toBe(refusal)
    expect(methods(m.rec())).toEqual(['initialize'])
  })
})

/** A process the test drives by hand: `emit` writes a line to the connection, `written` is what the connection wrote. It
 *  has no onOversize, as a Host-backed handle has none: only the peer's own limits stand. */
function scripted(answer: (msg: { id: number; method: string }) => unknown) {
  let cb: (line: string) => void = () => {}
  let exit: (e: { exitCode: number; stderrTail?: string }) => void = () => {}
  const written: Array<Record<string, unknown>> = []
  let kills = 0
  const emit = (msg: unknown): void => cb(typeof msg === 'string' ? msg : JSON.stringify({ jsonrpc: '2.0', ...(msg as object) }))
  const proc: ProcLike = {
    pid: 1,
    onLine: (c) => {
      cb = c
    },
    onExit: (c) => {
      exit = c
    },
    write: (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string }
      written.push(msg)
      if (msg.id === undefined || msg.method === undefined) return
      const result = answer(msg as { id: number; method: string })
      if (result !== undefined) setImmediate(() => emit({ id: msg.id, result }))
    },
    kill: () => {
      kills++
      setImmediate(() => exit({ exitCode: 1 }))
    }
  }
  /** The process ending by itself, as the handle reports it. */
  const die = (e: { exitCode: number; stderrTail?: string }): void => exit(e)
  return { proc, written, emit, die, kills: () => kills }
}

const answersOpen = (m: { method: string }): unknown => (m.method === 'initialize' ? { protocolVersion: 1 } : m.method === 'session/new' ? { sessionId: 'p1' } : undefined)

/** A connection over `s` that records what it hands its caller; onPermission never settles unless `o` says otherwise. */
function overScripted(s: ReturnType<typeof scripted>, o: Partial<AcpConnectionOptions> = {}) {
  const updates: AcpUpdate[] = []
  const asked: AcpPermissionAsk[] = []
  const ends: Array<Parameters<NonNullable<AcpConnectionOptions['onEnd']>>[0]> = []
  const logs: string[] = []
  const opening = openAcpConnection({
    proc: s.proc,
    cwd: '.',
    clientVersion: '1',
    open: { kind: 'new' },
    log: (l) => logs.push(l),
    onUpdate: (u) => updates.push(u),
    onPermission: (a) => {
      asked.push(a)
      return new Promise(() => {})
    },
    onEnd: (e) => ends.push(e),
    ...o
  })
  opening.then((c) => conns.push(c), () => {})
  return { opening, updates, asked, ends, logs }
}

const SECRET_TAIL = 'request failed: Authorization: Bearer sk-live-123.abc\nGEMINI_API_KEY=AIzaSyABC123\nagent crashed: out of memory'

describe('openAcpConnection over a scripted process', () => {
  it('runs the peer with the in-flight and line limits; an end answers every open permission cancelled', async () => {
    const s = scripted((m) => (m.method === 'initialize' ? { protocolVersion: 1 } : m.method === 'session/new' ? { sessionId: 'p1' } : undefined))
    const asked: AcpPermissionAsk[] = []
    const ends: unknown[] = []
    const c = await bounded(
      openAcpConnection({
        proc: s.proc,
        cwd: '.',
        clientVersion: '1',
        open: { kind: 'new' },
        log: () => {},
        onUpdate: () => {},
        // A person who never answers
        onPermission: (a) => {
          asked.push(a)
          return new Promise(() => {})
        },
        onEnd: (e) => ends.push(e)
      })
    )
    conns.push(c)
    const turn = c.prompt('go')
    const ask = (id: string) => ({ id, method: 'session/request_permission', params: { sessionId: 'p1', toolCall: TOOL, options: OPTIONS } })
    for (let i = 0; i <= JSONRPC_INCOMING_MAX; i++) s.emit(ask(`k${i}`))
    await until(() => (s.written.some((w) => w.id === `k${JSONRPC_INCOMING_MAX}`) ? true : undefined))
    expect(s.written.find((w) => w.id === `k${JSONRPC_INCOMING_MAX}`)?.error).toEqual({ code: -32603, message: 'too many requests in flight' })
    expect(asked).toHaveLength(JSONRPC_INCOMING_MAX)
    s.emit('x'.repeat(JSONRPC_LINE_MAX_CHARS + 1))
    expect((await failureOf(turn)).kind).toBe('protocol')
    expect(ends).toEqual([expect.objectContaining({ kind: 'violation' })])
    expect(s.kills()).toBe(1)
    // The slots the person held are given back: each open request was answered cancelled
    await until(() => (s.written.filter((w) => w.result !== undefined).length === JSONRPC_INCOMING_MAX ? true : undefined))
    expect(s.written.filter((w) => w.result !== undefined).map((w) => w.result)).toEqual(Array.from({ length: JSONRPC_INCOMING_MAX }, () => ({ outcome: { outcome: 'cancelled' } })))
  })

  it('a stderr tail is redacted in the failure, onEnd and exited, and its end is kept', async () => {
    const hidden = (t: string | undefined): void => {
      expect(t).toBeDefined()
      expect(t).not.toContain('sk-live-123')
      expect(t).not.toContain('AIzaSyABC123')
      expect(t).toContain('Bearer [redacted]')
      // The end of the tail is what explains the crash
      expect(t?.endsWith('agent crashed: out of memory')).toBe(true)
    }
    // A CLI that dies at birth
    const born = scripted(() => undefined)
    const opening = overScripted(born).opening
    born.die({ exitCode: 2, stderrTail: SECRET_TAIL })
    const f = await failureOf(opening)
    expect(f.kind).toBe('exited')
    hidden(f.stderrTail)
    hidden(f.message)
    // One that dies mid-turn, after a long tail
    const long = 'x'.repeat(4_000) + SECRET_TAIL
    const s = scripted(answersOpen)
    const o = overScripted(s)
    const c = await bounded(o.opening)
    const turn = c.prompt('go')
    s.die({ exitCode: 3, stderrTail: long })
    const g = await failureOf(turn)
    hidden(g.stderrTail)
    hidden(g.message)
    expect(o.ends).toHaveLength(1)
    hidden(o.ends[0].stderrTail)
    hidden((await bounded(c.exited)).stderrTail)
  })

  it('an exit mid-session kills the process tree too, once', async () => {
    const s = scripted(answersOpen)
    const o = overScripted(s)
    const c = await bounded(o.opening)
    const turn = c.prompt('go')
    s.die({ exitCode: 3 })
    expect((await failureOf(turn)).kind).toBe('exited')
    // What the agent started may outlive it (a process group): the tree is ended as the agent exits
    expect(s.kills()).toBe(1)
    c.dispose()
    expect(s.kills()).toBe(1)
    expect(o.ends).toEqual([{ kind: 'exited', exitCode: 3 }])
  })

  it('nothing is delivered or asked after a violation or a dispose', async () => {
    const ask = (id: string) => ({ id, method: 'session/request_permission', params: { sessionId: 'p1', toolCall: TOOL, options: OPTIONS } })
    const update = { method: 'session/update', params: { sessionId: 'p1', update: text('late') } }
    const broken = scripted(answersOpen)
    const b = overScripted(broken)
    const c = await bounded(b.opening)
    broken.emit('x'.repeat(JSONRPC_LINE_MAX_CHARS + 1))
    broken.emit(update)
    broken.emit(ask('after-violation'))
    const disposed = scripted(answersOpen)
    const d = overScripted(disposed)
    const e = await bounded(d.opening)
    e.dispose()
    disposed.emit(update)
    disposed.emit(ask('after-dispose'))
    for (const [s, o, id] of [[broken, b, 'after-violation'], [disposed, d, 'after-dispose']] as const) {
      await until(() => (s.written.some((w) => w.id === id) ? true : undefined))
      expect(o.updates).toEqual([])
      expect(o.asked).toEqual([])
      expect(s.written.find((w) => w.id === id)?.result).toEqual({ outcome: { outcome: 'cancelled' } })
      expect(o.logs.some((l) => l.includes('after the connection ended'))).toBe(true)
    }
    expect(c.hasExited()).toBe(true)
  })

  it('cancel with no turn running answers an open permission cancelled', async () => {
    const s = scripted(answersOpen)
    const o = overScripted(s)
    const c = await bounded(o.opening)
    s.emit({ id: 'between', method: 'session/request_permission', params: { sessionId: 'p1', toolCall: TOOL, options: OPTIONS } })
    await until(() => (o.asked.length > 0 ? true : undefined))
    expect(await bounded(c.cancel())).toBe('confirmed')
    await until(() => (s.written.some((w) => w.id === 'between') ? true : undefined))
    expect(s.written.find((w) => w.id === 'between')?.result).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  const askOf = (id: string) => ({ id, method: 'session/request_permission', params: { sessionId: 'p-old', toolCall: TOOL, options: OPTIONS } })
  const updateOf = (u: Record<string, unknown>) => ({ method: 'session/update', params: { sessionId: 'p-old', update: u } })

  it('a load replay past 256 updates arrives whole and replaying; what follows the load answer in the same read is live', async () => {
    const REPLAYED = 300
    const s = scripted((m) => {
      if (m.method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      if (m.method === 'session/load') {
        // All in one read: the history with a permission asked inside it, the answer, then live lines
        setImmediate(() => {
          for (let i = 0; i < REPLAYED; i++) {
            s.emit(updateOf(text(`h${i}`)))
            if (i === 100) s.emit(askOf('during-load'))
          }
          s.emit({ id: m.id, result: { configOptions: [MODEL] } })
          s.emit(updateOf({ sessionUpdate: 'config_option_update', configOptions: [{ ...MODEL, currentValue: 'b' }] }))
          s.emit(updateOf(text('live')))
          s.emit(askOf('after-load'))
        })
      }
      return undefined
    })
    const o = overScripted(s, { open: LOAD })
    const c = await bounded(o.opening)
    expect(o.updates.slice(0, REPLAYED).map(textOf)).toEqual(Array.from({ length: REPLAYED }, (_, i) => `h${i}`))
    expect(o.updates.slice(0, REPLAYED).every((u) => u.replaying)).toBe(true)
    expect(o.updates.slice(REPLAYED).map((u) => [u.update.sessionUpdate, u.replaying])).toEqual([
      ['config_option_update', false],
      ['agent_message_chunk', false]
    ])
    expect(o.logs.filter((l) => l.startsWith('dropped'))).toEqual([])
    // The live update came after the answer, so it wins over the answer's own options
    expect(c.configOptions().map((x) => x.currentValue)).toEqual(['b'])
    // Asked inside the replay: answered cancelled, nobody asked. Asked after the answer: live, asked
    await until(() => (s.written.some((w) => w.id === 'during-load') ? true : undefined))
    expect(s.written.find((w) => w.id === 'during-load')?.result).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(o.asked.map((a) => a.requestKey)).toEqual(['after-load'])
  })

  it('a permission asked while session/resume is in flight is answered cancelled too', async () => {
    const s = scripted((m) => {
      if (m.method === 'initialize') return { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }
      if (m.method === 'session/resume')
        setImmediate(() => {
          s.emit(askOf('during-resume'))
          s.emit({ id: m.id, result: {} })
        })
      return undefined
    })
    const o = overScripted(s, { open: RESUME })
    await bounded(o.opening)
    await until(() => (s.written.some((w) => w.id === 'during-resume') ? true : undefined))
    expect(s.written.find((w) => w.id === 'during-resume')?.result).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(o.asked).toEqual([])
  })

  it('-32000 answering session/load or session/resume is sign-in with the agent text', async () => {
    for (const open of [LOAD, RESUME]) {
      const s = scripted((m) => {
        if (m.method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } }
        if (m.method.startsWith('session/')) setImmediate(() => s.emit({ id: m.id, error: { code: -32000, message: 'Authentication required' } }))
        return undefined
      })
      const f = await failureOf(overScripted(s, { open }).opening)
      expect([f.kind, f.message]).toEqual(['sign-in', 'Authentication required'])
      expect(s.kills()).toBe(1)
    }
  })
})

/** A process in memory that answers initialize and, unless `newHangs`, session/new; `endInput` ends it when `endsOnInput`. */
function stubProc(o: { newHangs?: boolean; endsOnInput?: boolean; turn?: Array<Record<string, unknown>>; promptError?: Record<string, unknown> }) {
  let onLine: (l: string) => void = () => {}
  let onExit: (e: { exitCode: number }) => void = () => {}
  const said = (m: Record<string, unknown>) => setTimeout(() => onLine(JSON.stringify({ jsonrpc: '2.0', ...m })), 0)
  const calls = { kills: 0, inputEnded: 0 }
  const proc: ProcLike & { endInput(): void } = {
    pid: 4242,
    onLine: (cb) => void (onLine = cb),
    onExit: (cb) => void (onExit = cb),
    write: (line) => {
      const m = JSON.parse(line) as { id?: number; method?: string }
      if (m.method === 'initialize') said({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      else if (m.method === 'session/new' && o.newHangs !== true) said({ id: m.id, result: { sessionId: 's1' } })
      else if (m.method === 'session/prompt') {
        for (const update of o.turn ?? []) said({ method: 'session/update', params: { sessionId: 's1', update } })
        said(o.promptError ? { id: m.id, error: o.promptError } : { id: m.id, result: { stopReason: 'end_turn' } })
      }
    },
    kill: () => {
      calls.kills++
      setTimeout(() => onExit({ exitCode: 1 }), 0)
    },
    endInput: () => {
      calls.inputEnded++
      if (o.endsOnInput === true) setTimeout(() => onExit({ exitCode: 0 }), 10)
    }
  }
  return { proc, calls }
}
const openOver = (proc: ProcLike, o: Partial<AcpConnectionOptions> = {}) =>
  openAcpConnection({ proc, cwd: dir, clientVersion: '9.9.9', open: { kind: 'new' }, log: () => {}, onUpdate: () => {}, onPermission: async () => ({ outcome: 'cancelled' }), ...o })

// Hermes (spec 2026-12-19 "대화"): a cold gateway takes about a minute to start, so its dialect sets how long an open waits
describe("a dialect's open limit", () => {
  const hermes = dialectOf('hermes')!
  it('waits as long as the dialect says, and the caller’s own limit goes over it', async () => {
    const t0 = Date.now()
    expect((await failureOf(openOver(stubProc({ newHangs: true }).proc, { dialect: { ...hermes, openMs: 50 } }))).kind).toBe('timeout')
    expect(Date.now() - t0).toBeLessThan(10_000)
    expect((await failureOf(openOver(stubProc({ newHangs: true }).proc, { dialect: { ...hermes, openMs: 600_000 }, timeouts: { openMs: 50 } }))).kind).toBe('timeout')
  })
})

// Hermes says nobody is signed in in a message of the turn, then fails the prompt with a bare -32603 (measured, out-noprov.txt)
describe("a sign-in said in the turn's own words", () => {
  const hermes = dialectOf('hermes')!
  const failing = { code: -32603, message: 'Internal error', data: { details: 'admitted_turn_failed' } }
  it('is a sign-in failure when the dialect knows the words, and the agent’s error when it does not', async () => {
    const noProvider = text("⚠️ Profile 'p2' has no model provider set. Provider selection is per profile: run `hermes -p p2 model`.\n\nYour request was not processed.")
    const c = await bounded(openOver(stubProc({ turn: [noProvider], promptError: failing }).proc, { dialect: hermes }))
    conns.push(c)
    expect((await failureOf(c.prompt('hi'))).kind).toBe('sign-in')
    const limit = text('custom rate-limited every one of 3 attempts. Provider said: HTTP 429: You have exceeded your usage limit.')
    const d = await bounded(openOver(stubProc({ turn: [limit], promptError: failing }).proc, { dialect: hermes }))
    conns.push(d)
    expect((await failureOf(d.prompt('hi'))).kind).toBe('agent-error')
  })
  it('is read in the turn that said it only', async () => {
    const noProvider = text("Profile 'p2' has no model provider set.")
    const c = await bounded(openOver(stubProc({ turn: [noProvider] }).proc, { dialect: hermes }))
    conns.push(c)
    await bounded(c.prompt('hi'))
    // The next turn fails for another reason: the words of the turn before are not this one's
    const proc2 = stubProc({ turn: [], promptError: failing })
    const d = await bounded(openOver(proc2.proc, { dialect: hermes }))
    conns.push(d)
    expect((await failureOf(d.prompt('hi'))).kind).toBe('agent-error')
  })
})

// Hermes's gateway runs in the chat's process tree (measured 2026-12-19): a close that ends the tree ends it for every other
// Hermes window. Its dialect gives it time to end by itself once its input is closed
describe("a dialect's close grace", () => {
  const grace = { held: [], withheldCommands: [], closeGraceMs: 300 }
  it('closes the input and kills nothing when the agent ends in time', async () => {
    const s = stubProc({ endsOnInput: true })
    const c = await bounded(openOver(s.proc, { dialect: grace }))
    c.dispose()
    expect(await bounded(c.exited)).toMatchObject({ exitCode: 0 })
    await new Promise((r) => setTimeout(r, 500))
    expect(s.calls).toEqual({ kills: 0, inputEnded: 1 })
  })
  it('kills the tree when the agent is still there after the grace', async () => {
    const s = stubProc({ endsOnInput: false })
    const c = await bounded(openOver(s.proc, { dialect: grace }))
    c.dispose()
    expect(s.calls.kills).toBe(0)
    await until(() => (s.calls.kills === 1 ? true : undefined), 5_000)
    expect(s.calls.inputEnded).toBe(1)
  })
  it('kills the tree at once while a turn runs, so nothing the turn started runs on', async () => {
    const s = stubProc({ endsOnInput: true })
    const c = await bounded(openOver(s.proc, { dialect: grace }))
    // A turn with no answer: the stub answers a prompt only with a turn or an error given
    s.proc.write = ((w) => (line: string) => (JSON.parse(line).method === 'session/prompt' ? undefined : w(line)))(s.proc.write)
    void c.prompt('hi').catch(() => {})
    await new Promise((r) => setTimeout(r, 20))
    c.dispose()
    expect(s.calls).toEqual({ kills: 1, inputEnded: 0 })
  })
  it('kills at once with no grace, and a process that cannot close its input is killed as before', async () => {
    const s = stubProc({ endsOnInput: true })
    const c = await bounded(openOver(s.proc, { dialect: { held: [], withheldCommands: [] } }))
    c.dispose()
    expect(s.calls).toEqual({ kills: 1, inputEnded: 0 })
    const t = stubProc({ endsOnInput: true })
    const { endInput: _drop, ...noInput } = t.proc
    const d = await bounded(openOver(noInput, { dialect: grace }))
    d.dispose()
    expect(t.calls).toEqual({ kills: 1, inputEnded: 0 })
  })
})
