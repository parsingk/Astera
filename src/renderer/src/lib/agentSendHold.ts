// A send to an Antigravity or OpenCode session (an `agt_` terminal or an `acp_` chat) from the editor, the problems list or
// the browser (release step 7, ruling 6), as they send to a Claude/Codex session. The person's answer: a send to a busy
// agent session is held and put in when it is free ("끝나면 자동으로 넣기"). One is held per session, the newest in place of
// the one waiting, and it is dropped when the tab closes or the session ends; nothing is kept past a quit. Spec §2: text
// goes into an agent session only while it is free and shows no confirmation prompt (an Enter there approves it), so the
// hold puts a send in only on a free state, and the delivery reads the session again at the moment it goes. Node-free.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { acpTabEnded, acpTabNeedsYou, canEndAcp, type AcpTabRef } from './acpSessions'
import { agentRenameValue, type AgentTerminalTab } from './agentTerminals'
import type { RemoteFacts } from './remoteSessions'

/** What waits: the text, and whether it is submitted (the browser's, by the Host's `agent-send`) or only put in the input
 *  (the editor's and the problems list's, by the tab's paste). */
export type HeldSend = { text: string; submit: boolean }

/** What a delivery did: put it in, or found the agent working, showing a prompt, or gone. */
export type AgentSendOutcome = 'sent' | 'busy' | 'prompt' | 'gone'

export interface AgentSendHold {
  /** A send to a session: put in now when `free`, else held until a free state, in place of any held before. */
  send(id: string, item: HeldSend, free: boolean): void
  /** Where the session stands (the agent terminal pushes, the chats' look): a free one takes what is held. */
  state(id: string, free: boolean): void
  /** What is held is dropped. `why` 'ended' (the default): the session ended, said as `dropped`. 'closed': the person closed
   *  the tab, which they did on purpose, so it is dropped without a word. */
  drop(id: string, why?: 'ended' | 'closed'): void
}

/** The hold. `deliver` puts one in, reading the session again first, and answers what happened: `sent` and `gone` end it
 *  (said as `sent` and `dropped`), `busy` and `prompt` keep it held for the next free state. A delivery that throws is
 *  `busy`. `atSend` is true only for a delivery made inside `send` itself, the person's own act: only that one may bring
 *  its tab forward, and one made on a later state (a held send landing minutes after) must move neither the view nor the
 *  keyboard (fix round 1). One delivery at a time per session: a send made while one goes waits for it, and goes after it
 *  when the agent was free when last heard of. `notify` says what became of a send: held, replaced by a newer one,
 *  dropped, or sent. */
export function createAgentSendHold(d: {
  deliver(id: string, item: HeldSend, atSend: boolean): Promise<AgentSendOutcome>
  notify(id: string, what: 'held' | 'replaced' | 'dropped' | 'sent'): void
}): AgentSendHold {
  /** The send waiting for each session. */
  const held = new Map<string, HeldSend>()
  /** The send each session's delivery is putting in now. */
  const going = new Map<string, HeldSend>()
  /** The sessions whose tab closed or session ended while a send was going: it is not held again. */
  const cut = new Set<string>()
  /** Whether each session with a send held or going was free when last heard of. */
  const lastFree = new Map<string, boolean>()

  const forget = (id: string): void => {
    if (!held.has(id) && !going.has(id)) lastFree.delete(id)
  }

  /** Puts in what is held for `id`, unless one is going. `said`: that it waits was said already. `atSend`: inside `send`. */
  const attempt = async (id: string, said: boolean, atSend: boolean): Promise<void> => {
    const item = held.get(id)
    if (item === undefined || going.has(id)) return
    held.delete(id)
    going.set(id, item)
    let outcome: AgentSendOutcome
    try {
      outcome = await d.deliver(id, item, atSend)
    } catch {
      outcome = 'busy'
    }
    going.delete(id)
    const wasCut = cut.delete(id)
    if (outcome === 'sent') d.notify(id, 'sent')
    else if (outcome === 'gone') {
      if (!wasCut) {
        // The session is gone: a newer one sent meanwhile cannot go either
        held.delete(id)
        d.notify(id, 'dropped')
      }
    } else if (!wasCut) {
      // Not free after all: it waits, unless a newer one was sent meanwhile, which takes its place
      if (held.has(id)) d.notify(id, 'replaced')
      else {
        held.set(id, item)
        if (!said) d.notify(id, 'held')
      }
    }
    // A newer one sent while this went: it goes now when the agent was free when last heard of (the delivery reads it again)
    if (outcome === 'sent' && held.has(id) && lastFree.get(id) === true) void attempt(id, true, false)
    forget(id)
  }

  return {
    send(id, item, free) {
      const before = held.get(id)
      held.set(id, item)
      lastFree.set(id, free)
      if (before !== undefined) d.notify(id, 'replaced')
      if (free && !going.has(id)) void attempt(id, before !== undefined, true)
      else if (before === undefined) d.notify(id, 'held')
    },
    state(id, free) {
      if (!held.has(id) && !going.has(id)) return
      lastFree.set(id, free)
      if (free) void attempt(id, true, false)
    },
    drop(id, why = 'ended') {
      const had = held.delete(id)
      const goingNow = going.has(id)
      if (goingNow) cut.add(id)
      if ((had || goingNow) && why === 'ended') d.notify(id, 'dropped')
      forget(id)
    }
  }
}

/** Where an agent session stands for a send: free, working (or not yet known, or not ready), showing a prompt, gone, or
 *  `none`: its state is never reported, so it can never be seen free and a send is refused at once. */
export type AgentSendNow = 'free' | 'busy' | 'prompt' | 'gone' | 'none'

/** An agent terminal: free only while alive, waiting and showing no prompt (the Host's agentTerminalBusy); any prompt is a
 *  prompt, whatever its state says; ended or no tab is gone. */
export function agentTerminalSendNow(tab: Pick<AgentTerminalTab, 'alive' | 'state' | 'prompt' | 'statusless'> | null | undefined): AgentSendNow {
  if (!tab || !tab.alive) return 'gone'
  if (tab.prompt !== null) return 'prompt'
  // Only a session the Host says reports no state; one whose state is merely not known yet stays busy (held)
  if (tab.statusless === true) return 'none'
  return tab.state === 'waiting' ? 'free' : 'busy'
}

/** A chat: free only while alive and ready (the look's status never says idle); a card waiting is its prompt (its lifecycle,
 *  or the look's `waiting`); ending, ended or no tab is gone. Starting, running, disconnected or unknown is busy. */
export function acpSendNow(tab: Pick<AcpTabRef, 'alive' | 'lifecycle'> | null | undefined, status?: RemoteFacts['status']): AgentSendNow {
  if (!tab || !canEndAcp(tab.lifecycle) || acpTabEnded(tab.lifecycle, tab.alive)) return 'gone'
  if (tab.lifecycle === 'awaitingApproval' || acpTabNeedsYou(tab, status) !== null) return 'prompt'
  return tab.alive && tab.lifecycle === 'ready' ? 'free' : 'busy'
}

/** An open agent session's tab as a send offers it: `title` its name (the one a person gave it, else its title, else ''),
 *  `account` its registration label, `agent` its agent's name for a refusal's words, `chat` an `acp_` one, `cwd` the
 *  folder it works in, `route` the one its calls go through, `now` where it stands, `busy` working (the tab's spinner). */
export interface AgentSendTarget {
  id: string
  title: string
  account: string
  agent: string | null
  chat: boolean
  cwd: string
  route: string
  now: AgentSendNow
  busy: boolean
}

type Words = (key: MessageKey, params?: MessageParams) => string

/** One tab as a send target. */
export function agentSendTargetOf(tab: { terminal: AgentTerminalTab } | { chat: AcpTabRef; status?: RemoteFacts['status'] }, t: Words): AgentSendTarget {
  if ('terminal' in tab) {
    const a = tab.terminal
    return {
      id: a.sessionId,
      title: agentRenameValue(a),
      account: t('session.pick.agentAccount', { name: a.name }),
      agent: a.name,
      chat: false,
      cwd: a.cwd,
      route: a.route,
      now: agentTerminalSendNow(a),
      busy: a.alive && a.state === 'working'
    }
  }
  const c = tab.chat
  return {
    id: c.id,
    title: agentRenameValue(c),
    account: c.agentName ? t('session.pick.agentAccount', { name: c.agentName }) : '',
    agent: c.agentName,
    chat: true,
    cwd: c.cwd,
    route: c.route,
    now: acpSendNow(c, tab.status),
    busy: tab.status === 'working'
  }
}

/** The open agent tabs a send may go to, terminals then chats, each in its tabs' order; one that ended is left out. */
export function agentSendTargets(o: {
  terminals: readonly AgentTerminalTab[]
  chats: readonly AcpTabRef[]
  status: Readonly<Record<string, RemoteFacts['status']>>
  t: Words
}): AgentSendTarget[] {
  return [
    ...o.terminals.map((terminal) => agentSendTargetOf({ terminal }, o.t)),
    ...o.chats.map((chat) => agentSendTargetOf({ chat, status: o.status[chat.id] }, o.t))
  ].filter((a) => a.now !== 'gone')
}

/** A target by its name alone: the one a person gave the session, else its title, else its registration label. The
 *  browser's send menu row (in the form of a Claude row there, `{● }{title}`) and a toast name it so. */
export const agentSendName = (a: Pick<AgentSendTarget, 'title' | 'account'>): string => a.title || a.account

/** `held` after `before` (a chat's draft, or what its composer holds): alone when nothing is written there yet, else after
 *  it with one blank line between. Always starts with `before` itself, so what to add is the rest past its length. */
export function withHeldText(before: string, held: string): string {
  if (before.trim() === '') return before + held
  const trailing = /\n*$/.exec(before)?.[0].length ?? 0
  return before + '\n'.repeat(Math.max(0, 2 - trailing)) + held
}

/** A chat's held text (its draft, `held`) into its composer (fix round 1): only into one that is there, open and has the
 *  focus already, at the end of what is written in it, and taken once (`forget`) when the insert landed. Nothing here
 *  moves the focus: a text arriving on its own never takes the keyboard. True once there is nothing left to take. */
export function takeHeldText(d: {
  held: string
  input: { value: string; disabled: boolean; setSelectionRange(start: number, end: number): void } | null
  focused: boolean
  insert: (text: string) => boolean
  forget: () => void
}): boolean {
  if (d.held === '') return true
  if (d.input === null || d.input.disabled || !d.focused) return false
  const end = d.input.value.length
  // At the end of whatever the person has written, never in the middle of it
  d.input.setSelectionRange(end, end)
  if (!d.insert(withHeldText(d.input.value, d.held).slice(end))) return false
  d.forget()
  return true
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The Host's answer to `agent-send` as the hold takes it: 200 is sent; `AGENT_BUSY` is a prompt for `prompt` and busy for
 *  any other reason (working, unknown, not-ready: the safe reading); `SESSION_ENDED` and `NOT_FOUND` are gone. A text the
 *  Host already typed (`typed`, only its Enter held back) is in the input: it is never held to be typed again. Null for any
 *  other answer, a refusal the caller words. */
export function agentSendAnswer(r: { status: number; body: unknown }): { outcome: AgentSendOutcome; typed: boolean } | null {
  if (r.status === 200) return { outcome: 'sent', typed: false }
  const b = isRecord(r.body) ? r.body : {}
  const details = isRecord(b.details) ? b.details : {}
  const typed = details.typed === true
  switch (b.code) {
    case 'AGENT_BUSY':
      if (typed) return { outcome: 'sent', typed: true }
      return { outcome: details.reason === 'prompt' ? 'prompt' : 'busy', typed: false }
    case 'SESSION_ENDED':
    case 'NOT_FOUND':
      return { outcome: 'gone', typed }
    default:
      return null
  }
}

/** Puts text in a tab's input once it is there (a chat's composer mounts with its tab and opens once its session's facts
 *  are read): before each try it waits, then reads the session again, and pastes only while it is free. `busy` when the
 *  input never took it within `tries`. */
export async function pasteWhenFree(o: { now: () => AgentSendNow; paste: () => boolean; wait: () => Promise<void>; tries: number }): Promise<AgentSendOutcome> {
  for (let i = 0; i < o.tries; i++) {
    await o.wait()
    const now = o.now()
    if (now !== 'free') return now === 'none' ? 'gone' : now
    if (o.paste()) return 'sent'
  }
  return 'busy'
}
