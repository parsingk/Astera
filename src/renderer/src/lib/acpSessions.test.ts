// The app's side of the Host's ACP agent sessions (S5 Task 11): what each lifecycle lets the person do, the start's
// arguments, the two routes a session's commands take (this computer's Host, a paired Runtime's), the tab a session
// opens in, and the words the app gives a refusal from its code, never the Host's own sentence.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { LIFECYCLE_EDGES, type AcpLifecycle } from '../../../core/acpSessions/lifecycle'
import { t } from '../../../core/i18n'
import {
  acpFactsProblem,
  acpRefusalMessage,
  acpTabEnded,
  acpTabNeedsYou,
  acpRowsOf,
  acpTabOf,
  agentTabTitle,
  acpTabToOpen,
  actionsOf,
  canEndAcp,
  acpTabsToAdopt,
  acpTabsWithRow,
  closeAcpSession,
  createAcpAnswer,
  createAgentSessionArgs,
  headerActionsOf,
  lifecycleLabelKey,
  localAcpCall,
  remoteAcpCall,
  sameAcpTab,
  watchAcpSessions,
  withAcpRow,
  type AcpCall,
  type AcpTabRef
} from './acpSessions'

const LIFECYCLES = Object.keys(LIFECYCLE_EDGES) as AcpLifecycle[]

// The brief's rule, written out per lifecycle: send only when ready; stop a turn while one runs or waits on a card;
// resume natively from disconnected or unknown when the agent offered resume or load; restart from the record from
// disconnected, unknown, failed or closed; end anything not already ending or ended.
const EXPECTED: Record<AcpLifecycle, { send: boolean; cancel: boolean; native: boolean; checkpoint: boolean; close: boolean }> = {
  created: { send: false, cancel: false, native: false, checkpoint: false, close: true },
  starting: { send: false, cancel: false, native: false, checkpoint: false, close: true },
  ready: { send: true, cancel: false, native: false, checkpoint: false, close: true },
  running: { send: false, cancel: true, native: false, checkpoint: false, close: true },
  awaitingApproval: { send: false, cancel: true, native: false, checkpoint: false, close: true },
  canceling: { send: false, cancel: false, native: false, checkpoint: false, close: true },
  disconnected: { send: false, cancel: false, native: true, checkpoint: true, close: true },
  recovering: { send: false, cancel: false, native: false, checkpoint: false, close: true },
  unknown: { send: false, cancel: false, native: true, checkpoint: true, close: true },
  closing: { send: false, cancel: false, native: false, checkpoint: false, close: false },
  closed: { send: false, cancel: false, native: false, checkpoint: true, close: false },
  failed: { send: false, cancel: false, native: false, checkpoint: true, close: true }
}

describe('actionsOf', () => {
  it('knows all twelve lifecycles', () => {
    expect(LIFECYCLES).toHaveLength(12)
    expect(Object.keys(EXPECTED).sort()).toEqual([...LIFECYCLES].sort())
  })

  it.each(LIFECYCLES)('actionsOf(%s) allows exactly what the lifecycle allows', (lifecycle) => {
    const e = EXPECTED[lifecycle]
    // Resume natively only when the agent offered session/resume or session/load at initialize
    for (const [resume, load] of [[true, false], [false, true], [true, true], [false, false]] as const)
      expect(actionsOf({ lifecycle, resume, load }), `${lifecycle} resume=${resume} load=${load}`).toEqual({
        send: e.send,
        cancel: e.cancel,
        resume: e.native && (resume || load),
        checkpoint: e.checkpoint,
        close: e.close
      })
  })
})

describe('headerActionsOf', () => {
  const facts = (lifecycle: AcpLifecycle, resume = true) => ({ lifecycle, resume, load: false })

  // acp.session.checkpointBody says the agent cannot continue the same conversation: it is offered where that is true
  it('offers Restart from record where the session cannot go on as itself, or its resume was refused', () => {
    expect(headerActionsOf(facts('disconnected'), { readOnly: false, resumeFailed: false })).toMatchObject({ resume: true, checkpoint: false })
    expect(headerActionsOf(facts('disconnected'), { readOnly: false, resumeFailed: true })).toMatchObject({ resume: true, checkpoint: true })
    expect(headerActionsOf(facts('unknown', false), { readOnly: false, resumeFailed: false })).toMatchObject({ resume: false, checkpoint: true })
    expect(headerActionsOf(facts('failed'), { readOnly: false, resumeFailed: false })).toMatchObject({ resume: false, checkpoint: true })
    expect(headerActionsOf(facts('closed'), { readOnly: false, resumeFailed: false })).toMatchObject({ resume: false, checkpoint: true, close: false })
  })

  it('takes every change away from a read-only pairing', () => {
    for (const lifecycle of LIFECYCLES)
      expect(headerActionsOf(facts(lifecycle), { readOnly: true, resumeFailed: true }), lifecycle).toEqual({
        send: false,
        cancel: false,
        resume: false,
        checkpoint: false,
        close: false
      })
  })
})

describe('lifecycleLabelKey', () => {
  it('names each lifecycle under acp.lifecycle', () => {
    for (const l of LIFECYCLES) expect(lifecycleLabelKey(l)).toBe(`acp.lifecycle.${l}`)
  })
})

describe('createAgentSessionArgs', () => {
  it('createAgentSessionArgs leaves out an empty title and prompt', () => {
    expect(createAgentSessionArgs({ agentId: 'ext_0000abcd', cwd: 'D:/p', title: '  ', prompt: '' })).toEqual({ agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(createAgentSessionArgs({ agentId: 'ext_0000abcd', cwd: 'D:/p', title: ' Fix it ', prompt: ' look at main.ts ' })).toEqual({
      agent: 'ext_0000abcd',
      cwd: 'D:/p',
      title: 'Fix it',
      prompt: 'look at main.ts'
    })
  })

  it('carries slack: true only when asked', () => {
    const base = { agentId: 'ext_0000abcd', cwd: 'D:/p', title: '', prompt: '' }
    expect(createAgentSessionArgs({ ...base, slack: true })).toEqual({ agent: 'ext_0000abcd', cwd: 'D:/p', slack: true })
    expect(createAgentSessionArgs({ ...base, slack: false })).not.toHaveProperty('slack')
    expect(createAgentSessionArgs(base)).not.toHaveProperty('slack')
  })

  // Release step 5, Task 7a: the form's "권한 확인 없이 실행" is sent either way, since unticked asks under the app-wide bypass
  it('carries bypassPermissions as the form gives it, true or false', () => {
    const base = { agentId: 'ext_0000abcd', cwd: 'D:/p', title: '', prompt: '' }
    expect(createAgentSessionArgs({ ...base, bypassPermissions: true })).toEqual({ agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: true })
    expect(createAgentSessionArgs({ ...base, bypassPermissions: false })).toEqual({ agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: false })
    expect(createAgentSessionArgs(base)).not.toHaveProperty('bypassPermissions')
  })

  // No account, profile or roll: an agent session runs on no account of Astera's, and the Host refuses each beside --agent
  it('carries nothing a start with --agent refuses', () => {
    const args = createAgentSessionArgs({ agentId: 'ext_0000abcd', cwd: 'D:/p', title: 't', prompt: 'p' })
    for (const k of ['account', 'agentProfile', 'rollAccounts', 'kind']) expect(args).not.toHaveProperty(k)
  })
})

describe('the two routes', () => {
  const command = vi.fn(async (..._a: unknown[]) => ({ status: 200, body: { ok: true } }))
  beforeEach(() => {
    command.mockClear()
    vi.stubGlobal('window', { api: { orch: { command } } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('localAcpCall and remoteAcpCall send the same command and args to their route', async () => {
    const sent: Array<[string, Record<string, unknown>]> = [
      ['sessions-send', { id: 'acp_0123456789ab', text: 'hi' }],
      ['sessions-cancel', { id: 'acp_0123456789ab' }],
      ['sessions-resume', { id: 'acp_0123456789ab', checkpoint: true }],
      ['sessions-stop', { id: 'acp_0123456789ab' }]
    ]
    for (const [cmd, args] of sent) {
      expect(await localAcpCall('D:/p')(cmd, args)).toEqual({ status: 200, body: { ok: true } })
      expect(command).toHaveBeenLastCalledWith('D:/p', cmd, args)
      await remoteAcpCall('rt_1')(cmd, args)
      expect(command).toHaveBeenLastCalledWith('', cmd, args, 'rt_1')
    }
  })

  // main checks the folder a local call names (assertAllowedPath) before it routes anything to the Host, and throws for a
  // folder it does not know, in main's language: that is said in words of the app's own, not as a failed promise. Any
  // other failure of the call keeps its own error (fix round 1, minor 3)
  it('answers a local call main refused for its folder with a code, and lets any other failure be', async () => {
    command.mockRejectedValueOnce(new Error(`Error invoking remote method 'orch.command': Error: ${t('en', 'files.error.pathNotAllowed')}`))
    const r = await localAcpCall('D:/unknown')('sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/unknown' })
    expect(r).toEqual({ status: 403, body: { code: 'FOLDER_UNKNOWN' } })
    expect(acpRefusalMessage(r)).toEqual({ key: 'acp.session.folderUnknown' })
    command.mockRejectedValueOnce(new Error(`Error invoking remote method 'orch.command': Error: ${t('ko', 'files.error.pathNotAllowed')}`))
    expect(await localAcpCall('D:/unknown2')('sessions-facts', { id: 'acp_00000000000c' })).toEqual({ status: 403, body: { code: 'FOLDER_UNKNOWN' } })
    const other = new Error("Error invoking remote method 'orch.command': Error: orchestration router failed")
    command.mockRejectedValueOnce(other)
    await expect(localAcpCall('D:/p')('sessions-stop', { id: 'acp_0123456789ab' })).rejects.toBe(other)
    command.mockRejectedValueOnce(other)
    await expect(localAcpCall('D:/p2')('sessions-facts', { id: 'acp_00000000000d' })).rejects.toBe(other)
  })

  // The pane, its header and the tab watch each read the facts on their own clock: one read serves them
  it('shares one facts read between the readers of a session', async () => {
    const local = localAcpCall('D:/q')
    await Promise.all([local('sessions-facts', { id: 'acp_00000000000a' }), local('sessions-facts', { id: 'acp_00000000000a' })])
    expect(command.mock.calls.filter((c) => c[1] === 'sessions-facts')).toEqual([['D:/q', 'sessions-facts', { id: 'acp_00000000000a' }]])
    command.mockClear()
    const remote = remoteAcpCall('rt_2')
    await Promise.all([remote('sessions-facts', { id: 'acp_00000000000b' }), remote('sessions-facts', { id: 'acp_00000000000b' })])
    expect(command.mock.calls).toEqual([['', 'sessions-facts', { id: 'acp_00000000000b' }, 'rt_2']])
  })
})

const row = (over: Record<string, unknown> = {}) => ({
  id: 'acp_0123456789ab',
  kind: 'chat',
  title: null,
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'unknown',
  agent: { id: 'gemini-cli', instanceId: 'ext_0000abcd', name: 'Gemini CLI', adapter: 'acp' },
  lifecycle: 'ready',
  ...over
})

describe('the rows and tabs of ACP sessions', () => {
  it('reads only ACP rows out of a list, and drops what is not one', () => {
    expect(acpRowsOf([row(), row({ id: 'sess_1' }), { nope: 1 }, null, row({ id: 'acp_00000000000c', lifecycle: 'closed' })]).map((r) => r.id)).toEqual([
      'acp_0123456789ab',
      'acp_00000000000c'
    ])
    expect(acpRowsOf({ error: 'x' })).toEqual([])
  })

  // F5: New Session lists no ACP session to open again, so nothing here picks the ones to list
  it('has no list of sessions to open again', async () => {
    expect(Object.keys(await import('./acpSessions'))).not.toContain('reopenableOf')
  })

  // A person's shell create has no startedBy (Task 9): nothing here reads it. The tab's calls go through the folder its
  // row was reached through (main allows that one); the session's own folder is shown, never called through (fix round
  // 1, finding 2: a session in a folder main does not know opened as a dead tab)
  it('makes a tab from a row: its calls through the folder the row was reached through, its own folder shown', () => {
    const [r] = acpRowsOf([row({ cwd: 'D:/elsewhere' })])
    expect(acpTabOf(r, 'D:/known')).toEqual({
      id: 'acp_0123456789ab',
      route: 'D:/known',
      cwd: 'D:/elsewhere',
      title: null,
      agentName: 'Gemini CLI',
      alive: true,
      lifecycle: 'ready',
      agentId: 'gemini-cli',
      registration: 'ext_0000abcd'
    })
    const [noCwd] = acpRowsOf([row({ cwd: null, title: 'Fix', agent: undefined, lifecycle: undefined })])
    expect(acpTabOf(noCwd, 'D:/known')).toEqual({ id: 'acp_0123456789ab', route: 'D:/known', cwd: 'D:/known', title: 'Fix', agentName: null, alive: true, lifecycle: null })
  })

  it('a chat tab carries skipsChecks from its row, and drops it when the row read again does not say it', () => {
    const [on] = acpRowsOf([row({ skipsChecks: true })])
    const tab = acpTabOf(on, 'D:/p')
    expect(tab.skipsChecks).toBe(true)
    const [off] = acpRowsOf([row({})])
    expect(acpTabOf(off, 'D:/p')).not.toHaveProperty('skipsChecks')
    expect(withAcpRow(tab, off)).not.toHaveProperty('skipsChecks')
    expect(sameAcpTab(tab, withAcpRow(tab, off))).toBe(false)
    expect(sameAcpTab(tab, withAcpRow(tab, on))).toBe(true)
  })

  // Task 12 real run, check 3: a chat resumed after a change of its model profile was accepted showed the old profile in
  // the status bar until the next look at the list. The resume's own answer is the session's row, and its tab takes it at once
  it("a resume's row is its tab's at once: the profile it runs on now, through the tab's own folder; other tabs as they were", () => {
    const old = { profileId: 'mp_0123456789ab', revision: 1, name: 'GPT OSS', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' }
    const [before] = acpRowsOf([row({ model: old })])
    const tab = acpTabOf(before, 'D:/route')
    const other = acpTabOf(acpRowsOf([row({ id: 'acp_ba9876543210' })])[0], 'D:/route')
    const tabs = [tab, other]
    const [after] = acpRowsOf([row({ model: { ...old, revision: 2, modelId: 'qwen3:4b' } })])
    const next = acpTabsWithRow(tabs, after)
    expect(next[0]).toMatchObject({ route: 'D:/route', model: { modelProviderId: 'ollama', modelId: 'qwen3:4b' } })
    expect(next[1]).toBe(other)
    // The same row again, or a row of no tab here, changes nothing
    expect(acpTabsWithRow(next, after)).toBe(next)
    expect(acpTabsWithRow(next, acpRowsOf([row({ id: 'acp_ffffffffffff' })])[0])).toBe(next)
  })

  // The person's rule (2026-12-16, "그냥 claude랑 codex와 동일하게해"): as core/sessions/title.ts names a Claude or Codex
  // session: the title it was started with, else its folder's name, with nothing of the agent in it
  it('names an agent session’s tab as a Claude tab is named: its title, else its folder', () => {
    expect(agentTabTitle({ title: null, cwd: 'D:\\work\\my app' })).toBe('my app')
    expect(agentTabTitle({ title: null, cwd: '/home/me/app/' })).toBe('app')
    expect(agentTabTitle({ title: '', cwd: 'D:/work/app' })).toBe('app')
    expect(agentTabTitle({ title: 'Coordinator · run_1', cwd: 'D:/work/app' })).toBe('Coordinator · run_1')
    // A path with no folder name is itself, as defaultSessionTitle leaves it
    expect(agentTabTitle({ title: null, cwd: 'D:\\' })).toBe('D:\\')
    expect(agentTabTitle({ title: null, cwd: '/' })).toBe('/')
  })
})

// A facts read that failed is no change refused: the header says what it can of why, and that the read goes on
describe('acpFactsProblem', () => {
  it('names a Host down, a folder main does not know and a session gone, and else says the read goes on', () => {
    expect(acpFactsProblem({ status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'x' } }, false)).toEqual({ key: 'acp.session.hostDown' })
    expect(acpFactsProblem({ status: 403, body: { code: 'FOLDER_UNKNOWN' } }, false)).toEqual({ key: 'acp.session.folderUnknown' })
    expect(acpFactsProblem({ status: 404, body: { error: 'no session acp_x on this Runtime' } }, false)).toEqual({ key: 'acp.session.notFound' })
    expect(acpFactsProblem({ status: 504, body: { code: 'TIMEOUT' } }, false)).toEqual({ key: 'acp.session.unreadable' })
    expect(acpFactsProblem({ status: 502, body: { code: 'HOST_LOST' } }, false)).toEqual({ key: 'acp.session.unreadable' })
    // A Runtime's session: the link is what is down, and the session keeps running there
    expect(acpFactsProblem({ status: 502, body: { error: 'runtime unreachable' } }, true)).toEqual({ key: 'remote.session.reconnecting' })
    expect(acpFactsProblem({ status: 404, body: { error: 'x' } }, true)).toEqual({ key: 'acp.session.notFound' })
    // R3 re-check: a server whose Astera is off is not a link that comes back by itself
    expect(acpFactsProblem({ status: 503, body: { error: 'x', code: 'RUNTIME_OFFLINE', reason: 'gateway-closed' } }, true)).toEqual({ key: 'remote.session.hostOff' })
  })
})

describe('acpTabEnded', () => {
  // App check D3: a session is drawn as ended (its tab struck through) only once it is: closed or failed. One starting,
  // disconnected or unknown has no live agent (`alive` false) but is not over; with no lifecycle known yet, `alive` says
  it('strikes a tab through only for a closed or failed session', () => {
    const all = Object.keys(LIFECYCLE_EDGES) as AcpLifecycle[]
    for (const l of all) for (const alive of [true, false]) expect(acpTabEnded(l, alive), `${l} ${alive}`).toBe(l === 'closed' || l === 'failed')
    expect(acpTabEnded(null, true)).toBe(false)
    expect(acpTabEnded(undefined, false)).toBe(true)
  })
})

describe('acpRefusalMessage', () => {
  // Task 8/9: a refusal's `error` and a card's `detail` are the CLI's English; the app words the code and the reason
  it('words every code itself and never shows the Host’s sentence', () => {
    const cases: Array<[{ status: number; body: unknown }, unknown]> = [
      [{ status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'The Astera Host is not running…' } }, { key: 'acp.session.hostDown' }],
      [{ status: 504, body: { code: 'TIMEOUT', error: 'x; it may still have done it' } }, { key: 'acp.session.hostLost' }],
      [{ status: 502, body: { code: 'HOST_LOST', error: 'The connection went' } }, { key: 'acp.session.hostLost' }],
      [{ status: 409, body: { code: 'CANCELED', error: 'the Host is shutting down' } }, { key: 'acp.session.hostLost' }],
      [
        { status: 409, body: { code: 'BINDING_MISMATCH', field: 'args', error: 'registration changed' } },
        { key: 'acp.session.bindingMismatch', params: { agent: 'Gemini CLI', field: 'args' } }
      ],
      [{ status: 409, body: { code: 'UNSUPPORTED_CAPABILITY', error: 'cannot resume' } }, { key: 'acp.session.cannotResume', params: { agent: 'Gemini CLI' } }],
      [{ status: 409, body: { code: 'ATTACHMENT_UNSUPPORTED', error: 'session acp_x\'s agent does not take images' } }, { key: 'acp.session.attachmentUnsupported', params: { agent: 'Gemini CLI' } }],
      [{ status: 409, body: { code: 'COMMAND_WITHHELD', error: '/yolo would let work act without asking' } }, { key: 'acp.session.commandWithheld', params: { agent: 'Gemini CLI' } }],
      [{ status: 409, body: { code: 'ENFORCE_UNAVAILABLE', error: 'ENFORCE_UNAVAILABLE: acp-agent' } }, { key: 'session.spawn.enforce.acpAgent' }],
      [{ status: 409, body: { code: 'SANDBOX_UNAVAILABLE', error: 'SANDBOX_UNAVAILABLE: acp-agent' } }, { key: 'session.spawn.sandbox.acpAgent' }],
      [
        { status: 424, body: { code: 'AUTH_REQUIRED', agent: 'Gemini CLI', error: 'Gemini CLI needs you to sign in. Run…' } },
        { key: 'session.spawn.signIn', params: { agent: 'Gemini CLI' } }
      ],
      [
        { status: 424, body: { code: 'PROVIDER_CRASH', agent: 'OpenCode', error: 'the agent exited' } },
        { key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'PROVIDER_CRASH' } }
      ],
      // A card's answer refused: its reason, not the gate's sentence
      [{ status: 409, body: { error: 'card perm_1 on session acp_x was not answered', reason: 'not-open' } }, { key: 'acp.session.answerClosed' }],
      // BUSY carries no code: the state the app already shows names it
      [
        { status: 409, body: { error: 'session acp_x is running: a prompt is sent only when it is ready' } },
        { key: 'acp.session.busy', params: { state: { key: 'acp.lifecycle.running' } } }
      ],
      [{ status: 404, body: { error: 'no session acp_x on this Runtime' } }, { key: 'acp.session.notFound' }],
      // Round 3 fix round, H1: a Resume of a conversation another session holds, said as an agent terminal's is
      [
        { status: 409, body: { code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' }, error: 'conversation p1 is open in session agt_0123456789ab' } },
        { key: 'agentTerminal.conversationOpen' }
      ],
      [{ status: 500, body: { error: 'boom' } }, { key: 'acp.session.failed', params: { status: 500 } }]
    ]
    for (const [reply, expected] of cases)
      expect(acpRefusalMessage(reply, { agent: 'Gemini CLI', lifecycle: 'running' }), JSON.stringify(reply.body)).toEqual(expected)
  })

  // App check D1: an agent whose initialize timed out is a start failure the Host answered (a 424 naming the agent and
  // its own code), not a route that went unanswered; a route's own timeout names no agent and stays the Host's sentence
  it('says an agent’s own timeout at start as its start failure, and only a route’s as the Host not answering', () => {
    for (const code of ['TIMEOUT', 'HOST_LOST', 'CANCELED'])
      expect(acpRefusalMessage({ status: 424, body: { code, agent: 'Fake Slow', error: 'initialize did not answer within 120000 ms' } }, { agent: 'Fake Slow' })).toEqual({
        key: 'session.spawn.agentFailed',
        params: { agent: 'Fake Slow', code }
      })
    expect(acpRefusalMessage({ status: 504, body: { code: 'TIMEOUT', error: 'x; it may still have done it' } }, { agent: 'Fake Slow' })).toEqual({
      key: 'acp.session.hostLost'
    })
    // The app's own words, in every language
    for (const lang of ['en', 'ko', 'ja', 'es'] as const) {
      const m = acpRefusalMessage({ status: 424, body: { code: 'TIMEOUT', agent: 'Fake Slow', error: 'x' } })
      expect(t(lang, m.key, m.params as never)).toContain('Fake Slow')
      expect(t(lang, m.key, m.params as never)).toContain('TIMEOUT')
    }
    expect(t('en', 'session.spawn.agentFailed', { agent: 'Fake Slow', code: 'TIMEOUT' })).toBe('Fake Slow could not start (TIMEOUT).')
  })

  it('says a busy session’s state only when it is known', () => {
    expect(acpRefusalMessage({ status: 409, body: { error: 'session acp_x is running: a prompt is sent only when it is ready' } })).toEqual({
      key: 'acp.session.failed',
      params: { status: 409 }
    })
  })

  it('never carries a word of the Host’s text into what it says', () => {
    const secret = 'SENTENCE-FROM-THE-HOST'
    for (const body of [{ error: secret }, { error: secret, detail: secret, reason: 'not-open' }, { error: secret, code: 'BUSY' }])
      for (const status of [400, 403, 404, 409, 424, 500, 503])
        expect(JSON.stringify(acpRefusalMessage({ status, body }, { agent: 'A', lifecycle: 'ready' }))).not.toContain(secret)
  })
})

describe('createAcpAnswer', () => {
  it('sends a card’s answer to sessions-answer and throws the app’s words when it is refused', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    let reply = { status: 200, body: { answered: true } as unknown }
    const call: AcpCall = async (cmd, args) => {
      calls.push([cmd, args])
      return reply
    }
    const answer = createAcpAnswer(call, 'acp_0123456789ab', (m) => `worded:${m.key}`)
    await answer('perm_1', { kind: 'approval', decision: 'accept' })
    expect(calls).toEqual([['sessions-answer', { id: 'acp_0123456789ab', request: 'perm_1', answer: { kind: 'approval', decision: 'accept' } }]])
    reply = { status: 409, body: { error: 'the CLI allows perm_1 once only', reason: 'not-open', detail: 'the CLI allows perm_1 once only' } }
    await expect(answer('perm_1', { kind: 'approval', decision: 'accept' })).rejects.toThrow('worded:acp.session.answerClosed')
    // A card already gone (answered elsewhere, its turn ended) is a 409 with no reason: the same words
    reply = { status: 409, body: { error: 'no open card perm_1 on session acp_0123456789ab' } }
    await expect(answer('perm_1', { kind: 'approval', decision: 'decline' })).rejects.toThrow('worded:acp.session.answerClosed')
    // The Host gone is said as such
    reply = { status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'The Astera Host is not running' } }
    await expect(answer('perm_1', { kind: 'approval', decision: 'decline' })).rejects.toThrow('worded:acp.session.hostDown')
  })

  // A call that failed before any Host answered (main's IPC) is its own error, without Electron's prefix
  it('throws a failed call’s own words', async () => {
    const call: AcpCall = async () => {
      throw new Error("Error invoking remote method 'orch.command': Error: orchestration router failed")
    }
    await expect(createAcpAnswer(call, 'acp_0123456789ab', (m) => m.key)('perm_1', { kind: 'approval', decision: 'accept' })).rejects.toThrow(
      /^orchestration router failed$/
    )
  })
})

// Fix round 1, findings 1 and 7: every ACP session the Host holds is looked at while it holds them, a tab open or not, in
// one `sessions-list --acp` per folder the calls go through. A session that begins waiting on a card is told, tab or no
// tab: while the app is attached, the Host's unattended policy never acts, so nobody else will.
describe('watchAcpSessions', () => {
  const tab = (over: Partial<AcpTabRef> = {}): AcpTabRef => ({
    id: 'acp_0123456789ab',
    route: 'D:/p',
    cwd: 'D:/p',
    title: null,
    agentName: 'Gemini CLI',
    alive: true,
    lifecycle: 'ready',
    ...over
  })
  const OTHER = 'acp_00000000000c'
  const rig = () => {
    let lists: Record<string, unknown> = {}
    const asked: Array<[string, string, Record<string, unknown>]> = []
    const callOf = (route: string): AcpCall => async (cmd, args) => {
      asked.push([route, cmd, args])
      const body = lists[route]
      return body === undefined ? { status: 409, body: { code: 'HOST_NOT_RUNNING' } } : { status: 200, body }
    }
    const updates: AcpTabRef[] = []
    const status: Array<[string, string]> = []
    const waiting: Array<[string, string]> = []
    const seen = new Map<string, string>()
    const look = (tabs: AcpTabRef[], routes: string[]) =>
      watchAcpSessions({
        tabs,
        routes,
        seen,
        callOf,
        stopped: () => false,
        onUpdate: (t) => updates.push(t),
        onStatus: (id, s) => status.push([id, s]),
        onWaiting: (r, route) => waiting.push([r.id, route])
      })
    return { set: (l: Record<string, unknown>) => (lists = l), asked, updates, status, waiting, look }
  }

  it('lists once per folder its calls go through, the tabs’ first, and reads nothing else', async () => {
    const h = rig()
    h.set({ 'D:/p': [row()], 'D:/q': [row()], 'D:/r': [row()] })
    await h.look([tab(), tab({ id: OTHER }), tab({ id: 'acp_00000000000d', route: 'D:/q' })], ['D:/p', 'D:/r', ''])
    expect(h.asked).toEqual([
      ['D:/p', 'sessions-list', { acp: true }],
      ['D:/q', 'sessions-list', { acp: true }],
      ['D:/r', 'sessions-list', { acp: true }]
    ])
  })

  it('updates a tab from its row, never the folder its calls go through, and gives its status from the row', async () => {
    const h = rig()
    h.set({ 'D:/known': [row({ cwd: 'D:/elsewhere', lifecycle: 'running', state: 'working', title: 'Fix' })] })
    await h.look([tab({ route: 'D:/known', cwd: 'D:/known' })], [])
    expect(h.updates).toEqual([tab({ route: 'D:/known', cwd: 'D:/elsewhere', lifecycle: 'running', title: 'Fix', agentId: 'gemini-cli', registration: 'ext_0000abcd' })])
    expect(h.status).toEqual([['acp_0123456789ab', 'working']])
    // A list that fails leaves its tabs unknown, never their last status as current
    h.set({})
    await h.look([tab({ route: 'D:/known' })], [])
    expect(h.status.at(-1)).toEqual(['acp_0123456789ab', 'unknown'])
  })

  it('tells of a session that begins waiting, tab or no tab, the first time it is seen so, and again only after it moved on', async () => {
    const h = rig()
    // At the app's start, a session with no tab already waits on a card: told
    h.set({ 'D:/p': [row({ id: OTHER, lifecycle: 'awaitingApproval', state: 'waiting' }), row()] })
    const known = await h.look([], ['D:/p'])
    expect(h.waiting).toEqual([[OTHER, 'D:/p']])
    expect([...known.keys()]).toEqual([OTHER, 'acp_0123456789ab'])
    expect(known.get(OTHER)?.route).toBe('D:/p')
    // Still waiting: not told again; a list that fails meanwhile changes nothing
    await h.look([], ['D:/p'])
    h.set({})
    await h.look([], ['D:/p'])
    h.set({ 'D:/p': [row({ id: OTHER, lifecycle: 'awaitingApproval', state: 'waiting' })] })
    await h.look([], ['D:/p'])
    expect(h.waiting).toEqual([[OTHER, 'D:/p']])
    // It moved on, then waits again: told again
    h.set({ 'D:/p': [row({ id: OTHER, lifecycle: 'running', state: 'working' })] })
    await h.look([], ['D:/p'])
    h.set({ 'D:/p': [row({ id: OTHER, lifecycle: 'awaitingApproval', state: 'waiting' })] })
    await h.look([], ['D:/p'])
    expect(h.waiting).toEqual([
      [OTHER, 'D:/p'],
      [OTHER, 'D:/p']
    ])
  })

  it('asks nothing with no folder to ask through', async () => {
    const callOf = vi.fn()
    const known = await watchAcpSessions({ tabs: [], routes: [''], seen: new Map(), callOf, stopped: () => false, onUpdate: () => {}, onStatus: () => {}, onWaiting: () => {} })
    expect(callOf).not.toHaveBeenCalled()
    expect(known.size).toBe(0)
  })
})

// A notification's click on a session with no tab opens one, through the folder its row was listed through
describe('acpTabToOpen', () => {
  it('opens a tab for a listed ACP session with none, and nothing for one open, unlisted or not ACP', () => {
    const [r] = acpRowsOf([row({ cwd: 'D:/elsewhere' })])
    const known = new Map([[r.id, { row: r, route: 'D:/p' }]])
    expect(acpTabToOpen(r.id, new Set(), known)).toEqual(acpTabOf(r, 'D:/p'))
    expect(acpTabToOpen(r.id, new Set([r.id]), known)).toBeNull()
    expect(acpTabToOpen('acp_00000000000c', new Set(), known)).toBeNull()
    expect(acpTabToOpen('sess_1', new Set(), known)).toBeNull()
  })
})

// Fix round 1, minor 5: a session is ended from its tab's menu unless it is ending or ended, a disconnected one included
describe('canEndAcp', () => {
  it('ends anything not already ending or ended, and a session whose lifecycle is not known', () => {
    for (const l of LIFECYCLES) expect(canEndAcp(l), l).toBe(l !== 'closing' && l !== 'closed')
    expect(canEndAcp(null)).toBe(true)
    expect(canEndAcp(undefined)).toBe(true)
  })
})

// F5, then G1 (fix round 2): a tab's close ends its ACP session as a Claude/Codex tab's close ends its session at c102087c
// (closeSession: the tab goes at once, sessions.kill in the background). The stop runs after the tab went, so it only
// says what to log: nothing once the session stopped or had already ended (the Host's 409 with no code), else the refusal
// or the failed call, for the log only.
describe('closeAcpSession', () => {
  const ID = 'acp_0123456789ab'
  it('stops the session through the call it is given, and has nothing to log once it stopped or had ended', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    const answer = (status: number, body: unknown): AcpCall => async (cmd, args) => {
      calls.push([cmd, args])
      return { status, body }
    }
    expect(await closeAcpSession(answer(200, { stopped: true, via: 'kill' }), ID)).toBeNull()
    expect(calls).toEqual([['sessions-stop', { id: ID }]])
    expect(await closeAcpSession(answer(409, { error: `session ${ID} has ended` }), ID)).toBeNull()
  })
  it('says for the log what refused it, and a call that failed, and never throws', async () => {
    const refused: AcpCall = async () => ({ status: 409, body: { error: 'session is being restarted', code: 'BUSY' } })
    expect(await closeAcpSession(refused, ID)).toBe(`${ID}: 409 BUSY session is being restarted`)
    const down: AcpCall = async () => ({ status: 503, body: { code: 'HOST_NOT_RUNNING' } })
    expect(await closeAcpSession(down, ID)).toBe(`${ID}: 503 HOST_NOT_RUNNING`)
    const broken: AcpCall = async () => Promise.reject(new Error('the pipe broke'))
    expect(await closeAcpSession(broken, ID)).toBe(`${ID}: the pipe broke`)
  })
})

// G2 (fix round 2, the person's rule "same as Claude"): an ACP session started from a shell or by an agent gets a tab in the
// background, as a Claude/Codex session started that way gets one through session:created. Taken from what the 3 s look
// already lists: a running session this window never had a tab for. Never one the window had a tab for (closed ones
// included, so none is opened twice and none the person closed comes back), never one that ended or is ending.
describe('acpTabsToAdopt', () => {
  it('takes each running session the window never had a tab for, through the folder it was listed through', () => {
    const rows = acpRowsOf([
      row(),
      row({ id: 'acp_00000000000b', cwd: 'D:/b' }),
      row({ id: 'acp_00000000000c', alive: false, lifecycle: 'disconnected' }),
      row({ id: 'acp_00000000000d', lifecycle: 'closing' }),
      row({ id: 'acp_00000000000e', alive: false, lifecycle: 'closed' }),
      row({ id: 'acp_00000000000f', alive: false, lifecycle: 'failed' })
    ])
    const known = new Map(rows.map((r) => [r.id, { row: r, route: 'D:/p' }]))
    expect(acpTabsToAdopt(known, new Set())).toEqual([acpTabOf(rows[0], 'D:/p'), acpTabOf(rows[1], 'D:/p')])
    expect(acpTabsToAdopt(known, new Set(['acp_0123456789ab'])).map((t) => t.id)).toEqual(['acp_00000000000b'])
    expect(acpTabsToAdopt(known, new Set(['acp_0123456789ab', 'acp_00000000000b']))).toEqual([])
    expect(acpTabsToAdopt(new Map(), new Set())).toEqual([])
  })
})

// Release step 7, Task 2: a chat session's tab renamed as a Claude tab is. The Host keeps the name (`customTitle`, Task 1),
// and its row's title is that name while one is set; the tab shows it alone, keeps the session's own title to show again
// once it is cleared, and marks the tab while the session waits on the person (a card), as an agent terminal's tab is.
describe('a chat session’s name and its needs-you mark', () => {
  const base: AcpTabRef = { id: 'acp_0123456789ab', route: 'D:/p', cwd: 'D:/p', title: 'Fix', agentName: 'Gemini CLI', alive: true, lifecycle: 'ready' }

  it('agentTabTitle names a tab by the name a person gave it first', () => {
    expect(agentTabTitle({ ...base, customTitle: 'README 정리' })).toBe('README 정리')
    expect(agentTabTitle({ ...base, title: null, customTitle: 'README 정리' })).toBe('README 정리')
    expect(agentTabTitle({ ...base, customTitle: null })).toBe('Fix')
    expect(agentTabTitle({ ...base, customTitle: '' })).toBe('Fix')
  })

  it('a row carries the name, and a row without one has none', () => {
    const [named] = acpRowsOf([row({ title: 'README 정리', customTitle: 'README 정리' })])
    expect(acpTabOf(named, 'D:/p')).toMatchObject({ title: 'README 정리', customTitle: 'README 정리' })
    const [plain] = acpRowsOf([row({ title: 'Fix' })])
    expect(acpTabOf(plain, 'D:/p').customTitle ?? null).toBeNull()
    const [odd] = acpRowsOf([row({ customTitle: 3 })])
    expect(acpTabOf(odd, 'D:/p').customTitle ?? null).toBeNull()
  })

  it('a row with a name keeps the tab’s own title, and the name is a change the tab takes', () => {
    const [named] = acpRowsOf([row({ title: 'README 정리', customTitle: 'README 정리' })])
    const next = withAcpRow(base, named)
    expect(next).toMatchObject({ customTitle: 'README 정리', title: 'Fix', route: 'D:/p' })
    expect(sameAcpTab(base, next)).toBe(false)
    const [plain] = acpRowsOf([row({ title: 'Fix' })])
    expect(withAcpRow(next, plain)).toEqual(acpTabOf(plain, 'D:/p'))
  })

  it('the watch gives a tab its name and keeps its title', async () => {
    const updates: AcpTabRef[] = []
    const callOf = (): AcpCall => async () => ({ status: 200, body: [row({ title: 'README 정리', customTitle: 'README 정리' })] })
    await watchAcpSessions({ tabs: [base], routes: [], seen: new Map(), callOf, stopped: () => false, onUpdate: (t) => updates.push(t), onStatus: () => {}, onWaiting: () => {} })
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ customTitle: 'README 정리', title: 'Fix' })
  })

  it('marks a live session waiting on the person, and never an ended one', () => {
    expect(acpTabNeedsYou(base, 'waiting')).toBe('permission')
    expect(acpTabNeedsYou({ ...base, lifecycle: 'awaitingApproval' }, 'waiting')).toBe('permission')
    expect(acpTabNeedsYou(base, 'working')).toBeNull()
    expect(acpTabNeedsYou(base, 'unknown')).toBeNull()
    expect(acpTabNeedsYou(base, undefined)).toBeNull()
    expect(acpTabNeedsYou({ ...base, alive: false }, 'waiting')).toBeNull()
    expect(acpTabNeedsYou({ ...base, lifecycle: 'closed' }, 'waiting')).toBeNull()
    expect(acpTabNeedsYou({ ...base, lifecycle: 'failed', alive: false }, 'waiting')).toBeNull()
  })
})

describe('acpRefusalMessage agent launch refusals', () => {
  it('says a missing secret with the agent and the names', () => {
    expect(acpRefusalMessage({ status: 409, body: { code: 'AGENT_SECRET_MISSING', agent: 'My Agent', details: { registrationId: 'ext_0000000a', missing: ['K', 'L'] } } }, {})).toEqual({
      key: 'agents.refusal.secretMissing', params: { agent: 'My Agent', names: 'K, L' }
    })
  })
  it('says an unconfirmed agent and an unreadable confirmation (a 424 that is not the agent failing)', () => {
    expect(acpRefusalMessage({ status: 409, body: { code: 'AGENT_UNTRUSTED', agent: 'My Agent' } }, {})).toEqual({ key: 'agents.refusal.untrusted', params: { agent: 'My Agent' } })
    expect(acpRefusalMessage({ status: 424, body: { code: 'AGENT_TRUST_UNAVAILABLE' } }, { agent: 'Mine' })).toEqual({ key: 'agents.refusal.unavailable', params: { agent: 'Mine' } })
  })
})
