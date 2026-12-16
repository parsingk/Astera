// Sending to an Antigravity or OpenCode session from the editor, the problems list and the browser (release step 7, Task
// 4). The person's answer: a send to a busy agent session is held and put in when it is free, one per session, the newest
// in place of the one waiting, and none once the tab closes or the session ends. Spec §2: nothing reaches an agent while
// its confirmation prompt shows, so where it stands is read again at the moment a held send goes. Mutation: deliver while
// the agent is not free, deliver a held send twice, keep a send the session's end dropped, paste at a prompt, or change
// what a Claude/Codex send does, and this fails.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOGS, LANGS, t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import { draftOf, forgetDraft, keepDraft } from '../components/conversation/drafts'
import {
  acpSendNow,
  agentSendAnswer,
  agentSendName,
  agentSendTargets,
  agentTerminalSendNow,
  createAgentSendHold,
  pasteWhenFree,
  takeHeldText,
  withHeldText,
  type AgentSendNow,
  type AgentSendOutcome,
  type HeldSend
} from './agentSendHold'
import type { AgentTerminalTab } from './agentTerminals'
import type { AcpTabRef } from './acpSessions'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (f: string): string => readFileSync(path.join(here, f), 'utf8')
const ko = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)

const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'
const item = (text: string, submit = false): HeldSend => ({ text, submit })
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** A hold whose deliveries answer from `answers` in turn (the last one again once they run out). */
function rig(answers: AgentSendOutcome[] = ['sent']) {
  const delivered: Array<[string, HeldSend]> = []
  const said: Array<[string, string]> = []
  let n = 0
  const hold = createAgentSendHold({
    deliver: async (id, it) => {
      delivered.push([id, it])
      return answers[Math.min(n++, answers.length - 1)]
    },
    notify: (id, what) => void said.push([id, what])
  })
  return { hold, delivered, said }
}

describe('createAgentSendHold', () => {
  it('puts a send in at once while the agent is free', async () => {
    const r = rig()
    r.hold.send(AGT, item('a'), true)
    await flush()
    expect(r.delivered).toEqual([[AGT, item('a')]])
    expect(r.said).toEqual([[AGT, 'sent']])
  })

  // Fix round 1: only a delivery made inside the person's own send may bring its tab forward; one made on a later state
  // (a held send landing minutes after the click) must not move the view or the keyboard
  it("tells a delivery whether it runs at the person's send or later", async () => {
    const at: Array<[string, boolean]> = []
    let release: (v: AgentSendOutcome) => void = () => {}
    const answers: AgentSendOutcome[] = ['busy', 'sent']
    let n = 0
    const hold = createAgentSendHold({
      deliver: (_id, it, atSend) => {
        at.push([it.text, atSend])
        if (it.text === 'c') return new Promise((r) => (release = r))
        return Promise.resolve(it.text === 'a' ? answers[n++] : 'sent')
      },
      notify: () => {}
    })
    // At the send: `a` finds the agent busy and is held; the free state that follows is later
    hold.send(AGT, item('a'), true)
    await flush()
    hold.state(AGT, true)
    await flush()
    // Held from the start, then free: later
    hold.send(ACP, item('b'), false)
    hold.state(ACP, true)
    await flush()
    // One that waited behind one going: later
    hold.send('agt_ffffffffffff', item('c'), true)
    hold.send('agt_ffffffffffff', item('d'), true)
    release('sent')
    await flush()
    expect(at).toEqual([
      ['a', true],
      ['a', false],
      ['b', false],
      ['c', true],
      ['d', false]
    ])
  })

  it('holds a send while the agent is not free, and says so', async () => {
    const r = rig()
    r.hold.send(AGT, item('a'), false)
    await flush()
    expect(r.delivered).toEqual([])
    expect(r.said).toEqual([[AGT, 'held']])
  })

  it('keeps one per session: a second send replaces the one held, and only the newest goes, once', async () => {
    const r = rig()
    r.hold.send(AGT, item('a'), false)
    r.hold.send(AGT, item('b', true), false)
    expect(r.said).toEqual([
      [AGT, 'held'],
      [AGT, 'replaced']
    ])
    r.hold.state(AGT, false)
    await flush()
    expect(r.delivered).toEqual([])
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toEqual([[AGT, item('b', true)]])
    expect(r.said.at(-1)).toEqual([AGT, 'sent'])
    r.hold.state(AGT, true)
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toHaveLength(1)
  })

  it.each<AgentSendOutcome>(['prompt', 'busy'])('keeps a send held when its delivery answers %s, and puts it in at the next free state', async (answer) => {
    const r = rig([answer, 'sent'])
    r.hold.send(AGT, item('a'), true)
    await flush()
    expect(r.delivered).toHaveLength(1)
    // Put in now was the plan; it waits instead, and that is said once
    expect(r.said).toEqual([[AGT, 'held']])
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toEqual([
      [AGT, item('a')],
      [AGT, item('a')]
    ])
    expect(r.said).toEqual([
      [AGT, 'held'],
      [AGT, 'sent']
    ])
  })

  it('a held send that is answered busy again is not said again', async () => {
    const r = rig(['busy', 'sent'])
    r.hold.send(AGT, item('a'), false)
    r.hold.state(AGT, true)
    await flush()
    r.hold.state(AGT, true)
    await flush()
    expect(r.said).toEqual([
      [AGT, 'held'],
      [AGT, 'sent']
    ])
  })

  it('a delivery that throws keeps the send held', async () => {
    const said: string[] = []
    let calls = 0
    const hold = createAgentSendHold({
      deliver: async () => {
        calls += 1
        if (calls === 1) throw new Error('boom')
        return 'sent'
      },
      notify: (_id, what) => void said.push(what)
    })
    hold.send(AGT, item('a'), true)
    await flush()
    expect(said).toEqual(['held'])
    hold.state(AGT, true)
    await flush()
    expect(said).toEqual(['held', 'sent'])
  })

  it('drops a held send when the tab closes or the session ends, and a later free state puts nothing in', async () => {
    const r = rig()
    r.hold.send(AGT, item('a'), false)
    r.hold.drop(AGT)
    expect(r.said).toEqual([
      [AGT, 'held'],
      [AGT, 'dropped']
    ])
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toEqual([])
    // Nothing held: nothing to say
    r.hold.drop(AGT)
    r.hold.drop('agt_ffffffffffff')
    expect(r.said).toHaveLength(2)
  })

  it('a send held for a tab that closes is dropped without a word', async () => {
    const r = rig()
    r.hold.send(AGT, item('a'), false)
    r.hold.drop(AGT, 'closed')
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toEqual([])
    expect(r.said).toEqual([[AGT, 'held']])
  })

  it('a send held for a session that ends is dropped and said', () => {
    const r = rig()
    r.hold.send(AGT, item('a'), false)
    r.hold.drop(AGT, 'ended')
    expect(r.said).toEqual([
      [AGT, 'held'],
      [AGT, 'dropped']
    ])
  })

  it('a send going when its tab closes is not held again, and nothing is said', async () => {
    let release: (v: AgentSendOutcome) => void = () => {}
    const delivered: string[] = []
    const said: string[] = []
    const hold = createAgentSendHold({
      deliver: (_id, it) => {
        delivered.push(it.text)
        return new Promise((r) => (release = r))
      },
      notify: (_id, what) => void said.push(what)
    })
    hold.send(AGT, item('a'), true)
    hold.drop(AGT, 'closed')
    release('busy')
    await flush()
    hold.state(AGT, true)
    await flush()
    expect(delivered).toEqual(['a'])
    expect(said).toEqual([])
  })

  it('drops a send whose session is gone when it goes', async () => {
    const r = rig(['gone'])
    r.hold.send(AGT, item('a'), true)
    await flush()
    expect(r.said).toEqual([[AGT, 'dropped']])
    r.hold.state(AGT, true)
    await flush()
    expect(r.delivered).toHaveLength(1)
  })

  it('never puts two in at once for one session, and keeps each session apart', async () => {
    let release: (v: AgentSendOutcome) => void = () => {}
    const delivered: string[] = []
    const said: Array<[string, string]> = []
    const hold = createAgentSendHold({
      deliver: (id, it) => {
        delivered.push(`${id}:${it.text}`)
        return id === AGT && it.text === 'a' ? new Promise((r) => (release = r)) : Promise.resolve('sent')
      },
      notify: (id, what) => void said.push([id, what])
    })
    hold.send(AGT, item('a'), true)
    hold.send(ACP, item('c'), true)
    // While `a` goes, a newer send for the same session waits for it
    hold.send(AGT, item('b'), true)
    hold.state(AGT, true)
    await flush()
    expect(delivered).toEqual([`${AGT}:a`, `${ACP}:c`])
    release('sent')
    await flush()
    // `a` went in; `b` follows, the agent being free when last heard of
    expect(delivered).toEqual([`${AGT}:a`, `${ACP}:c`, `${AGT}:b`])
    expect(said).toEqual([
      [AGT, 'held'],
      [ACP, 'sent'],
      [AGT, 'sent'],
      [AGT, 'sent']
    ])
  })

  it('a send that waited behind one going is not put in when the agent was last heard busy', async () => {
    let release: (v: AgentSendOutcome) => void = () => {}
    const delivered: string[] = []
    const hold = createAgentSendHold({
      deliver: (_id, it) => {
        delivered.push(it.text)
        return it.text === 'a' ? new Promise((r) => (release = r)) : Promise.resolve('sent')
      },
      notify: () => {}
    })
    hold.send(AGT, item('a'), true)
    hold.send(AGT, item('b'), false)
    release('sent')
    await flush()
    expect(delivered).toEqual(['a'])
    hold.state(AGT, true)
    await flush()
    expect(delivered).toEqual(['a', 'b'])
  })

  it('a send the tab closed under while it went is not held again', async () => {
    let release: (v: AgentSendOutcome) => void = () => {}
    const delivered: string[] = []
    const said: string[] = []
    const hold = createAgentSendHold({
      deliver: (_id, it) => {
        delivered.push(it.text)
        return new Promise((r) => (release = r))
      },
      notify: (_id, what) => void said.push(what)
    })
    hold.send(AGT, item('a'), true)
    hold.drop(AGT)
    release('busy')
    await flush()
    hold.state(AGT, true)
    await flush()
    expect(delivered).toEqual(['a'])
    expect(said).toEqual(['dropped'])
  })
})

describe('where an agent session stands for a send', () => {
  const term = (over: Partial<AgentTerminalTab> = {}): Pick<AgentTerminalTab, 'alive' | 'state' | 'prompt'> => ({ alive: true, state: 'waiting', prompt: null, ...over })
  const chat = (over: Partial<AcpTabRef> = {}): Pick<AcpTabRef, 'alive' | 'lifecycle'> => ({ alive: true, lifecycle: 'ready', ...over })

  it('an agent terminal is free only while alive, waiting and showing no prompt', () => {
    expect(agentTerminalSendNow(term())).toBe<AgentSendNow>('free')
    expect(agentTerminalSendNow(term({ prompt: 'permission' }))).toBe('prompt')
    expect(agentTerminalSendNow(term({ prompt: 'question' }))).toBe('prompt')
    expect(agentTerminalSendNow(term({ state: 'working', prompt: 'permission' }))).toBe('prompt')
    expect(agentTerminalSendNow(term({ state: 'working' }))).toBe('busy')
    expect(agentTerminalSendNow(term({ state: 'unknown' }))).toBe('busy')
    // A state merely not known yet (no report so far) is held; only a session the Host says reports none is refused at once
    expect(agentTerminalSendNow(term({ state: 'unknown', statusless: undefined }))).toBe('busy')
    expect(agentTerminalSendNow(term({ state: 'unknown', statusless: true }))).toBe<AgentSendNow>('none')
    expect(agentTerminalSendNow(term({ state: 'waiting', statusless: true }))).toBe('none')
    expect(agentTerminalSendNow(term({ statusless: true, alive: false }))).toBe('gone')
    expect(agentTerminalSendNow(term({ alive: false }))).toBe('gone')
    expect(agentTerminalSendNow(undefined)).toBe('gone')
  })

  it('a chat is free only while alive and ready; a card is its prompt', () => {
    expect(acpSendNow(chat())).toBe<AgentSendNow>('free')
    expect(acpSendNow(chat({ lifecycle: 'awaitingApproval' }))).toBe('prompt')
    expect(acpSendNow(chat({ lifecycle: 'running' }), 'waiting')).toBe('prompt')
    expect(acpSendNow(chat({ lifecycle: 'running' }))).toBe('busy')
    expect(acpSendNow(chat({ lifecycle: 'starting', alive: false }))).toBe('busy')
    expect(acpSendNow(chat({ lifecycle: 'ready', alive: false }))).toBe('busy')
    expect(acpSendNow(chat({ lifecycle: null }))).toBe('busy')
    for (const lifecycle of ['closing', 'closed', 'failed'] as const) expect(acpSendNow(chat({ lifecycle })), lifecycle).toBe('gone')
    expect(acpSendNow(chat({ lifecycle: null, alive: false }))).toBe('gone')
    expect(acpSendNow(undefined)).toBe('gone')
  })
})

describe('the targets an agent session offers', () => {
  const terminal = (over: Partial<AgentTerminalTab> = {}): AgentTerminalTab => ({
    key: `session:${AGT}`,
    sessionId: AGT,
    termId: AGT,
    name: 'OpenCode',
    preset: 'opencode',
    cwd: 'D:/p',
    title: 'Fix the build',
    alive: true,
    state: 'waiting',
    prompt: null,
    route: 'D:/p',
    ...over
  })
  const chat = (over: Partial<AcpTabRef> = {}): AcpTabRef => ({
    id: ACP,
    route: 'D:/p',
    cwd: 'D:/p',
    title: 'Review',
    agentName: 'Antigravity',
    alive: true,
    lifecycle: 'ready',
    ...over
  })

  it('names each by its name, else its title, with its registration label; terminals, then chats', () => {
    const got = agentSendTargets({ terminals: [terminal({ customTitle: 'Mine' })], chats: [chat()], status: {}, t: ko })
    expect(got).toEqual([
      { id: AGT, title: 'Mine', account: 'OpenCode 계정', agent: 'OpenCode', chat: false, cwd: 'D:/p', route: 'D:/p', now: 'free', busy: false },
      { id: ACP, title: 'Review', account: 'Antigravity 계정', agent: 'Antigravity', chat: true, cwd: 'D:/p', route: 'D:/p', now: 'free', busy: false }
    ])
    expect(agentSendName(got[0])).toBe('Mine')
    expect(agentSendName(got[1])).toBe('Review')
  })

  it('an untitled one is named by its folder, as its tab is', () => {
    const [a, b] = agentSendTargets({ terminals: [terminal({ title: null, cwd: 'D:/work/app' })], chats: [chat({ title: null, cwd: 'D:/work/app' })], status: {}, t: ko })
    expect([a.title, b.title]).toEqual(['app', 'app'])
    expect(agentSendName(a)).toBe('app')
  })

  it('marks one working and one showing a prompt, and leaves out one that ended', () => {
    const got = agentSendTargets({
      terminals: [terminal({ state: 'working' }), terminal({ sessionId: 'agt_ffffffffffff', alive: false })],
      chats: [chat({ lifecycle: 'running' }), chat({ id: 'acp_ffffffffffff', lifecycle: 'closed' }), chat({ id: 'acp_eeeeeeeeeeee', lifecycle: 'awaitingApproval' })],
      status: { [ACP]: 'working', acp_eeeeeeeeeeee: 'waiting' },
      t: ko
    })
    expect(got.map((a) => [a.id, a.now, a.busy])).toEqual([
      [AGT, 'busy', true],
      [ACP, 'busy', true],
      ['acp_eeeeeeeeeeee', 'prompt', false]
    ])
  })

  it('none while no agent tab is open', () => {
    expect(agentSendTargets({ terminals: [], chats: [], status: {}, t: ko })).toEqual([])
  })
})

describe("the Host's answer to the browser's send", () => {
  const busy = (details: Record<string, unknown>) => ({ status: 409, body: { error: 'x', code: 'AGENT_BUSY', details } })

  it('reads each answer as the hold takes it', () => {
    expect(agentSendAnswer({ status: 200, body: { ok: true } })).toEqual({ outcome: 'sent', typed: false })
    for (const reason of ['working', 'unknown', 'not-ready']) expect(agentSendAnswer(busy({ reason })), reason).toEqual({ outcome: 'busy', typed: false })
    expect(agentSendAnswer(busy({ reason: 'prompt' }))).toEqual({ outcome: 'prompt', typed: false })
    expect(agentSendAnswer({ status: 409, body: { code: 'SESSION_ENDED' } })).toEqual({ outcome: 'gone', typed: false })
    expect(agentSendAnswer({ status: 404, body: { code: 'NOT_FOUND' } })).toEqual({ outcome: 'gone', typed: false })
  })

  it('a text already typed is never typed again: it is in, only its Enter was held back', () => {
    expect(agentSendAnswer(busy({ reason: 'prompt', typed: true }))).toEqual({ outcome: 'sent', typed: true })
    expect(agentSendAnswer(busy({ reason: 'working', typed: true }))).toEqual({ outcome: 'sent', typed: true })
    expect(agentSendAnswer({ status: 409, body: { code: 'SESSION_ENDED', details: { typed: true } } })).toEqual({ outcome: 'gone', typed: true })
  })

  it('an answer it does not know is a refusal of its own', () => {
    expect(agentSendAnswer({ status: 503, body: { code: 'HOST_NOT_RUNNING' } })).toBeNull()
    expect(agentSendAnswer({ status: 403, body: { code: 'FOLDER_UNKNOWN' } })).toBeNull()
    expect(agentSendAnswer({ status: 400, body: { code: 'EMPTY_TEXT' } })).toBeNull()
    expect(agentSendAnswer({ status: 409, body: null })).toBeNull()
  })
})

describe('pasteWhenFree', () => {
  const run = (nows: AgentSendNow[], lands: boolean[], tries = 5) => {
    const pasted: number[] = []
    let n = 0
    let p = 0
    const done = pasteWhenFree({
      now: () => nows[Math.min(n++, nows.length - 1)],
      paste: () => {
        pasted.push(p)
        return lands[Math.min(p++, lands.length - 1)]
      },
      wait: async () => {},
      tries
    })
    return { done, pasted }
  }

  it('pastes once the agent is free, and says it went in', async () => {
    const r = run(['free'], [true])
    expect(await r.done).toBe('sent')
    expect(r.pasted).toHaveLength(1)
  })

  it.each<AgentSendNow>(['prompt', 'busy', 'gone'])('never pastes while the agent reads %s at the moment of the paste', async (now) => {
    const r = run([now], [true])
    expect(await r.done).toBe(now)
    expect(r.pasted).toEqual([])
  })

  it('tries again while the input is not there yet, reading the agent again before each paste', async () => {
    const landed = run(['free', 'free', 'free'], [false, false, true])
    expect(await landed.done).toBe('sent')
    expect(landed.pasted).toHaveLength(3)
    const prompted = run(['free', 'prompt'], [false, true])
    expect(await prompted.done).toBe('prompt')
    expect(prompted.pasted).toHaveLength(1)
  })

  it('gives up as busy when the input never takes it', async () => {
    const r = run(['free'], [false], 4)
    expect(await r.done).toBe('busy')
    expect(r.pasted).toHaveLength(4)
  })
})

describe('the words', () => {
  const KEYS = ['context.preview.promptOpen', 'context.preview.heldUntilFree', 'context.preview.heldReplaced', 'context.preview.heldDropped'] as const

  it('are in en, ko, ja and es, with no CLI and no sentence dash', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      for (const key of KEYS) {
        expect(m[key]?.trim(), `${lang} ${key}`).toBeTruthy()
        expect(m[key], `${lang} ${key}`).not.toMatch(/\bCLI\b/)
        expect(m[key], `${lang} ${key}`).not.toMatch(/\s[—–-]\s|[—–]/)
      }
    }
  })

  it('say in Korean what the person was told', () => {
    expect(ko('context.preview.promptOpen')).toBe('확인 창이 떠 있음')
    expect(ko('context.preview.heldUntilFree')).toBe('일이 끝나면 넣습니다')
    expect(ko('context.preview.heldDropped')).toBe('세션이 끝나 넣지 못했습니다')
  })
})

describe('the wiring', () => {
  const app = read('../App.tsx')
  const slice = (from: string, to: string, src = app): string => {
    const start = src.indexOf(from)
    expect(start, from).toBeGreaterThan(-1)
    const end = src.indexOf(to, start)
    expect(end, to).toBeGreaterThan(start)
    return src.slice(start, end)
  }

  it('App holds one hold for the window, its delivery and words set where they can read the tabs', () => {
    expect(app).toMatch(/const \[agentSendHold\] = useState\(\(\) =>\s*createAgentSendHold\(\{\s*deliver: \(id, item, atSend\) => agentSendDeliverRef\.current\(id, item, atSend\),\s*notify: \(id, what\) => agentSendNotifyRef\.current\(id, what\)\s*\}\)\s*\)/)
    expect(app).toContain('agentSendDeliverRef.current = deliverAgentSend')
    expect(app).toContain('agentSendNotifyRef.current = sayAgentSend')
  })

  it("feeds the hold from main's pushes and the chats' look, and drops at a tab's close and a session's end", () => {
    const state = slice("window.api.on('agentTerminal:state'", 'return () => {')
    expect(state).toMatch(/applyAgentState\(s\)\s*(?:\/\/[^\n]*\n\s*)*if \(!s\.alive\) agentSendHold\.drop\(s\.id\)\s*else agentSendHold\.state\(s\.id, agentTerminalSendNow\(s\) === 'free'\)/)
    const watch = slice('const known = await watchAcpSessions({', 'ACP_WATCH_MS)')
    expect(watch).toContain('acpTabsRef.current = acpTabsRef.current.map((a) => (a.id === next.id ? next : a))')
    expect(watch).toMatch(/for \(const tab of acpTabsRef\.current\) \{\s*const now = known\.has\(tab\.id\) \? acpSendNow\(tab\) : 'busy'\s*if \(now === 'gone'\) agentSendHold\.drop\(tab\.id\)\s*else agentSendHold\.state\(tab\.id, now === 'free'\)/)
    expect(slice('const dropAcpTab = ', '\n  }\n')).toContain("agentSendHold.drop(id, 'closed')")
    // A held chat text waiting as its draft goes with its tab too (fix round 1)
    expect(slice('const dropAcpTab = ', '\n  }\n')).toContain('forgetDraft(id)')
    expect(slice('const dropAgentTab = ', '\n  }\n')).toContain("agentSendHold.drop(id, 'closed')")
  })

  it('the editor and the problems list offer the agent tabs after the Claude/Codex sessions, and put the text in through the hold, never submitted', () => {
    const open = slice('const openContextPreview = (', '\n  }\n')
    expect(open).toMatch(/const agents = agentSendTargets\(\{ terminals: agentTabsRef\.current, chats: acpTabsRef\.current, status: acpStatus, t \}\)\.filter\(\(a\) =>\s*sessionFits\(ref, \{ cwd: a\.cwd, alive: true \}\)\s*\)/)
    expect(open).toContain('if (fitting.length === 0 && agents.length === 0) {')
    expect(open).toMatch(/sessions: \[\s*\.\.\.fitting\.map\(\(s\) => \(\{/)
    expect(open).toMatch(/\.\.\.agents\.map\(\(a\) => \(\{ id: a\.id, title: a\.title, account: a\.account, chat: a\.chat, agent: false, agentTab: \{ prompt: a\.now === 'prompt' \} \}\)\)\s*\]/)
    const attach = slice('const attachContext = ', '\n  }\n')
    const agent = slice('if (isAgentTerminalId(sessionId) || isAcpSessionId(sessionId)) {', '\n    }\n', attach)
    expect(agent).toContain("if (target.now === 'prompt') return 'waiting'")
    expect(agent).toContain("if (!target.chat && !sessionBus.canPaste(sessionId, p.text)) return 'notReady'")
    expect(agent).toContain("agentSendHold.send(sessionId, { text: p.text, submit: false }, target.now === 'free' || target.now === 'none')")
    expect(agent).not.toMatch(/pasteAndSubmit|submitInto|pasteInto/)
    // The file is read again first, for an agent as for a Claude session
    expect(attach.indexOf("return 'changed'")).toBeLessThan(attach.indexOf('isAgentTerminalId(sessionId)'))
    // A prompt that opened after the preview did disables its row as it shows
    expect(app).toMatch(/sessions=\{contextPreview\.sessions\.map\(\(s\) => \(s\.agentTab \? \{ \.\.\.s, agentTab: \{ prompt: agentSendTargetNow\(s\.id\)\?\.now === 'prompt' \} \} : s\)\)\}/)
  })

  it('the browser offers them after the Claude/Codex sessions and submits through the hold', () => {
    const send = slice('onSendToSession={(sessionId, text) => {', '\n        }}\n')
    const agent = slice('if (isAgentTerminalId(sessionId) || isAcpSessionId(sessionId)) {', '\n          }\n', send)
    expect(agent).toContain("if (target.now === 'prompt') return 'waiting'")
    expect(agent).toContain("agentSendHold.send(sessionId, { text, submit: true }, target.now === 'free' || target.now === 'none')")
    expect(agent).toContain("return 'handed'")
    expect(agent).not.toMatch(/pasteAndSubmit|pasteInto/)
    // A Claude/Codex session's send is as it was
    expect(send).toContain("if (!sessionBus.pasteAndSubmit(sessionId, text)) return 'no-terminal'")
    // Fix round 1: in the form of a Claude row there, `{● }{title}`: the name, else the title, else the registration label
    expect(app).toMatch(/\.\.\.agentSendTargets\(\{ terminals: agentTabs, chats: acpTabs, status: acpStatus, t \}\)\s*\.filter\(\(a\) => a\.cwd === b\.projectRoot\)\s*\.map\(\(a\) => \(\{ id: a\.id, title: agentSendName\(a\), busy: a\.busy, prompt: a\.now === 'prompt' \}\)\)/)
    expect(app).not.toContain('agentSendLabel')
    expect(app).toMatch(/\.filter\(\(s\) => s\.cwd === b\.projectRoot && s\.status !== 'exited'\)\s*\.map\(\(s\) => \(\{ id: s\.id, title: s\.title, busy: busy\[s\.id\] === true \}\)\)/)
  })

  it("a held send is read again as it goes: the editor's pasted as a Claude session's, the browser's by the Host's agent-send as the person's", () => {
    const deliver = slice('const deliverAgentSend = async (', '\n  }\n')
    expect(deliver).toMatch(/const deliverAgentSend = async \(id: string, item: HeldSend, atSend: boolean\): Promise<AgentSendOutcome> => \{/)
    expect(deliver).toMatch(/const target = agentSendTargetNow\(id\)\s*if \(target === null\) return 'gone'\s*(?:\/\/[^\n]*\n\s*)*if \(target\.now === 'none'\) \{[^}]*\}\s*if \(target\.now !== 'free'\) return target\.now/)
    expect(deliver).toMatch(/now: \(\) => agentSendTargetNow\(id\)\?\.now \?\? 'gone',\s*paste: \(\) => sessionBus\.pasteInto\(id, item\.text\)/)
    expect(deliver).toContain("localAcpCall(target.route)('agent-send', { id, text: item.text, by: 'person' })")
    expect(deliver).toContain('const answer = agentSendAnswer(r)')
    expect(deliver).not.toMatch(/pasteAndSubmit|submitInto|sessions\.write/)
    // Fix round 1: its tab comes forward only at the person's own send; a held send that lands later moves neither the
    // view nor the keyboard. A terminal's xterm pastes where it is; a chat's text waits as its draft.
    expect(deliver.match(/selectWorkbenchTab/g)).toHaveLength(2)
    expect(deliver.match(/if \(atSend\) selectWorkbenchTabRef\.current\(sessionTab\(id\)\)/g)).toHaveLength(2)
    expect(deliver).toMatch(/if \(atSend\) selectWorkbenchTabRef\.current\(sessionTab\(id\)\)\s*const outcome = await pasteWhenFree\(/)
    expect(deliver).toMatch(/if \(answer\.outcome === 'sent'\) \{\s*(?:\/\/[^\n]*\n\s*)*if \(atSend\) selectWorkbenchTabRef\.current\(sessionTab\(id\)\)/)
    expect(deliver).toMatch(/if \(!atSend && target\.chat\) \{\s*(?:\/\/[^\n]*\n\s*)*keepDraft\(id, withHeldText\(draftOf\(id\), item\.text\)\)\s*agentSendSaidRef\.current\.set\(id, t\('context\.preview\.attached', \{ name \}\)\)\s*return 'sent'\s*\}/)
    expect(deliver).not.toMatch(/focus\(|holdActivationFocus/)
    const say = slice('const sayAgentSend = (', '\n  }\n')
    expect(say).toContain("toast.info(t('context.preview.heldUntilFree'))")
    expect(say).toContain("toast.info(t('context.preview.heldReplaced'))")
    expect(say).toContain("toast.error(said ?? t('context.preview.heldDropped'))")
  })

  it('the browser pane disables a row showing a prompt, and leaves a handed send to the hold to speak of', () => {
    const pane = read('../components/BrowserPane.tsx')
    expect(pane).toContain('export type SessionChoice = { id: string; title: string; busy: boolean; prompt?: boolean }')
    expect(pane).toContain("onSendToSession: (sessionId: string, text: string) => 'sent' | 'waiting' | 'no-terminal' | 'handed'")
    expect(pane).toMatch(/label: `\$\{s\.busy \? '● ' : ''\}\$\{s\.title\}`,\s*onSelect: \(\) => sendTo\(s\.id\),\s*(?:\/\/[^\n]*\n\s*)*\.\.\.\(s\.prompt \? \{ disabled: true, title: t\('context\.preview\.promptOpen'\) \} : \{\}\)/)
    expect(pane).toContain("if (result === 'sent') toast.info(t('preview.design.sent', { name }))")
  })

  it("an agent terminal's xterm and a chat's composer take the paste, never an Enter", () => {
    const body = read('../components/TerminalBody.tsx')
    expect(body).toMatch(/if \(pasteId === undefined\) return\s*return sessionBus\.registerPaste\(/)
    expect(body).toContain('term.paste(stripControls(text).text)')
    expect(body).toContain("{ accepts: (text) => !/[\\r\\n]/.test(text) || termRef.current?.modes.bracketedPasteMode === true, submits: false }")
    expect(read('../components/AgentTerminalPane.tsx')).toContain('pasteId={tab.sessionId}')
    const chat = read('../components/conversation/AcpConversationPane.tsx')
    expect(chat).toContain('remote || readOnly ? undefined : sessionBus.registerPaste(sessionId, insertIntoComposer, { submits: false })')
    expect(chat).toMatch(/if \(!input \|\| input\.disabled\) return false;\s*input\.focus\(\);\s*(?:\/\/[^\n]*\n\s*)*if \(document\.activeElement !== input\) return false;\s*return document\.execCommand\("insertText", false, text\);/)
  })

  // Fix round 1: a chat's held text that landed while its composer was not there waits as the chat's draft
  // (conversation/drafts.ts). The pane puts it in once, and only into a composer that already has the focus (the thread's
  // own autoFocus as the tab opens, or the person's click), at its end; it never focuses anything for it.
  it("a chat's held text reaches its composer once, when the person is in it", () => {
    const chat = read('../components/conversation/AcpConversationPane.tsx')
    expect(chat).toContain('import { draftOf, forgetDraft } from "./drafts";')
    const take = slice('const takeHeldDraft = useCallback(', '}, [sessionId]);', chat)
    expect(take).toMatch(/const input = paneRef\.current\?\.querySelector\("textarea"\) \?\? null;\s*return takeHeldText\(\{\s*held: draftOf\(sessionId\),\s*input,\s*focused: input !== null && document\.activeElement === input,\s*insert: \(text\) => document\.execCommand\("insertText", false, text\),\s*forget: \(\) => forgetDraft\(sessionId\)\s*\}\);/)
    expect(take).not.toContain('focus(')
    const effect = slice('// The held text waits for the composer', '}, [remote, readOnly, takeHeldDraft]);', chat)
    expect(effect).toContain('if (remote || readOnly) return;')
    expect(effect).toContain('pane.addEventListener("focusin", onFocus);')
    expect(effect).toContain('pane.removeEventListener("focusin", onFocus);')
    expect(effect).not.toContain('focus()')
  })
})

describe('takeHeldText', () => {
  const ID = 'acp_take0000000'
  const composer = (value: string, disabled = false) => {
    const box = { value, disabled, caret: -1, setSelectionRange: (a: number) => void (box.caret = a) }
    return box
  }
  const insertInto = (box: { value: string; caret: number }, log: string[]) => (text: string) => {
    log.push(text)
    box.value = box.value.slice(0, box.caret) + text + box.value.slice(box.caret)
    return true
  }

  it("puts a chat's held text into its focused composer once, at the end of what is written, and never again", () => {
    forgetDraft(ID)
    keepDraft(ID, withHeldText(draftOf(ID), 'ctx one'))
    keepDraft(ID, withHeldText(draftOf(ID), 'ctx two'))
    const box = composer('mine')
    const log: string[] = []
    const take = () => takeHeldText({ held: draftOf(ID), input: box, focused: true, insert: insertInto(box, log), forget: () => forgetDraft(ID) })
    expect(take()).toBe(true)
    expect(box.value).toBe('mine\n\nctx one\n\nctx two')
    expect(draftOf(ID)).toBe('')
    // The next entry into it, or a second mount, finds nothing left
    expect(take()).toBe(true)
    expect(log).toEqual(['\n\nctx one\n\nctx two'])
  })

  it('waits, keeping it, while there is no composer, it is shut, it has not the focus, or the insert did not land', () => {
    forgetDraft(ID)
    keepDraft(ID, 'ctx')
    const log: string[] = []
    const forget = () => forgetDraft(ID)
    expect(takeHeldText({ held: draftOf(ID), input: null, focused: false, insert: () => true, forget })).toBe(false)
    const shut = composer('', true)
    expect(takeHeldText({ held: draftOf(ID), input: shut, focused: true, insert: insertInto(shut, log), forget })).toBe(false)
    const away = composer('')
    expect(takeHeldText({ held: draftOf(ID), input: away, focused: false, insert: insertInto(away, log), forget })).toBe(false)
    expect(takeHeldText({ held: draftOf(ID), input: composer(''), focused: true, insert: () => false, forget })).toBe(false)
    expect(log).toEqual([])
    expect(draftOf(ID)).toBe('ctx')
    // Nothing held: nothing to do
    forgetDraft(ID)
    expect(takeHeldText({ held: draftOf(ID), input: null, focused: false, insert: () => true, forget })).toBe(true)
  })
})

describe('withHeldText', () => {
  it('is the held text alone in an empty draft or composer, else after what is there with a blank line between', () => {
    expect(withHeldText('', 'ctx')).toBe('ctx')
    expect(withHeldText('  \n', 'ctx')).toBe('  \nctx')
    expect(withHeldText('mine', 'ctx')).toBe('mine\n\nctx')
    expect(withHeldText('mine\n', 'ctx')).toBe('mine\n\nctx')
    expect(withHeldText('a\n\nb', 'c')).toBe('a\n\nb\n\nc')
  })
})
