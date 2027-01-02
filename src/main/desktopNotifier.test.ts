import { describe, it, expect } from 'vitest'
import type { RollStateEvent, SessionInfo } from '../core/types'
import { DESKTOP_NOTIFY_DEFAULTS, readDesktopNotify, type DesktopNotifySettings } from '../core/notify/settings'
import { DesktopNotifier, type DesktopShowRequest } from './desktopNotifier'
import { createAttentionState, type AttentionState } from '../core/sessions/attention'
import { TerminalManager } from './terminalManager'
import { agentTerminalNameOf, createAgentTerminalStates } from './agentTerminals'
import type { HostMessage } from '../core/host/protocol'
import type { PtyLike } from '../core/sessions/pty'

const session = (id: string): SessionInfo => ({
  id,
  accountId: 'main',
  cwd: 'D:/work',
  status: 'running',
  title: `session ${id}`
})

/** What every existing test in this file drives — the same surface `DesktopNotifier` itself exposes,
 *  so no test body has to change to route through the feed below. */
interface HarnessNotifier {
  onHookEvent: (sessionId: string, payload: unknown) => void
  onRollState: (ev: RollStateEvent) => void
  setActiveSession: (sessionId: string | null) => void
  announceOffline: (count: number, sessionId?: string) => void
  remoteInputNeeded: (key: string, title: string | null) => void
  pluginRevoked: (name: string, version: string) => void
  pluginsCrashLoop: () => void
}

interface Harness {
  notifier: HarnessNotifier
  shown: DesktopShowRequest[]
  focused: { value: boolean }
  attention: AttentionState
}

function harness(flags: Partial<DesktopNotifySettings> = {}, sessions = ['s1', 's2']): Harness {
  const shown: DesktopShowRequest[] = []
  const focused = { value: false }
  // The real state (core/sessions/attention.ts), not a stub. `DesktopNotifier` subscribes to it in its own
  // constructor and fires on the TRANSITION into `waiting` (see that constructor's comment) — a stub
  // that just returned canned values would not exercise the thing several tests below need to prove:
  // that a specific sequence of hook events produces the right number of transitions, not the right
  // number of Notification payloads.
  const attention = createAttentionState()
  const real = new DesktopNotifier({
    settings: { getDesktopNotify: () => ({ ...DESKTOP_NOTIFY_DEFAULTS, ...flags }) },
    isFocused: () => focused.value,
    getSession: (id) => (sessions.includes(id) ? session(id) : null),
    lang: () => 'en',
    show: (req) => shown.push(req),
    attention
  })
  const notifier: HarnessNotifier = {
    // Feeds the shared state the same way index.ts's dedicated tap does. `real` already subscribed to
    // this same `attention` instance in its constructor, so this alone is enough to drive a
    // notification — there is no separate `real.onHookEvent` to call any more (see desktopNotifier.ts:
    // the whole method went away with the per-event read it existed for).
    onHookEvent: (sessionId, payload) => attention.onHookEvent(sessionId, payload),
    onRollState: (ev) => real.onRollState(ev),
    setActiveSession: (sessionId) => real.setActiveSession(sessionId),
    announceOffline: (count, sessionId) => real.announceOffline(count, sessionId),
    remoteInputNeeded: (key, title) => real.remoteInputNeeded(key, title),
    pluginRevoked: (name, version) => real.pluginRevoked(name, version),
    pluginsCrashLoop: () => real.pluginsCrashLoop()
  }
  return { notifier, shown, focused, attention }
}

const roll = (over: Partial<RollStateEvent> = {}): RollStateEvent => ({
  sessionId: 's1',
  state: 'waiting',
  nextRetryAt: '2026-09-02T13:00:00.000Z',
  scope: 'session',
  ...over
})

describe('DesktopNotifier — the three events', () => {
  it('input needed fires on a Notification hook, and is on by default', () => {
    const h = harness()
    // A payload with no notification_type at all and no idle wording is an unknown kind — it errs
    // toward notifying, the same direction core/hooks/notification takes.
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  it('waiting on a limit fires on a waiting roll state, and is on by default', () => {
    const h = harness()
    h.notifier.onRollState(roll())
    expect(h.shown.map((s) => s.event)).toEqual(['limitWaiting'])
  })

  // A limit judged from usage alone (manual) resumes nothing — the notice must not say it waits to resume
  // (2026-10-19). Same event and the same switch, a different sentence.
  it('a waiting judged from usage alone says nothing resumes automatically', () => {
    const h = harness()
    h.notifier.onRollState(roll({ manual: true }))
    expect(h.shown.map((s) => [s.event, s.body])).toEqual([['limitWaiting', 'Stopped on a limit; nothing resumes automatically']])
  })

  it('account switched is off by default and fires once enabled', () => {
    const off = harness()
    off.notifier.onRollState(roll({ state: 'switching', accountLabel: 'spare' }))
    expect(off.shown).toHaveLength(0)

    const on = harness({ accountSwitched: true })
    on.notifier.onRollState(roll({ state: 'switching', accountLabel: 'spare' }))
    expect(on.shown.map((s) => s.event)).toEqual(['accountSwitched'])
    expect(on.shown[0].body).toContain('spare')
  })

  it('each of the three is silent with its own flag off', () => {
    const h = harness({
      inputNeeded: false,
      limitWaiting: false,
      accountSwitched: false
    })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    h.notifier.onRollState(roll())
    h.notifier.onRollState(roll({ state: 'switching', accountLabel: 'spare' }))
    expect(h.shown).toHaveLength(0)
  })

  // The two events the capture records for `astera sessions list` are no desktop event either.
  it('UserPromptSubmit and StopFailure show nothing', () => {
    const h = harness({ accountSwitched: true })
    h.notifier.onHookEvent('s1', { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'StopFailure', error: 'rate_limit' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse', tool_use_id: 't1' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'UserPromptSubmit', prompt: 'again' })
    expect(h.shown).toHaveLength(0)
  })

  // A turn an API error ended is a turn end (StopFailure fires instead of Stop). It shows nothing
  // itself, like Stop, but it has to put the session back to idle: otherwise a `waiting` it left
  // standing swallows the next prompt, which is then no transition into `waiting` and fires nothing.
  it('after a turn ended by an API error, the next prompt fires again', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse', tool_use_id: 't1' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
    h.notifier.onHookEvent('s1', {
      session_id: 'cc-1',
      transcript_path: 'D:/t.jsonl',
      cwd: 'D:/work',
      hook_event_name: 'StopFailure',
      error: 'authentication_failed',
      last_assistant_message: 'Invalid API key · Please run /login'
    })
    expect(h.shown).toHaveLength(1) // the error itself is no desktop event
    // An MCP server's question comes with no PreToolUse in front of it, so nothing but the turn end
    // can have taken the session out of `waiting` before it.
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'elicitation_dialog' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded', 'inputNeeded'])
  })

  it('other hook events and other roll states are ignored', () => {
    const h = harness({ accountSwitched: true })
    // Stop is Slack's turn notice, not a desktop event — the desktop sink ignores it entirely.
    h.notifier.onHookEvent('s1', { hook_event_name: 'Stop' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'PostToolUse' })
    h.notifier.onHookEvent('s1', null)
    h.notifier.onHookEvent('s1', 'Stop')
    for (const state of ['trust', 'nudged', 'stalled', 'none'] as const)
      h.notifier.onRollState(roll({ state }))
    expect(h.shown).toHaveLength(0)
  })

  // agent_completed reports that a worker finished, not a screen waiting for an answer — the same
  // classification slack.ts applies via isNonPromptNotification. Without it, a fan-out of subagents
  // pops one false "waiting for your input" toast per worker as each one completes.
  it('a non-prompt notification_type (agent_completed) shows nothing; no type or a prompt type still fires', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      notification_type: 'agent_completed'
    })
    expect(h.shown).toHaveLength(0)

    // A payload with no notification_type at all and no idle wording is an unknown kind — it errs
    // toward notifying, the same direction core/hooks/notification takes.
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])

  })

  // "Claude is waiting for your input" after N idle seconds is not a screen waiting for an answer —
  // nothing is blocked and nothing has to be decided. The desktop notification is for a choice or a
  // permission approval, and those arrive under their own types, so dropping idle costs none of them.
  //
  // Fix round 2 moved the expectation on the loop below from four fires to one. This sink now fires on
  // the transition into `waiting`, not on every Notification read while a session is already `waiting`
  // (desktopNotifier.ts's constructor comment has the full reasoning, and the "DesktopNotifier — waiting
  // fires once per transition" describe block below has the measured spam sequences this was fixed
  // for). Four different prompt types back to back on the same session, with nothing resolving the
  // first before the next arrives, is the artificial version of that same spam: `s1` transitions into
  // `waiting` once, on the first prompt, and stays there through the rest, so exactly one toast fires —
  // not one per type. That each of these four types individually reaches `waiting` is attention.ts's
  // own coverage (attention.test.ts's `%s is a waiting screen` cases), not this file's job to re-prove.
  it('an idle_prompt shows nothing, while a choice or an approval fires once, not once per type', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      notification_type: 'idle_prompt'
    })
    // The pre-type fallback, for a Claude Code old enough to carry no notification_type at all
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      message: 'Claude is waiting for your input'
    })
    expect(h.shown).toHaveLength(0)

    for (const notification_type of [
      'permission_prompt',
      'worker_permission_prompt',
      'agent_needs_input',
      'elicitation_dialog'
    ]) {
      h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type })
    }
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // The one behaviour change Task 5 made: attention.ts treats an idle notice as `waiting` when a
  // PreToolUse call is still outstanding (its own Notification branch), and this sink now inherits
  // that exception because it subscribes to the shared verdict instead of dropping idle unconditionally
  // as it did before. Before Task 5 the sequence below showed nothing at all.
  it('an idle_prompt with a call outstanding fires, where before it fired nothing', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse', tool_use_id: 'call-1' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // reattach is the re-publish that reattaches the banner to the new sessionId after a respawn — the
  // same switch must not be announced twice. slack.ts's onRollState makes the identical exclusion.
  it('a reattach republish of switching does not fire a second time', () => {
    const h = harness({ accountSwitched: true })
    h.notifier.onRollState(roll({ state: 'switching', accountLabel: 'spare' }))
    h.notifier.onRollState(roll({ state: 'switching', accountLabel: 'spare', reattach: true }))
    expect(h.shown).toHaveLength(1)
  })
})

// Fix round 2. Reading `attention.get(sessionId)` per Notification event (fix round 1's design) fires
// once per Notification that happens to arrive while the verdict is already `waiting`, not once per
// genuine prompt — `Attention` is level state, and a level read re-fires for every event underneath an
// unresolved one. These three sequences are the reviewer's own measurements of that spam; each now
// fires exactly one toast, matching what the original per-payload classification this sink carried
// before Task 5 would have fired for the same three sequences.
describe('DesktopNotifier — waiting fires once per transition, not once per Notification', () => {
  // permission_prompt asks; auth_success and agent_completed each report something already finished —
  // neither changes the verdict, so neither should re-announce a prompt that is still the same prompt.
  it('permission_prompt, then auth_success, then agent_completed — fires once', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'auth_success' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'agent_completed' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // The PreToolUse never itself fires (a session becoming `working` is not `waiting`). The prompt fires
  // once, on the transition. agent_completed reports a different, unrelated finish and leaves the
  // outstanding call's verdict exactly where it was — still `waiting` — so it must not fire again.
  it('PreToolUse, then worker_permission_prompt, then agent_completed — fires once', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse', tool_use_id: 'call-1' })
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      notification_type: 'worker_permission_prompt'
    })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'agent_completed' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // The concrete case: five subagents dispatched, one asks permission (fires once), the person has not
  // answered yet, and each of the other four finishing sends its own idle notice underneath the still-
  // outstanding call. Idle alone never fires (no call outstanding, or here, no *new* transition) — the
  // verdict is already `waiting` and idle does not change it, so the second and third idle notice must
  // not pop a second and third toast for a prompt the person has already seen once.
  it('permission_prompt, then idle_prompt, then idle_prompt — fires once', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'idle_prompt' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // IDE-04: what the Host says of a session that waited before this app was there (main/sessionAttention.ts) is not news.
  it('a wait told quietly fires nothing, and the same wait told by the hook fires once', () => {
    const h = harness()
    h.attention.set('s1', 'waiting', { quiet: true })
    expect(h.shown).toEqual([])
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // Leaving `waiting` is a transition too, and it must not fire. Without this, an edit that fires on
  // any change rather than on the arrival at `waiting` passes every other test here: nothing else
  // resolves a session out of `waiting` and then counts. Answering the prompt lets the call finish,
  // and a toast at that moment would announce input needed for a session that is no longer blocked.
  it('resolving the prompt does not fire a second time', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'PreToolUse', tool_use_id: 'call-1' })
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt'
    })
    h.notifier.onHookEvent('s1', { hook_event_name: 'PostToolUse', tool_use_id: 'call-1' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })

  // The same on the other exit from `waiting`: the turn ends rather than the call finishing.
  it('Stop while waiting does not fire', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt'
    })
    h.notifier.onHookEvent('s1', { hook_event_name: 'Stop' })
    expect(h.shown.map((s) => s.event)).toEqual(['inputNeeded'])
  })
})

describe('DesktopNotifier — suppression', () => {
  it('is suppressed when the window is focused and this is the active session', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession('s1')
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown).toHaveLength(0)
  })

  it('focused but a different session on screen still fires', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession('s2')
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown).toHaveLength(1)
  })

  it('the active session but the window unfocused still fires', () => {
    const h = harness()
    h.focused.value = false
    h.notifier.setActiveSession('s1')
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown).toHaveLength(1)
  })

  // null covers a file tab being focused, no pane having a session, and the panes being empty.
  it('a null active session suppresses nothing', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession(null)
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown).toHaveLength(1)
  })

  it('a non-string active session pushed from the renderer reads as null', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession(42 as unknown as string)
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown).toHaveLength(1)
  })
})

describe('DesktopNotifier — what the notification carries', () => {
  it('the title is the session title and the id travels with it for the click', () => {
    const h = harness()
    h.notifier.onHookEvent('s1', { hook_event_name: 'Notification' })
    expect(h.shown[0].title).toBe('session s1')
    expect(h.shown[0].sessionId).toBe('s1')
  })

  it('a vanished session falls back to the app name rather than an empty title', () => {
    const h = harness({}, [])
    h.notifier.onHookEvent('gone', { hook_event_name: 'Notification' })
    expect(h.shown[0].title).toBe('Astera')
  })

  // Matches the identical guard in SlackNotifier's own onRollState: with no label there is nothing
  // to name, and firing anyway produces an empty-label sentence (a doubled space and a dangling
  // particle in Korean).
  it('a switching event with no account label fires nothing', () => {
    const h = harness({ accountSwitched: true })
    h.notifier.onRollState(roll({ state: 'switching' }))
    expect(h.shown).toHaveLength(0)
  })
})

describe('DesktopNotifier — the restored wait and the offline notice (S6 Task 5)', () => {
  // D7: a waiting with reattach is the restored wait of a session taken back after a restart.
  it('does not fire limitWaiting for a waiting that carries reattach', () => {
    const h = harness()
    h.notifier.onRollState(roll({ reattach: true }))
    expect(h.shown).toEqual([])
  })

  it('shows one aggregated notice, even when focused on that session', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession('s1')
    h.notifier.announceOffline(3, 's1')
    expect(h.shown).toEqual([
      { event: 'limitWaiting', sessionId: 's1', title: 'Astera', body: 'While Astera was away from the Host, 3 session(s) hit a usage limit' }
    ])
  })

  it('shows nothing for zero, or with limitWaiting off whatever accountSwitched says (fix round 1, M3)', () => {
    const h = harness()
    h.notifier.announceOffline(0)
    expect(h.shown).toEqual([])
    const switchOnly = harness({ limitWaiting: false, accountSwitched: true })
    switchOnly.notifier.announceOffline(2)
    expect(switchOnly.shown).toEqual([])
    const waitOnly = harness({ limitWaiting: true, accountSwitched: false })
    waitOnly.notifier.announceOffline(2)
    expect(waitOnly.shown.length).toBe(1)
  })
})

// Phase 9b: a session on a paired Runtime began waiting, as the renderer read its facts there. It is gated as a local
// one is, and a click opens its tab by its key.
describe('DesktopNotifier — a remote session waiting', () => {
  it('fires input needed under the remote tab key, with the title given', () => {
    const h = harness()
    h.notifier.remoteInputNeeded('rt_1:s9', 'fix the build · Office')
    expect(h.shown).toEqual([{ event: 'inputNeeded', sessionId: 'rt_1:s9', title: 'fix the build · Office', body: expect.any(String) }])
  })
  it('is off with input needed off, and quiet while that tab is on screen in a focused window', () => {
    const off = harness({ inputNeeded: false })
    off.notifier.remoteInputNeeded('rt_1:s9', 't')
    expect(off.shown).toEqual([])
    const h = harness()
    h.focused.value = true
    h.notifier.setActiveSession('rt_1:s9')
    h.notifier.remoteInputNeeded('rt_1:s9', 't')
    expect(h.shown).toEqual([])
    h.notifier.remoteInputNeeded('rt_1:other', null)
    expect(h.shown.map((x) => x.sessionId)).toEqual(['rt_1:other'])
  })
})

// PE-D part 2a: a plugin turned off because the catalog revoked it
describe('DesktopNotifier and a revoked plugin', () => {
  it('pluginRevoked shows with the switch on, opening Settings, Plugins, even with the window focused, and not with it off', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.pluginRevoked('Jira', '1.2.0')
    expect(h.shown).toEqual([{ event: 'pluginRevoked', sessionId: '', open: 'plugins', title: 'Astera', body: 'Jira 1.2.0 was revoked and turned off' }])
    const off = harness({ pluginRevoked: false })
    off.notifier.pluginRevoked('Jira', '1.2.0')
    expect(off.shown).toEqual([])
  })

  it('is on by default, and read as off only on an explicit false', () => {
    expect(DESKTOP_NOTIFY_DEFAULTS.pluginRevoked).toBe(true)
    expect(readDesktopNotify({ pluginRevoked: 'no' }).pluginRevoked).toBe(true)
    expect(readDesktopNotify({ pluginRevoked: 0 }).pluginRevoked).toBe(true)
    expect(readDesktopNotify({ pluginRevoked: false }).pluginRevoked).toBe(false)
  })
})

// PE-D part 3: Safe Mode the Host turned on after a crash loop
describe('DesktopNotifier and a crash loop', () => {
  it('pluginsCrashLoop shows once with the flag on, opening Settings › Plugins, and not with it off', () => {
    const h = harness()
    h.focused.value = true
    h.notifier.pluginsCrashLoop()
    expect(h.shown).toEqual([{ event: 'pluginsCrashLoop', sessionId: '', open: 'plugins', title: 'Astera', body: 'Safe Mode is on: the Host kept stopping while it started plugins' }])
    const off = harness({ pluginsCrashLoop: false })
    off.notifier.pluginsCrashLoop()
    expect(off.shown).toEqual([])
    expect(DESKTOP_NOTIFY_DEFAULTS.pluginsCrashLoop).toBe(true)
    expect(readDesktopNotify({ pluginsCrashLoop: 'no' }).pluginsCrashLoop).toBe(true)
    expect(readDesktopNotify({ pluginsCrashLoop: false }).pluginsCrashLoop).toBe(false)
  })
})

// S5b Task 8: an Antigravity or OpenCode session the Host started is no SessionInfo and has no account. Its state reaches the
// app as the Host's `agent-terminal-state` push, whose `notify` is the Host's rule for telling a person (agentTerminals.ts:
// never the first state, a move from working to waiting, a move into a prompt). main feeds that to the one attention verdict,
// and this sink fires from it as it does for every session, with its tab's name as the title.
describe('DesktopNotifier — an agent terminal session', () => {
  const ID = 'agt_0123456789ab'
  const rig = (focusedOn: string | null = null) => {
    const shown: DesktopShowRequest[] = []
    const attention = createAttentionState()
    const quietPty: PtyLike = { pid: 1, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {}, pause: () => {}, resume: () => {} }
    const terminals = new TerminalManager(() => quietPty, 'win32', async () => null)
    terminals.adoptAgent({ kind: 'agent', id: ID, pty: quietPty, restore: { agentId: 'ext_agy', cwd: 'D:/p', title: null } })
    const notifier = new DesktopNotifier({
      settings: { getDesktopNotify: () => DESKTOP_NOTIFY_DEFAULTS },
      isFocused: () => focusedOn !== null,
      getSession: () => null,
      titleOf: (id) => agentTerminalNameOf(id, { agentOf: (x) => terminals.agentOf(x) }),
      lang: () => 'en',
      show: (req) => shown.push(req),
      attention
    })
    if (focusedOn !== null) notifier.setActiveSession(focusedOn)
    const forwarded: unknown[] = []
    const states = createAgentTerminalStates({ attention, send: (_channel, payload) => forwarded.push(payload) })
    const push = (s: Omit<Extract<HostMessage, { t: 'agent-terminal-state' }>, 't' | 'id' | 'alive'> & { alive?: boolean }): void =>
      states.pushed({ t: 'agent-terminal-state', id: ID, alive: true, ...s })
    return { shown, push, forwarded, attention }
  }
  const inputNeeded = { event: 'inputNeeded', sessionId: ID, title: 'p', body: 'Needs your confirmation' }

  it("an agent terminal moving to waiting with a permission prompt raises the input-needed notification with its tab's name", () => {
    const r = rig()
    // agy's sign-in screen, the first state after the start: the person who opened it is looking at it
    r.push({ state: 'waiting', prompt: 'question', notify: false })
    r.push({ state: 'working', prompt: null, notify: false })
    expect(r.shown).toEqual([])
    r.push({ state: 'waiting', prompt: 'permission', notify: true })
    expect(r.shown).toEqual([inputNeeded])
    expect(r.attention.get(ID)).toBe('waiting')
  })

  it('every push that says to notify fires once, a waiting it moved within included; no other push does', () => {
    const r = rig()
    r.push({ state: 'working', prompt: null, notify: false })
    // The turn ended: the Host tells a person
    r.push({ state: 'waiting', prompt: null, notify: true })
    expect(r.shown).toHaveLength(1)
    // Still waiting, now on a permission: a new thing to answer, so a second notification
    r.push({ state: 'waiting', prompt: 'permission', notify: true })
    expect(r.shown).toEqual([inputNeeded, inputNeeded])
    // A repeat of the same public state (the Host's hidden sign-in bit moved it) that does not say to notify fires nothing
    r.push({ state: 'waiting', prompt: 'permission', notify: false })
    r.push({ state: 'waiting', prompt: null, notify: false })
    expect(r.shown).toHaveLength(2)
    // Its end and its resume fire nothing either
    r.push({ state: 'unknown', prompt: null, alive: false, notify: false })
    r.push({ state: 'unknown', prompt: null, alive: true, notify: false })
    r.push({ state: 'waiting', prompt: 'question', notify: false })
    expect(r.shown).toHaveLength(2)
    // The renderer heard every push, without the Host's notify bit
    expect(r.forwarded).toHaveLength(8)
    expect(r.forwarded[2]).toEqual({ id: ID, state: 'waiting', prompt: 'permission', alive: true })
  })

  it('is held back while its tab is on screen in a focused window, as any session is', () => {
    const r = rig(ID)
    r.push({ state: 'working', prompt: null, notify: false })
    r.push({ state: 'waiting', prompt: 'permission', notify: true })
    expect(r.shown).toEqual([])
  })

  it('a session the app does not hold is told under the fallback title', () => {
    expect(agentTerminalNameOf(ID, { agentOf: () => null })).toBeNull()
    const shown: DesktopShowRequest[] = []
    const attention = createAttentionState()
    new DesktopNotifier({
      settings: { getDesktopNotify: () => DESKTOP_NOTIFY_DEFAULTS },
      isFocused: () => false,
      getSession: () => null,
      titleOf: () => null,
      lang: () => 'en',
      show: (req) => shown.push(req),
      attention
    })
    const states = createAgentTerminalStates({ attention, send: () => {} })
    states.pushed({ t: 'agent-terminal-state', id: ID, state: 'waiting', prompt: 'permission', alive: true, notify: true })
    expect(shown).toEqual([{ ...inputNeeded, title: 'Astera' }])
  })
})
