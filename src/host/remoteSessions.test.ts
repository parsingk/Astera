// What a controller does with a Runtime's sessions (remote runtime design Phase 9a, C2 N13, N17): read their facts,
// write raw input, resize without fighting a local viewer, stop them, and answer a chat's approval or question; each
// through the Host's own command entry, behind the controller gate.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { createHostOrch } from './orch'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry, type RegistryProc } from './procRegistry'
import { registrySessions } from './sessions'
import { createRemoteSessions } from './remoteSessions'
import { emptyState } from '../core/orchestration/state'
import type { HostSession } from '../core/orchestration/command'
import type { ControllerPrincipal, OrchCaller } from '../core/host/orchProtocol'
import { UNSAID_CLI_NOTE } from '../core/host/controllerGate'
import type { Account } from '../core/types'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { createAgentTerminals } from './agentTerminals'
import type { LaunchGate } from '../core/agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

const NOW = '2026-10-08T00:00:00.000Z'
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-sessions-'))
  await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(emptyState()), 'utf8')
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

const fakePty = () => {
  const p = {
    pid: 1,
    sent: [] as string[],
    sizes: [] as Array<[number, number]>,
    killed: false,
    onData: () => {},
    onExit: (cb: (e: { exitCode: number }) => void) => void (p.exitIt = cb),
    exitIt: (_e: { exitCode: number }) => {},
    write: (d: string) => void p.sent.push(d),
    resize: (c: number, r: number) => void p.sizes.push([c, r]),
    kill: () => void ((p.killed = true), p.exitIt({ exitCode: 0 })),
    pause: () => {},
    resume: () => {}
  }
  return p
}
const fakeProc = (): RegistryProc => ({ pid: 2, onData: () => {}, onExit: () => {}, write: () => {}, kill: () => {} }) as unknown as RegistryProc

const accounts: Account[] = [{ id: 'acc1', label: 'Work', configDir: 'D:/acc1', color: '#000', createdAt: NOW, provider: 'claude' }]

type Turn = { alive: boolean; state: 'working' | 'waiting' | 'unknown'; prompt: 'permission' | 'question' | null }
/** Who a controller is (remote governance design §7.2); the rig's default is the app's remote view, a person. */
type Who = Pick<ControllerPrincipal, 'kind' | 'surface'>
const PERSON: Who = { kind: 'person', surface: 'desktop' }

/** What a chat answers of its model. */
const SAID = { model: 'opus', effort: 'high', models: [{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high'] }, { id: 'haiku', name: 'Haiku 4.5' }] }
const rig = async (o: { held?: boolean | null; transcript?: string; hostWrites?: boolean; app?: boolean; turn?: Turn; appSays?: unknown; answering?: () => Promise<void>; stopping?: () => Promise<{ outcome: 'confirmed' | 'not-running' }>; picking?: (model: string) => Promise<void> } = {}) => {
  const pty = fakePty()
  const ptys = new PtyRegistry({ spawn: () => pty as unknown as RegistryPty, log: () => {}, bootId: 'b' })
  const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
  ptys.open({ id: 'pty-1', file: 'claude', args: [], opts: { cwd: 'D:/repo', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 'ses-1', restore: { accountId: 'acc1', cwd: 'D:/repo', title: 'repo' } } })
  procs.open({ id: 'proc-1', file: 'claude', args: [], opts: { cwd: 'D:/repo', env: {} }, meta: { kind: 'chat', id: 'chat-1', restore: { accountId: 'acc1', cwd: 'D:/repo', title: 'chat' } } })
  const sessions = registrySessions({ ptys, procs, hookEventsDir: path.join(dir, 'hooks'), accounts: async () => accounts })
  const answered: unknown[] = []
  const killed: string[] = []
  const acts: unknown[] = []
  const logged: string[] = []
  const stopped: string[] = []
  const picked: unknown[] = []
  /** The chat's open card, offering two of the three decisions. */
  const card = { id: 'r1', kind: 'approval' as const, about: { tool: 'Bash' }, decisions: ['accept', 'decline'] }
  const remote = createRemoteSessions({
    ptys,
    procs,
    sessions: o.turn ? { ...sessions, sessionTurn: async () => o.turn! } : sessions,
    holdersOf: () => (o.held === null ? null : o.held ? [3] : []),
    hasApp: () => o.app === true,
    askApp: async (act: string, args: unknown[]) => (acts.push([act, args]), o.appSays ?? { answered: true }),
    log: (m) => void logged.push(m),
    statusLinePayload: async () => (o.transcript ? { transcript_path: o.transcript, session_id: 'x' } : null),
    accounts: async () => accounts,
    chats: {
      turnOf: () => null,
      requests: () => [card],
      chosenModelOf: () => null,
      subscribe: () => () => {},
      has: () => o.hostWrites !== false,
      isWriter: () => o.hostWrites !== false,
      kill: (id: string) => void killed.push(id),
      answerCard: async (id: string, req: string, answer: unknown) => {
        await o.answering?.()
        answered.push([id, req, answer])
      },
      interrupt: async (id: string) => (stopped.push(id), (await o.stopping?.()) ?? { outcome: 'confirmed' }),
      models: async () => SAID,
      pickModel: async (id: string, model: string, effort: string | null) => (await o.picking?.(model), picked.push([id, model, effort]), { ...SAID, model, effort })
    } as never
  })
  const orch = createHostOrch({
    profileDir: dir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => 1,
    aliveSessionIds: () => new Set(['ses-1']),
    act: async () => ({}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    sessions: { ...sessions, sendChat: async () => {}, serial: (_id, run) => run() },
    remoteSessions: remote
  })
  const as = (permission: 'read-only' | 'full-control', clientId = 'c1', who: Who = PERSON): OrchCaller =>
    ({ role: 'controller', principal: { clientId, name: 'laptop', permission, ...who }, toOthers: () => {} }) as OrchCaller
  const ask = (cmd: string, args: Record<string, unknown>, permission: 'read-only' | 'full-control' = 'full-control', request?: string, clientId?: string, who?: Who) =>
    orch.call({ cmd, args, sessionId: '', from: as(permission, clientId, who), ...(request ? { request } : {}) })
  const row = async (id: string) => (await sessions.listSessions()).find((s) => s.id === id)
  return { pty, ptys, ask, answered, killed, stopped, picked, acts, remote, logged, row }
}

describe('remote sessions through the Host (Phase 9a)', () => {
  it('sessions-facts answers a read-only controller with the facts and their sources', async () => {
    const h = await rig()
    const r = await h.ask('sessions-facts', { id: 'ses-1' }, 'read-only')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: 'ses-1', alive: true, status: 'unknown', sources: { status: 'hooks', usage: 'statusline' } })
    expect((await h.ask('sessions-facts', { id: 'nope' }, 'read-only')).status).toBe(404)
  })

  it('sessions-input writes raw bytes to the live pty, as a person', async () => {
    const h = await rig()
    const r = await h.ask('sessions-input', { id: 'ses-1', data: 'ls\r' })
    expect(r).toMatchObject({ status: 200 })
    expect(h.pty.sent).toEqual(['ls\r'])
    expect(h.ptys.lastPersonWrite('pty-1')).not.toBeNull()
  })

  it('a retried input with the same request id is replayed, not typed twice', async () => {
    const h = await rig()
    await h.ask('sessions-input', { id: 'ses-1', data: 'x' }, 'full-control', 'req-1')
    const again = await h.ask('sessions-input', { id: 'ses-1', data: 'x' }, 'full-control', 'req-1')
    expect(again).toMatchObject({ status: 200, replayed: true })
    expect(h.pty.sent).toEqual(['x'])
  })

  it('a read-only controller cannot input, resize, stop or answer', async () => {
    const h = await rig()
    for (const [cmd, args] of [
      ['sessions-input', { id: 'ses-1', data: 'x' }],
      ['sessions-resize', { id: 'ses-1', cols: 100, rows: 30 }],
      ['sessions-stop', { id: 'ses-1' }],
      ['sessions-answer', { id: 'ses-1', request: 'r1', answer: { kind: 'approval', decision: 'accept' } }]
    ] as const)
      expect((await h.ask(cmd, args, 'read-only')).status, cmd).toBe(403)
    expect(h.pty.sent).toEqual([])
  })

  it('a resize is applied with no local viewer, and not while a local app holds the pty (N17)', async () => {
    const free = await rig()
    expect(await free.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ status: 200, body: { applied: true } })
    expect(free.pty.sizes).toEqual([[100, 30]])
    const held = await rig({ held: true })
    expect(await held.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ status: 200, body: { applied: false, reason: 'held' } })
    expect(held.pty.sizes).toEqual([])
  })

  // The size follows the side that typed last (registry `sizeOwner`): a controller refused while the Runtime's app holds
  // the pty takes it by typing, with the size it asked for; its terminal answering a query takes nothing.
  it('a controller refused the size while a local app holds the pty takes it by typing', async () => {
    const h = await rig({ held: true })
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ body: { applied: false, reason: 'held' } })
    await h.ask('sessions-input', { id: 'ses-1', data: '\x1b[I' })
    expect(h.pty.sizes).toEqual([])
    await h.ask('sessions-input', { id: 'ses-1', data: 'x' })
    expect(h.pty.sizes).toEqual([[100, 30]])
    expect(h.ptys.ownerOf('pty-1')).toBe('controller:c1')
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 110, rows: 32 })).toMatchObject({ body: { applied: true } })
    expect(h.pty.sizes).toEqual([[100, 30], [110, 32]])
  })

  // Final review M6, M7: the answer says who has the size (this Runtime's own app, or another controller), and that the
  // Runtime gives the size to whoever types (an older Runtime does not, and its answer carries no `latest`).
  it('a refused resize says whether the Runtime or another controller has the size, and that typing takes it', async () => {
    const h = await rig({ held: true })
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ body: { applied: false, reason: 'held', latest: true } })
    await h.ask('sessions-resize', { id: 'ses-1', cols: 120, rows: 40 }, 'full-control', undefined, 'c2')
    await h.ask('sessions-input', { id: 'ses-1', data: 'x' }, 'full-control', undefined, 'c2')
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ body: { applied: false, reason: 'other', latest: true } })
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 121, rows: 40 }, 'full-control', undefined, 'c2')).toMatchObject({ body: { applied: true, latest: true } })
  })

  // Final review M4: a caller that is not a controller has no side of its own: its input takes no size, and its resize
  // acts for this machine.
  it('a caller with no controller side takes no size by typing', async () => {
    const h = await rig()
    await h.remote.change('sessions-resize', { id: 'ses-1', cols: 90, rows: 20 }, () => {})
    expect(h.ptys.ownerOf('pty-1')).toBeNull()
    await h.remote.change('sessions-input', { id: 'ses-1', data: 'x' }, () => {})
    expect(h.ptys.ownerOf('pty-1')).toBeNull()
    expect(h.pty.sizes).toEqual([[90, 20]])
  })

  it('sessions-stop ends the session; input to an ended one is 409', async () => {
    const h = await rig()
    expect(await h.ask('sessions-stop', { id: 'ses-1' })).toMatchObject({ status: 200, body: { stopped: true } })
    expect(h.pty.killed).toBe(true)
    expect((await h.ask('sessions-input', { id: 'ses-1', data: 'x' })).status).toBe(409)
    expect((await h.ask('sessions-stop', { id: 'ses-1' })).status).toBe(409)
  })

  it('input is bounded, and a bad request is 400', async () => {
    const h = await rig()
    expect((await h.ask('sessions-input', { id: 'ses-1', data: 'x'.repeat(64 * 1024 + 1) })).status).toBe(400)
    expect((await h.ask('sessions-input', { id: 'ses-1' })).status).toBe(400)
    expect((await h.ask('sessions-resize', { id: 'ses-1', cols: 0, rows: 30 })).status).toBe(400)
    expect((await h.ask('sessions-input', { id: 'nope', data: 'x' })).status).toBe(404)
  })

  it('sessions-answer passes an approval the card offers to the chat the Host writes', async () => {
    const h = await rig()
    const answer = { kind: 'approval', decision: 'accept' }
    expect(await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 200 })
    expect(h.answered).toEqual([['chat-1', 'r1', answer]])
  })

  // Phase 9a review I2: the Runtime's own app holding the chat is the normal case; the answer goes to it, as Slack's does.
  it('a chat the app on that machine writes is answered through the app; with no app it is 503', async () => {
    const withApp = await rig({ hostWrites: false, app: true })
    const answer = { kind: 'approval', decision: 'decline' }
    expect(await withApp.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 200 })
    expect(withApp.acts).toEqual([['slackChatAnswer', ['chat-1', 'r1', answer]]])
    expect(withApp.answered).toEqual([])
    const none = await rig({ hostWrites: false, app: false })
    // Said as busy, for it can be asked again
    expect(await none.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 503, body: { code: 'BUSY' } })
  })

  // Codex counts its requests from 0 in each process: after the session went on in another, `0` is another request
  it('an answer to a request of an earlier process of the session is to none that is open', async () => {
    const h = await rig()
    const answer = { kind: 'approval', decision: 'accept' }
    expect(await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer, proc: 'an earlier one' })).toMatchObject({ status: 409, body: { reason: 'not-open' } })
    expect(h.answered).toEqual([])
    const facts = await h.ask('sessions-facts', { id: 'chat-1' })
    expect(await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer, proc: (facts.body as { proc: string }).proc })).toMatchObject({ status: 200 })
  })

  // Remote verification design F4: a card is found closed in three places, and each says so by the word the app knows
  it('sessions-answer says `not-open` of a card that is closed, wherever that shows', async () => {
    const answer = { kind: 'approval', decision: 'accept' }
    const unknown = await rig()
    expect(await unknown.ask('sessions-answer', { id: 'chat-1', request: 'r9', answer })).toMatchObject({ status: 409, body: { reason: 'not-open' } })
    const meanwhile = await rig({ answering: async () => Promise.reject(new Error('no open request: r1 (answered already)')) })
    expect(await meanwhile.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 409, body: { reason: 'not-open' } })
    const there = await rig({ hostWrites: false, app: true, appSays: { answered: false, reason: 'not-open' } })
    expect(await there.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 409, body: { reason: 'not-open' } })
    // What could not be answered for another reason is not called closed
    const failed = await rig({ answering: async () => Promise.reject(new Error('the pipe is gone')) })
    expect(await failed.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer })).toMatchObject({ status: 409, body: { reason: 'not-held' } })
  })

  it('the log says which computer answered, what, and what was refused, and no word of a question’s answer', async () => {
    const h = await rig()
    await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer: { kind: 'approval', decision: 'accept' } })
    await h.ask('sessions-answer', { id: 'chat-1', request: 'r9', answer: { kind: 'approval', decision: 'decline', message: 'my own words' } })
    await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer: { kind: 'question', answers: [{ picks: [], other: 'my own words' }] } })
    expect(h.logged).toEqual([
      'answer to "r1" of session "chat-1" by laptop: approval accept',
      'answer to "r9" of session "chat-1" by laptop: approval decline, refused: not-open',
      'answer to "r1" of session "chat-1" by laptop: question, refused: 400'
    ])
    // Asked again with the same request id it is the same answer, and one line
    const again = { id: 'chat-1', request: 'r1', answer: { kind: 'approval', decision: 'accept' } }
    await h.ask('sessions-answer', again, 'full-control', 'req-1')
    await h.ask('sessions-answer', again, 'full-control', 'req-1')
    expect(h.logged).toHaveLength(4)
  })

  // Phase 9a review M4: the answer is checked against the card, the session against the Runtime's.
  it('sessions-answer refuses an unknown session, a decision the card does not offer, a malformed answer, a long message', async () => {
    const h = await rig()
    expect((await h.ask('sessions-answer', { id: 'nope', request: 'r1', answer: { kind: 'approval', decision: 'accept' } })).status).toBe(404)
    expect((await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer: { kind: 'approval', decision: 'acceptForSession' } })).status).toBe(400)
    expect((await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer: { kind: 'question', answers: [7] } })).status).toBe(400)
    expect((await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer: { kind: 'approval', decision: 'decline', message: 'm'.repeat(5000) } })).status).toBe(400)
    expect(h.answered).toEqual([])
  })

  // Remote governance design §7.3: answering a permission request is for a person (chats-answer's rule), so an agent
  // controller, and one that did not say what it is, is refused; a CLI that did not say is told to update Astera there.
  it('sessions-answer refuses an agent controller and an unsaid one', async () => {
    const h = await rig()
    const answer = { kind: 'approval', decision: 'accept' }
    const ask = (who: Who) => h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer }, 'full-control', undefined, undefined, who)
    const error = (r: { body: unknown }): string => (r.body as { error: string }).error
    const agent = await ask({ kind: 'agent', surface: 'mcp' })
    expect(agent.status).toBe(403)
    expect(error(agent)).toMatch(/^chats answer is for a person: .*an agent on another computer/)
    expect(error(agent)).not.toContain(UNSAID_CLI_NOTE)
    const unsaid = await ask({ kind: 'unsaid', surface: 'cli' })
    expect(unsaid.status).toBe(403)
    expect(error(unsaid).endsWith(UNSAID_CLI_NOTE)).toBe(true)
    // A client that named no surface is no older Astera CLI: refused without the note
    const third = await ask({})
    expect(third.status).toBe(403)
    expect(error(third)).not.toContain(UNSAID_CLI_NOTE)
    expect(h.answered).toEqual([])
  })

  it('sessions-answer still answers a person controller', async () => {
    const h = await rig()
    const answer = { kind: 'approval', decision: 'accept' }
    for (const who of [PERSON, { kind: 'person', surface: 'cli' }] as Who[])
      expect(await h.ask('sessions-answer', { id: 'chat-1', request: 'r1', answer }, 'full-control', undefined, undefined, who)).toMatchObject({ status: 200 })
    expect(h.answered).toHaveLength(2)
  })

  // Remote governance design §7.3: sessions-send's prompt rule, for raw input: text an agent types into a terminal that
  // holds a permission prompt or a question answers it
  it('sessions-input into a terminal waiting on a prompt is refused to an agent controller, and typed for a person one', async () => {
    for (const prompt of ['permission', 'question'] as const) {
      const h = await rig({ turn: { alive: true, state: 'waiting', prompt } })
      const refused = await h.ask('sessions-input', { id: 'ses-1', data: '1' }, 'full-control', undefined, undefined, { kind: 'agent', surface: 'cli' })
      expect(refused.status, prompt).toBe(409)
      expect((refused.body as { error: string }).error, prompt).toContain('an agent on another computer')
      const unsaid = await h.ask('sessions-input', { id: 'ses-1', data: '1' }, 'full-control', undefined, undefined, { kind: 'unsaid', surface: 'cli' })
      expect((unsaid.body as { error: string }).error.endsWith(UNSAID_CLI_NOTE), prompt).toBe(true)
      expect(h.pty.sent, prompt).toEqual([])
      expect((await h.ask('sessions-input', { id: 'ses-1', data: '1' })).status, prompt).toBe(200)
      expect(h.pty.sent, prompt).toEqual(['1'])
    }
  })

  // Controller ruling R6-1: an agent's input is not a person's, as an agent's sessions send is not (command.ts `by`). The
  // person-write mark feeds token accounting (`submittedBetween`) and a finished Run coordinator's grace period
  // (`lastPersonInputAt`); the size still follows the side that typed.
  it("an agent controller's input sets no person-write mark and no person submission; a person controller's sets both", async () => {
    for (const who of [{ kind: 'agent', surface: 'mcp' }, { kind: 'unsaid', surface: 'cli' }, {}] as Who[]) {
      // A local app holds the pty, so the controller's size waits until it types
      const h = await rig({ held: true })
      expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 }, 'full-control', undefined, undefined, who)).toMatchObject({ body: { applied: false } })
      expect((await h.ask('sessions-input', { id: 'ses-1', data: 'go\r' }, 'full-control', undefined, undefined, who)).status).toBe(200)
      expect(h.pty.sent, JSON.stringify(who)).toEqual(['go\r'])
      expect(h.ptys.lastPersonWrite('pty-1'), JSON.stringify(who)).toBeNull()
      expect(h.ptys.personSubmittedBetween('pty-1', 0, Date.now() + 1000), JSON.stringify(who)).toBe(false)
      expect(h.ptys.submittedBetween('pty-1', 0, Date.now() + 1000), JSON.stringify(who)).toBe('host')
      expect(h.ptys.ownerOf('pty-1'), JSON.stringify(who)).toBe('controller:c1')
      expect(h.pty.sizes, JSON.stringify(who)).toEqual([[100, 30]])
    }
    const h = await rig()
    expect((await h.ask('sessions-input', { id: 'ses-1', data: 'go\r' })).status).toBe(200)
    expect(h.ptys.lastPersonWrite('pty-1')).not.toBeNull()
    expect(h.ptys.personSubmittedBetween('pty-1', 0, Date.now() + 1000)).toBe(true)
  })

  it('sessions-input to a terminal not at a prompt is typed for either', async () => {
    for (const turn of [
      { alive: true, state: 'waiting', prompt: null },
      { alive: true, state: 'working', prompt: null },
      { alive: true, state: 'unknown', prompt: null }
    ] as Turn[]) {
      const h = await rig({ turn })
      expect((await h.ask('sessions-input', { id: 'ses-1', data: 'a' }, 'full-control', undefined, undefined, { kind: 'agent', surface: 'mcp' })).status).toBe(200)
      expect((await h.ask('sessions-input', { id: 'ses-1', data: 'b' })).status).toBe(200)
      expect(h.pty.sent, JSON.stringify(turn)).toEqual(['a', 'b'])
    }
  })

  // Phase 9a review I3: a chat the app holds is stopped there; the Host does not claim it stopped it.
  it('sessions-stop of a chat the Host holds ends it; of one the app holds is 409 and leaves no receipt', async () => {
    const held = await rig()
    expect(await held.ask('sessions-stop', { id: 'chat-1' })).toMatchObject({ status: 200, body: { stopped: true } })
    expect(held.killed).toEqual(['chat-1'])
    const app = await rig({ hostWrites: false, app: true })
    expect((await app.ask('sessions-stop', { id: 'chat-1' }, 'full-control', 'req-s')).status).toBe(409)
    expect((await app.ask('sessions-stop', { id: 'chat-1' }, 'full-control', 'req-s')).replayed).toBeUndefined()
    expect(app.killed).toEqual([])
  })

  // Phase 9a review M1: when the Host cannot tell whether a local app holds the pty, the resize is not applied.
  // Mobile M3b design §4.2: the turn of a chat, in the words an ACP session's cancel answers with
  it('sessions-cancel stops the turn of a chat the Host writes', async () => {
    const h = await rig()
    expect(await h.ask('sessions-cancel', { id: 'chat-1' })).toMatchObject({ status: 200, body: { outcome: 'confirmed' } })
    expect(h.stopped).toEqual(['chat-1'])
    expect(h.acts).toEqual([])
  })
  it('sessions-cancel of a chat the app on that machine writes is asked of the app; with no app it is 503', async () => {
    const withApp = await rig({ hostWrites: false, app: true, appSays: { outcome: 'confirmed' } })
    expect(await withApp.ask('sessions-cancel', { id: 'chat-1' })).toMatchObject({ status: 200, body: { outcome: 'confirmed' } })
    expect(withApp.acts).toEqual([['chatInterrupt', ['chat-1']]])
    expect(withApp.stopped).toEqual([])
    const none = await rig({ hostWrites: false, app: false })
    expect(await none.ask('sessions-cancel', { id: 'chat-1' })).toMatchObject({ status: 503, body: { code: 'BUSY' } })
    // An app from before this one does not know the act, and one that could not stop it says why
    const older = await rig({ hostWrites: false, app: true, appSays: { reason: 'the pipe is gone' } })
    const r = await older.ask('sessions-cancel', { id: 'chat-1' })
    expect([r.status, (r.body as { error: string }).error]).toEqual([409, expect.stringContaining('the pipe is gone')])
  })
  it('sessions-cancel of a chat with no turn is not-running, wherever it is held, and leaves no receipt mark', async () => {
    let marks = 0
    const marked = (): void => void marks++
    const here = await rig({ stopping: async () => ({ outcome: 'not-running' }) })
    expect(await here.remote.change('sessions-cancel', { id: 'chat-1' }, marked)).toEqual({ status: 200, body: { outcome: 'not-running' } })
    const there = await rig({ hostWrites: false, app: true, appSays: { outcome: 'not-running' } })
    expect(await there.remote.change('sessions-cancel', { id: 'chat-1' }, marked)).toEqual({ status: 200, body: { outcome: 'not-running' } })
    expect(marks).toBe(0)
    await (await rig()).remote.change('sessions-cancel', { id: 'chat-1' }, marked)
    expect(marks).toBe(1)
  })
  it('a chat whose turn could not be stopped is 409 with the reason', async () => {
    const h = await rig({ stopping: async () => Promise.reject(new Error('the CLI did not answer')) })
    const r = await h.ask('sessions-cancel', { id: 'chat-1' })
    expect([r.status, (r.body as { error: string }).error]).toEqual([409, 'the CLI did not answer'])
  })
  it('sessions-cancel of a terminal is refused as before, and an agent stops no turn of a chat', async () => {
    const h = await rig()
    expect((await h.ask('sessions-cancel', { id: 'ses-1' })).status).toBe(400)
    expect((await h.ask('sessions-cancel', { id: 'chat-1' }, 'read-only')).status).toBe(403)
    const agent = await h.ask('sessions-cancel', { id: 'chat-1' }, 'full-control', undefined, undefined, { kind: 'agent', surface: 'mcp' })
    expect(agent.status).toBe(403)
    expect(h.stopped).toEqual([])
  })

  // Mobile model design: read and picked by whoever writes the chat, in the order an answer is
  const AGENT: Who = { kind: 'agent', surface: 'mcp' }
  const models = (h: Awaited<ReturnType<typeof rig>>, id = 'chat-1') => h.remote.read('sessions-models', { id })!
  const pick = (h: Awaited<ReturnType<typeof rig>>, args: Record<string, unknown> = {}, marked: () => void = () => {}) =>
    h.remote.change('sessions-model', { id: 'chat-1', model: 'haiku', ...args }, marked)!
  it('whoever writes the chat is asked for its models: the Host, or the app on that machine', async () => {
    const here = await rig()
    expect(await models(here)).toEqual({ status: 200, body: SAID })
    let marks = 0
    expect(await pick(here, { model: 'opus', effort: 'low' }, () => void marks++)).toEqual({ status: 200, body: { ...SAID, effort: 'low' } })
    expect([here.picked, marks, here.acts]).toEqual([[['chat-1', 'opus', 'low']], 1, []])
    const there = await rig({ hostWrites: false, app: true, appSays: SAID })
    expect(await models(there)).toEqual({ status: 200, body: SAID })
    expect(await pick(there, {}, () => void marks++)).toEqual({ status: 200, body: SAID })
    expect(there.acts).toEqual([['chatModels', ['chat-1']], ['chatSetModel', ['chat-1', 'haiku', null]]])
    expect([there.picked, marks]).toEqual([[], 2])
  })
  it('with nobody who writes it now, both are 503', async () => {
    const h = await rig({ hostWrites: false, app: false })
    expect(await models(h)).toMatchObject({ status: 503, body: { code: 'BUSY' } })
    expect(await pick(h)).toMatchObject({ status: 503, body: { code: 'BUSY' } })
  })
  it('a model that is not on its list is 400, and a refusal of its own is 409 with the reason; neither leaves a mark', async () => {
    let marks = 0
    const marked = (): void => void marks++
    const unlisted = await rig({ picking: async () => Promise.reject(new RangeError('not on its list')) })
    expect(await pick(unlisted, {}, marked)).toEqual({ status: 400, body: { error: 'not on its list' } })
    const refused = await rig({ picking: async () => Promise.reject(new Error('no access')) })
    expect(await pick(refused, {}, marked)).toEqual({ status: 409, body: { error: 'no access' } })
    const there = await rig({ hostWrites: false, app: true, appSays: { reason: 'not on its list', unlisted: true } })
    expect((await pick(there, {}, marked)).status).toBe(400)
    const older = await rig({ hostWrites: false, app: true, appSays: { reason: 'no such act' } })
    expect([(await pick(older, {}, marked)).status, (await models(older)).status]).toEqual([409, 409])
    expect(marks).toBe(0)
  })
  it('a pick names a model, and an effort only as text', async () => {
    const h = await rig()
    for (const args of [{ model: undefined }, { model: '' }, { model: 7 }, { effort: 7 }, { effort: '' }]) expect((await pick(h, args)).status, JSON.stringify(args)).toBe(400)
    expect(h.picked).toEqual([])
  })
  it('a terminal’s model is read with its facts and changed on its own screen', async () => {
    const h = await rig()
    expect((await models(h, 'ses-1')).status).toBe(400)
    expect((await pick(h, { id: 'ses-1' })).status).toBe(400)
    expect((await models(h, 'nobody')).status).toBe(404)
    expect((await pick(h, { id: 'nobody' })).status).toBe(404)
  })
  it('an agent changes no model of a person’s chat', async () => {
    const h = await rig()
    const by = { clientId: 'c1', name: 'laptop', permission: 'full-control', ...AGENT } as ControllerPrincipal
    expect((await h.remote.change('sessions-model', { id: 'chat-1', model: 'haiku' }, () => {}, undefined, by))!.status).toBe(403)
    expect(h.picked).toEqual([])
  })

  it('a resize when the Host cannot say who holds the pty is not applied', async () => {
    const h = await rig({ held: null })
    expect(await h.ask('sessions-resize', { id: 'ses-1', cols: 100, rows: 30 })).toMatchObject({ status: 200, body: { applied: false, reason: 'unknown' } })
    expect(h.pty.sizes).toEqual([])
  })

  // Task 3: a bounded, paged conversation read, in the page shape the app's conversation view takes.
  it('sessions-conversation pages a transcript newest first, each turn once and in order', async () => {
    const file = path.join(dir, 'transcript.jsonl')
    const lines: string[] = []
    for (let i = 0; i < 400; i++) {
      lines.push(JSON.stringify({ type: 'user', uuid: `u${i}`, timestamp: NOW, message: { role: 'user', content: `question ${i} ${'q'.repeat(600)}` } }))
      lines.push(JSON.stringify({ type: 'assistant', uuid: `a${i}`, timestamp: NOW, message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] } }))
    }
    await fs.writeFile(file, lines.join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8')
    const h = await rig({ transcript: file })
    const pages: Array<{ turns: Array<{ id: string }>; from: number; more: boolean }> = []
    let page = (await h.ask('sessions-conversation', { id: 'ses-1' }, 'read-only')).body as (typeof pages)[number]
    pages.push(page)
    while (page.more) {
      page = (await h.ask('sessions-conversation', { id: 'ses-1', before: page.from }, 'read-only')).body as (typeof pages)[number]
      pages.push(page)
    }
    expect(pages.length).toBeGreaterThan(1)
    const ids = pages.reverse().flatMap((p) => p.turns.map((t) => t.id))
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(800)
  })
  it('a session with no conversation source reads as empty; an unknown id is 404', async () => {
    const h = await rig()
    // Phase 9a review M7: not readable yet says so, apart from an empty conversation.
    expect(await h.ask('sessions-conversation', { id: 'ses-1' }, 'read-only')).toEqual({ status: 200, body: { turns: [], from: 0, more: false, available: false } })
    expect((await h.ask('sessions-conversation', { id: 'nope' }, 'read-only')).status).toBe(404)
  })
})

// What a phone's list says of a session (Mobile M3a design §4)
describe('the last thing said in a session', () => {
  const line = (type: string, text: string): string => JSON.stringify({ type, uuid: `${type}-${text}`, timestamp: NOW, message: { role: type, content: [{ type: 'text', text }] } }) + String.fromCharCode(10)
  const row = async (h: Awaited<ReturnType<typeof rig>>, id: string): Promise<HostSession> => (await h.row(id))!

  it('is one line of its conversation, read again only when the file changed', async () => {
    const file = path.join(dir, 'transcript.jsonl')
    await fs.writeFile(file, line('user', 'fix it') + line('assistant', '## Done\n\n- **All** 14 tests pass'), 'utf8')
    await fs.utimes(file, new Date(NOW), new Date(NOW))
    const h = await rig({ transcript: file })
    const s = await row(h, 'ses-1')
    expect(await h.remote.glance(s)).toEqual({ last: 'Done All 14 tests pass', lastAt: NOW })
    const { size } = await fs.stat(file)
    await fs.writeFile(file, 'x'.repeat(size), 'utf8')
    await fs.utimes(file, new Date(NOW), new Date(NOW))
    expect(await h.remote.glance(s)).toEqual({ last: 'Done All 14 tests pass', lastAt: NOW })
    const later = '2026-10-08T00:10:00.000Z'
    await fs.writeFile(file, line('user', 'thanks'), 'utf8')
    await fs.utimes(file, new Date(later), new Date(later))
    expect(await h.remote.glance(s)).toEqual({ last: 'thanks', lastAt: later })
  })

  it('is kept while its file ends in work alone, but not for the next conversation in the same terminal', async () => {
    const o = { transcript: path.join(dir, 'first.jsonl') }
    const h = await rig(o)
    const s = await row(h, 'ses-1')
    const now = new Date(NOW)
    const write = async (file: string, text: string): Promise<void> => {
      await fs.writeFile(file, text, 'utf8')
      await fs.utimes(file, now, now)
    }
    await write(o.transcript, line('assistant', 'the first one'))
    expect(await h.remote.glance(s)).toEqual({ last: 'the first one', lastAt: NOW })
    await write(o.transcript, 'work'.repeat(9))
    expect(await h.remote.glance(s)).toEqual({ last: 'the first one', lastAt: NOW })
    o.transcript = path.join(dir, 'second.jsonl')
    await write(o.transcript, '')
    expect(await h.remote.glance(s)).toEqual({ lastAt: NOW })
  })

  it('is nothing for a session whose conversation the Host cannot read', async () => {
    const h = await rig()
    expect(await h.remote.glance(await row(h, 'ses-1'))).toEqual({})
    expect(await h.remote.glance(await row(h, 'chat-1'))).toEqual({})
  })

  it('keeps no list waiting: what takes long is there for the next one', async () => {
    let read = (_: { text: string; at: string }): void => {}
    const slow = createRemoteSessions({
      ...({} as Parameters<typeof createRemoteSessions>[0]),
      chats: null,
      sessions: { listSessions: async () => [] },
      agentTerminals: { has: () => true, lastSaid: () => new Promise((r) => (read = r)) } as never
    })
    const s = { id: 'agt_1', kind: 'terminal' } as HostSession
    const began = Date.now()
    expect(await slow.glance(s)).toEqual({})
    expect(Date.now() - began).toBeLessThan(1_000)
    read({ text: 'said', at: NOW })
    await new Promise((r) => setTimeout(r))
    expect(await slow.glance(s)).toEqual({ last: 'said', lastAt: NOW })
  })
})

// S5b Task 6: an agent terminal session (`agt_`) is stopped and resumed by its manager, answered as an ACP session's
// stop and resume are: a stop `{ stopped, via }` or 409 ended, a resume the row or 409 with the refusal's code. The
// manager is the real one over fake ptys, its sessions those an earlier Host left in the registry.
describe('agent terminal sessions through remoteSessions (S5b Task 6)', () => {
  const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
  const MINE = 'agt_00000000000a'
  const NO_CONV = 'agt_00000000000b'
  const GONE = 'agt_00000000000c'
  const THEIRS = 'agt_00000000000d'
  const BOXED = 'agt_00000000000e'
  /** Every rig's ptys are ended after its test, so no resumed session's status poll outlives it. */
  const ends: Array<() => void> = []
  afterEach(() => {
    for (const end of ends.splice(0)) end()
  })

  const agentRig = async (o: { sandboxed?: string } = {}) => {
    const cwd = path.join(dir, 'work')
    await fs.mkdir(cwd, { recursive: true })
    const record = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      agentId: AGY.id,
      name: 'Google Antigravity',
      preset: 'antigravity',
      command: 'agy',
      cwd,
      title: null,
      createdAt: NOW,
      ask: false,
      status: 'osc7501',
      ...extra
    })
    await fs.mkdir(path.join(dir, 'agent-terminals'), { recursive: true })
    await fs.writeFile(
      path.join(dir, 'agent-terminals', 'registry.json'),
      JSON.stringify({
        schemaVersion: 1,
        sessions: [
          record(MINE, { conversationId: 'conv-1', createdBy: 'controller:c1' }),
          record(NO_CONV),
          record(GONE, { agentId: 'ext_0000dead', name: 'Old Agy', conversationId: 'conv-3' }),
          record(THEIRS, { conversationId: 'conv-4', createdBy: 'controller:c2' }),
          record(BOXED, { conversationId: 'conv-5', createdBy: 'ses-box' })
        ]
      })
    )
    const opened: Array<{ id: string; args: string[] | string }> = []
    const killed: string[] = []
    const exits = new Set<(id: string, code: number) => void>()
    let policy: 'compatibility' | 'enforce' = 'compatibility'
    const agentTerminals = createAgentTerminals({
      profileDir: dir,
      platform: process.platform,
      ptys: {
        open: (a) => (opened.push(a), { ok: true as const, pid: 7 }),
        onExit: (cb) => (exits.add(cb), () => void exits.delete(cb)),
        onData: () => () => {},
        personSubmittedBetween: () => false,
        personTypedAfter: () => null,
        note: () => {},
        kill: (id) => void killed.push(id)
      },
      agents: async () => [AGY],
      bypass: async () => false,
      policyMode: async () => policy,
      env: () => ({ PATH: '/usr/bin' }),
      nodePath: () => 'node',
      orchEnv: () => undefined,
      mintGateway: () => ({}),
      checkVersion: async () => null,
      resolveCommand: async (r) => ({ ok: true, file: r.command, args: r.args }),
      // No status reads here: the records already hold what a resume needs
      statusPollMs: 60_000,
      watch: () => ({ close: () => {}, on: () => undefined }),
      launch: OPEN_GATE,
      homedir: () => dir,
      log: () => {}
    })
    await agentTerminals.boot()
    const pty = fakePty()
    const ptys = new PtyRegistry({ spawn: () => pty as unknown as RegistryPty, log: () => {}, bootId: 'b' })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    const sessions = registrySessions({ ptys, procs, hookEventsDir: path.join(dir, 'hooks'), accounts: async () => accounts, agentTerminals })
    const remote = createRemoteSessions({
      ptys,
      procs,
      sessions,
      holdersOf: () => [],
      hasApp: () => false,
      askApp: async () => ({}),
      statusLinePayload: async () => null,
      accounts: async () => accounts,
      chats: null,
      agentTerminals
    })
    const orch = createHostOrch({
      profileDir: dir,
      version: '9.9.9',
      now: () => NOW,
      hostStartedAt: () => NOW,
      runningSessions: () => 0,
      aliveSessionIds: () => new Set(),
      act: async () => ({}),
      hasApp: () => false,
      onState: () => {},
      log: () => {},
      sessions: { ...sessions, sendChat: async () => {}, serial: (_id, run) => run() },
      remoteSessions: remote,
      ...(o.sandboxed !== undefined ? { sessionSandboxed: (id: string) => id === o.sandboxed } : {})
    })
    const controller = (clientId: string, kind: ControllerPrincipal['kind']): OrchCaller =>
      ({ role: 'controller', principal: { clientId, name: 'laptop', permission: 'full-control', kind, surface: 'desktop' }, toOthers: () => {} }) as OrchCaller
    const cli = { role: 'cli', toOthers: () => {} } as unknown as OrchCaller
    const call = (cmd: string, args: Record<string, unknown>, from: OrchCaller, sessionId = '') => orch.call({ cmd, args, sessionId, from })
    const exit = (id: string) => exits.forEach((cb) => cb(id, 0))
    ends.push(() => opened.forEach((o) => exit(o.id)))
    return {
      remote,
      agentTerminals,
      rowOf: async (id: string) => (await sessions.listSessions()).find((s) => s.id === id),
      opened,
      killed,
      exit,
      enforce: (on: boolean) => void (policy = on ? 'enforce' : 'compatibility'),
      call,
      controller,
      cli
    }
  }
  const error = (r: { body: unknown }): string => (r.body as { error: string }).error

  it('sessions-resume answers the row on the same id, and sessions-stop kills its pty: then the session has ended', async () => {
    const h = await agentRig()
    let marks = 0
    const marked = () => void (marks += 1)
    const resumed = (await h.remote.change('sessions-resume', { id: MINE }, marked))!
    expect(resumed.status).toBe(200)
    expect(resumed.body).toMatchObject({ id: MINE, kind: 'terminal', alive: true, ptyId: h.opened[0].id, agent: { adapter: 'pty', instanceId: AGY.id } })
    expect(h.opened[0].args).toEqual(['--settings', path.join(dir, 'agent-terminals', MINE, 'agy-settings.json'), '--conversation', 'conv-1'])
    expect(marks).toBe(1)
    // From a person's own shell, as an ACP session's stop is
    const stopped = await h.call('sessions-stop', { id: MINE }, h.cli)
    expect(stopped).toMatchObject({ status: 200, body: { stopped: true, via: 'killed' } })
    expect(h.killed).toEqual([h.opened[0].id])
    h.exit(h.opened[0].id)
    expect(await h.remote.change('sessions-stop', { id: MINE }, marked)).toEqual({ status: 409, body: { error: `session ${MINE} has ended` } })
    expect(marks).toBe(1)
    // An id the Host does not hold
    expect((await h.remote.change('sessions-stop', { id: 'agt_0000000000ff' }, marked))!.status).toBe(404)
    expect((await h.remote.change('sessions-resume', { id: 'agt_0000000000ff' }, marked))!.status).toBe(404)
  })

  it('sessions-stop of an ended session that held a limit wait is 200 wait-ended and marked; with no wait it is 409 ended', async () => {
    const h = await agentRig()
    let marks = 0
    const marked = () => void (marks += 1)
    await h.agentTerminals.setLimitWait(NO_CONV, { resetTime: null, weekly: false, retryAt: '2026-12-13T00:00:00.000Z', outputAtArm: 5 })
    expect(await h.remote.change('sessions-stop', { id: NO_CONV }, marked)).toEqual({ status: 200, body: { stopped: true, via: 'wait-ended' } })
    expect(marks).toBe(1)
    expect(await h.remote.change('sessions-stop', { id: GONE }, marked)).toEqual({ status: 409, body: { error: `session ${GONE} has ended` } })
    expect(marks).toBe(1)
  })

  it('a resume refused is 409 with its code: NO_CONVERSATION, BUSY, NOT_FOUND, Enforce and a sandboxed caller', async () => {
    const h = await agentRig({ sandboxed: 'ses-box' })
    const marked = () => {}
    const noConv = (await h.remote.change('sessions-resume', { id: NO_CONV }, marked))!
    expect(noConv.status).toBe(409)
    expect(noConv.body).toMatchObject({ code: 'NO_CONVERSATION' })
    expect(error(noConv)).toContain('start a new session')
    const gone = (await h.remote.change('sessions-resume', { id: GONE }, marked))!
    expect(gone.status).toBe(409)
    expect(gone.body).toMatchObject({ code: 'NOT_FOUND' })
    expect(error(gone)).toContain('Old Agy')
    h.enforce(true)
    expect(await h.remote.change('sessions-resume', { id: MINE }, marked)).toEqual({
      status: 409,
      body: { error: 'ENFORCE_UNAVAILABLE: agent-terminal', code: 'ENFORCE_UNAVAILABLE' }
    })
    h.enforce(false)
    // The shell of the sandboxed session that started it: the agent rules let it through, its sandbox does not
    expect(await h.call('sessions-resume', { id: BOXED }, h.cli, 'ses-box')).toEqual({
      status: 409,
      body: { error: 'SANDBOX_UNAVAILABLE: agent-terminal', code: 'SANDBOX_UNAVAILABLE' }
    })
    expect(h.opened).toEqual([])
    expect((await h.remote.change('sessions-resume', { id: MINE }, marked))!.status).toBe(200)
    const busy = (await h.remote.change('sessions-resume', { id: MINE }, marked))!
    expect(busy.status).toBe(409)
    expect(busy.body).toMatchObject({ code: 'BUSY' })
    // An agent terminal resumes on its own conversation: there is no checkpoint restart of one
    const checkpoint = (await h.remote.change('sessions-resume', { id: NO_CONV, checkpoint: true }, marked))!
    expect(checkpoint.status).toBe(400)
    expect(error(checkpoint)).toContain('--checkpoint')
    expect(h.opened).toHaveLength(1)
  })

  // Model profiles, Task 7: a terminal whose model profile changed is refused with what changed; a person accepts it, an
  // agent may not accept it for them
  it('a resume passes acceptModelChange on, answers MODEL_PROFILE_CHANGED 409 with its details, and refuses the acceptance to an agent', async () => {
    const h = await agentRig()
    const marked = () => {}
    const details = { change: { kind: 'gone', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' } }, terminalKeepsLast: true }
    const real = h.agentTerminals.resume.bind(h.agentTerminals)
    const resume = vi.spyOn(h.agentTerminals, 'resume').mockImplementation(async (id, c) => {
      if (c.acceptModelChange !== true) throw Object.assign(new Error('model profile GPT OSS is archived or gone'), { code: 'MODEL_PROFILE_CHANGED', details })
      return real(id, c)
    })
    expect(await h.remote.change('sessions-resume', { id: MINE }, marked)).toEqual({ status: 409, body: { error: 'model profile GPT OSS is archived or gone', code: 'MODEL_PROFILE_CHANGED', details } })
    expect(h.opened).toEqual([])
    expect((await h.remote.change('sessions-resume', { id: MINE, acceptModelChange: true }, marked))!.status).toBe(200)
    expect(resume).toHaveBeenLastCalledWith(MINE, { callerBoxed: false, acceptModelChange: true })
    const flag = (await h.remote.change('sessions-resume', { id: NO_CONV, acceptModelChange: 1 }, marked))!
    expect(flag.status).toBe(400)
    expect(error(flag)).toContain('--accept-model-change')
    resume.mockClear()
    const agent = await h.call('sessions-resume', { id: MINE, acceptModelChange: true }, h.controller('c1', 'agent'))
    expect(agent.status).toBe(403)
    expect(resume).not.toHaveBeenCalled()
  })

  // Release step 6: 이어서 열기 from History may have continued the conversation in a session of its own meanwhile
  it('a resume onto a conversation another running session continues is 409 CONVERSATION_OPEN naming that session', async () => {
    const h = await agentRig()
    const cwd = h.agentTerminals.list().find((r) => r.id === MINE)!.cwd!
    const other = await h.agentTerminals.create({ agentId: AGY.id, cwd, conversation: { id: 'conv-1', store: 'agy' } }, { callerBoxed: false })
    const r = (await h.remote.change('sessions-resume', { id: MINE }, () => {}))!
    expect(r).toEqual({ status: 409, body: { error: expect.stringContaining(other.id), code: 'CONVERSATION_OPEN', details: { sessionId: other.id } } })
    expect(h.opened).toHaveLength(1)
  })

  // S5b Task 7: cancel and option are an ACP conversation's; a terminal agent session is told so, not that it is no
  // agent session
  it('sessions-cancel and sessions-option say they do not apply to a terminal agent session', async () => {
    const h = await agentRig()
    let marks = 0
    for (const cmd of ['sessions-cancel', 'sessions-option']) {
      const r = (await h.remote.change(cmd, { id: MINE, config: 'mode', value: 'code' }, () => void (marks += 1)))!
      expect(r.status, cmd).toBe(400)
      expect(error(r), cmd).toBe(`${cmd} does not apply to ${MINE}, a terminal agent session: it is for an agent session in a chat, started with --agent without --kind terminal`)
      // From a person's own shell, the same
      expect(await h.call(cmd, { id: MINE, config: 'mode', value: 'code' }, h.cli)).toEqual(r)
    }
    expect(marks).toBe(0)
    expect(h.opened).toEqual([])
    // An agt_ id this Host does not hold is no session here
    expect((await h.remote.change('sessions-cancel', { id: 'agt_0000000000ff' }, () => {}))!.status).toBe(404)
  })

  it('sessions-conversation reads the conversation of its agent, and an agent only those it started', async () => {
    for (const conv of ['conv-1', 'conv-4']) {
      const logs = path.join(dir, '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', 'logs')
      await fs.mkdir(logs, { recursive: true })
      await fs.writeFile(path.join(logs, 'transcript.jsonl'), JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: `said in ${conv}`, created_at: NOW }), 'utf8')
    }
    const h = await agentRig()
    const read = (id: string, from: OrchCaller, args = {}) => h.call('sessions-conversation', { id, ...args }, from)
    const person = h.controller('c3', 'person')
    expect(await read(THEIRS, person)).toMatchObject({ status: 200, body: { turns: [{ role: 'assistant', parts: [{ kind: 'text', text: 'said in conv-4' }] }], from: 0, more: false, available: true } })
    expect((await read(NO_CONV, person)).body).toEqual({ turns: [], from: 0, more: false, available: false })
    expect((await read(MINE, person, { before: -1 })).status).toBe(400)
    const agent = h.controller('c1', 'agent')
    expect((await read(MINE, agent)).status).toBe(200)
    expect((await read(THEIRS, agent)).status).toBe(403)
    expect(await h.remote.glance((await h.rowOf(THEIRS))!)).toEqual({ last: 'said in conv-4', lastAt: NOW })
  })

  it('an agent caller reaches only the agent terminal sessions it started', async () => {
    const h = await agentRig()
    const agent = h.controller('c1', 'agent')
    for (const cmd of ['sessions-stop', 'sessions-resume']) {
      const r = await h.call(cmd, { id: THEIRS }, agent)
      expect(r.status, cmd).toBe(403)
      expect(error(r), cmd).toContain(THEIRS)
    }
    expect(h.opened).toEqual([])
    // Its own, and a person's controller on another's, are answered
    expect((await h.call('sessions-resume', { id: MINE }, agent)).status).toBe(200)
    expect((await h.call('sessions-resume', { id: THEIRS }, h.controller('c3', 'person'))).status).toBe(200)
    expect(h.opened).toHaveLength(2)
  })

  // Final review, Task 6 minor: ADR-UA-11 at the layer an agent actually calls. A shell inside another agent session (a
  // Claude terminal, another agent terminal) is an agent caller: it neither stops nor resumes an agent terminal session
  // it did not start, while the session that started one reaches it, and a person's own shell reaches any
  it("an agent's shell neither stops nor resumes an agent terminal session it did not start", async () => {
    const h = await agentRig()
    for (const from of ['ses-other', 'agt_00000000000f']) {
      for (const cmd of ['sessions-stop', 'sessions-resume']) {
        const r = await h.call(cmd, { id: THEIRS }, h.cli, from)
        expect(r.status, `${cmd} from ${from}`).toBe(403)
        expect(error(r), `${cmd} from ${from}`).toContain(THEIRS)
      }
    }
    expect(h.opened).toEqual([])
    expect(h.killed).toEqual([])
    // The shell of the session that started it resumes and stops it
    expect((await h.call('sessions-resume', { id: BOXED }, h.cli, 'ses-box')).status).toBe(200)
    expect(await h.call('sessions-stop', { id: BOXED }, h.cli, 'ses-box')).toMatchObject({ status: 200, body: { stopped: true, via: 'killed' } })
    // A person's own shell (no session) reaches another's
    expect((await h.call('sessions-resume', { id: THEIRS }, h.cli)).status).toBe(200)
    expect(h.opened).toHaveLength(2)
  })
})

// Phase 9a review M11: the rigs never run index.ts, so its wiring is guarded by its text (the
// rolling.integration.test.ts pattern).
describe('index.ts wires the remote sessions', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
  const at = src.indexOf('remoteSessions: (remoteSessions = createRemoteSessions({')
  const call = src.slice(at, src.indexOf('})),', at))
  it('builds them in the orch deps, holders from the exits tracker and unknown without one', () => {
    expect(at).toBeGreaterThan(-1)
    expect(call).toMatch(/holdersOf: \(ptyId\) => \(exits \? exits\.holdersOf\(ptyId\) : null\)/)
    expect(call).toMatch(/hasApp: \(\) => server\.hasApp\(\)/)
    expect(call).toMatch(/askApp: \(act, args\) => server\.act\(act, args\)/)
    expect(call).toMatch(/chats: rollingWiring\?\.chats \?\? null/)
  })
  it('disposes them when the Host leaves', () => {
    const leave = src.slice(src.indexOf('const leave'), src.indexOf('const leave') + 4000)
    expect(leave).toMatch(/remoteSessions\?\.dispose\(\)/)
  })
  it('gives a new session row its pty', () => {
    expect(src).toMatch(/ptyOf: \(id\) => registry\.sessionPty\(id\)/)
  })
})
