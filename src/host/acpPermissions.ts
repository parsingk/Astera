// An ACP session's permission requests through Astera's approval cards (S5 Task 8, spec 4.4). Each request the agent
// asks becomes a `perm_<8 hex>` request id, journaled as `permission.requested` and, once answered, `permission.resolved`
// with who answered it. The answer is only ever an option the agent offered.
//
// - **yolo** (agentPermissionMode): a request that offers an allow option is answered with it at once (allow_once over
//   allow_always), journaled `by: 'policy'`, and no card opens. One with no allow option opens a card, as in manual.
//   A session's own bypass (release step 5, Task 7a: `onceOnly`) answers allow_once alone: an allow_always could have the
//   agent write a lasting rule into its own config, so a request offering no allow_once opens a card for the person.
// - **manual**: a card (a `ChatRequest` approval, its agent-supplied words redacted) until a person, the CLI, the
//   unattended policy or a cancel closes it. `signal` tells the manager when a session's first card opens and its last
//   closes, so its lifecycle reads awaitingApproval meanwhile.
// - **Unattended** (chat takeover C3, through createChatPolicy): under `deny-after-60s` a card nobody can answer in the app
//   is answered reject_once (else cancelled) after UNATTENDED_DENY_MS; `hold` waits. An app attaching or leaving reviews
//   every open card.
// - **Refused**: a duplicate JSON-RPC id while its first is open (UA-12) ends both cancelled, the first's card closed: the
//   two answers on the wire cannot be told apart. A request with no option the gate knows, and what the manager refuses
//   (outside a turn, during a cancel or a close), are answered at once. None is ever approved.
//
// The gate never answers the agent itself: it settles the promise `ask` returned, and the connection sends the outcome
// if the request is still open there (after a cancel or the connection's end it has already answered it cancelled).
//
// Imports only core modules and this folder: this bundles into the Host.
import { randomBytes } from 'node:crypto'
import type { AcpPermissionAsk, AcpPermissionOutcome } from '../core/acp/connection'
import { redactAgentText } from '../core/acp/shared'
import type { EnvelopeDraft, PermissionRequested, PermissionResolved } from '../core/acpSessions/envelope'
import type { ApprovalDecision, ChatAnswer, ChatRequest, UnattendedPermission } from '../core/chat/types'
import { chatPromptsOf, type ChatAnswerResult, type ChatPrompt } from '../core/sessions/chatRead'
import { createChatPolicy, UNATTENDED_DENY_MESSAGE, UNATTENDED_DENY_MS } from './chatPolicy'

const NAME_MAX = 100
const TITLE_MAX = 300
const PATH_MAX = 1_000
/** The files a card names; the rest are counted. */
const PATHS_MAX = 10
/** The options journaled per request; the agent's list is already bounded by its line. */
const OPTIONS_MAX = 20

type Options = AcpPermissionAsk['options']
type Approval = Extract<ChatRequest, { kind: 'approval' }>
/** `message`: the unattended deny's words, journaled with its answer (the CLI's own deny says them). */
type Resolved = PermissionResolved & { message?: string }

const firstOf = (options: Options, kind: string): string | null => options.find((o) => o.kind === kind)?.optionId ?? null

/** The option a refusal nobody chose answers with (the manager's, the unattended deny): reject_once, never reject_always,
 *  which would refuse the agent for the rest of its session. */
const refusalOf = (options: Options): AcpPermissionOutcome => {
  const reject = firstOf(options, 'reject_once')
  return reject !== null ? { outcome: 'selected', optionId: reject } : { outcome: 'cancelled' }
}

/** What a card says it is about: the request's title, and the files it names that the title does not. */
function linesOf(t: AcpPermissionAsk['toolCall']): string[] {
  const title = t.title ?? ''
  const paths = [...new Set(t.paths ?? [])].filter((p) => !title.includes(p))
  return [
    ...(title !== '' ? [redactAgentText(title, TITLE_MAX)] : []),
    ...paths.slice(0, PATHS_MAX).map((p) => redactAgentText(p, PATH_MAX)),
    ...(paths.length > PATHS_MAX ? [`+${paths.length - PATHS_MAX}`] : [])
  ]
}

/** The option yolo answers with: allow_once, else allow_always, else none. */
export function allowOnlyOf(options: Options): string | null {
  return firstOf(options, 'allow_once') ?? firstOf(options, 'allow_always')
}

/** The card's decisions for what the agent offered, in this order: allow_once → accept, allow_always → acceptForSession,
 *  any reject → decline. Nothing for a kind the gate does not know. */
export function decisionsOf(options: Options): ApprovalDecision[] {
  const kinds = new Set(options.map((o) => o.kind))
  const out: ApprovalDecision[] = []
  if (kinds.has('allow_once')) out.push('accept')
  if (kinds.has('allow_always')) out.push('acceptForSession')
  if (kinds.has('reject_once') || kinds.has('reject_always')) out.push('decline')
  return out
}

/** The offered option a decision answers with: decline is reject_once, else reject_always. */
export function optionFor(decision: ApprovalDecision, options: Options): string | null {
  if (decision === 'accept') return firstOf(options, 'allow_once')
  if (decision === 'acceptForSession') return firstOf(options, 'allow_always')
  return firstOf(options, 'reject_once') ?? firstOf(options, 'reject_always')
}

export interface AcpPermissionGate {
  /** Answers the request by the policy or opens a card for it; settles once it is answered (never rejects). `onceOnly`:
   *  yolo answers allow_once alone, as a session's own bypass does. */
  ask(sessionId: string, ask: AcpPermissionAsk, o: { mode: 'yolo' | 'manual'; unattended: UnattendedPermission; onceOnly?: boolean }): Promise<AcpPermissionOutcome>
  /** A request the manager will not put to anyone (outside a turn: `no-turn`; during a cancel or a close: `cancel`),
   *  journaled and answered at once: reject_once when offered, else cancelled, for `no-turn`; cancelled for `cancel`. Never
   *  an allow, and never reject_always, which would refuse the agent for the rest of its session. */
  refuse(sessionId: string, ask: AcpPermissionAsk, why: 'no-turn' | 'cancel'): AcpPermissionOutcome
  /** The session's open cards, oldest first. */
  open(sessionId: string): ChatRequest[]
  /** Every open card as `chats pending` lists it, of one session or of all. */
  prompts(sessionId?: string): ChatPrompt[]
  /** `not-open` for an unknown session, or a request not open in it (closed, answered, another session's: UA-14); also,
   *  with a `detail` saying what to do, for an answer the card does not take. The CLI's allow is allow_once only. */
  answer(sessionId: string, requestId: string, a: ChatAnswer, by: 'person' | 'cli'): ChatAnswerResult
  /** Closes the session's cards and journals them `by: 'cancel'`; the connection answers the agent (or, when it has not,
   *  the cancelled outcome each ask settles to). */
  closeAll(sessionId: string, by: 'cancel'): void
  /** Drops the session: its asks settle cancelled, nothing is journaled or signalled, no deny stays armed. */
  forget(sessionId: string): void
  /** Forgets every session and stops hearing the app. */
  dispose(): void
}

export interface AcpPermissionGateDeps {
  journal(sessionId: string, d: EnvelopeDraft): void
  appAttached(): boolean
  onAppChange(cb: () => void): () => void
  /** The session's first card opened (true) or its last closed (false). */
  signal(sessionId: string, waiting: boolean): void
  log(m: string): void
  after?(ms: number, fn: () => void): () => void
}

interface Card {
  request: Approval
  key: string
  options: Options
  settle(o: AcpPermissionOutcome): void
}

interface SessionCards {
  /** The record's unattended policy, as the last ask gave it. */
  unattended: UnattendedPermission
  /** By request id, in the order they opened. */
  cards: Map<string, Card>
}

const CANCELLED: AcpPermissionOutcome = { outcome: 'cancelled' }
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function createAcpPermissionGate(d: AcpPermissionGateDeps): AcpPermissionGate {
  const sessions = new Map<string, SessionCards>()
  let disposed = false

  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      // nowhere to say it
    }
  }
  /** A journal that fails is the journal's to report; the request goes on. */
  const journal = (sid: string, draft: EnvelopeDraft): void => {
    try {
      d.journal(sid, draft)
    } catch (e) {
      log(`acp session ${sid}: a permission line could not be journaled: ${errText(e)}`)
    }
  }
  const signal = (sid: string, waiting: boolean): void => {
    try {
      d.signal(sid, waiting)
    } catch (e) {
      log(`acp session ${sid}: the permission signal failed: ${errText(e)}`)
    }
  }
  /** A throw reads as an app there: nothing is denied on a guess. */
  const appAttached = (): boolean => {
    try {
      return d.appAttached()
    } catch (e) {
      log(`acp permissions: whether an app is attached could not be read: ${errText(e)}`)
      return true
    }
  }

  const newId = (): string => {
    let id = `perm_${randomBytes(4).toString('hex')}`
    while ([...sessions.values()].some((s) => s.cards.has(id))) id = `perm_${randomBytes(4).toString('hex')}`
    return id
  }

  const requested = (sid: string, requestId: string, ask: AcpPermissionAsk, expiresAt?: string): void => {
    const tc = ask.toolCall
    const payload: PermissionRequested = {
      requestId,
      ...(tc.toolCallId !== undefined ? { toolCallId: redactAgentText(tc.toolCallId, NAME_MAX) } : {}),
      title: redactAgentText(tc.title ?? '', TITLE_MAX),
      ...(tc.kind !== undefined ? { kind: redactAgentText(tc.kind, NAME_MAX) } : {}),
      options: ask.options.slice(0, OPTIONS_MAX).map((o) => ({
        optionId: redactAgentText(o.optionId, NAME_MAX),
        kind: redactAgentText(o.kind, NAME_MAX),
        ...(o.name !== undefined ? { name: redactAgentText(o.name, TITLE_MAX) } : {})
      })),
      ...(expiresAt !== undefined ? { expiresAt } : {})
    }
    journal(sid, { kind: 'permission.requested', payload })
  }

  const resolved = (sid: string, requestId: string, o: AcpPermissionOutcome, by: PermissionResolved['by'], message?: string): void => {
    const payload: Resolved = {
      requestId,
      outcome: o.outcome,
      ...(o.outcome === 'selected' ? { optionId: redactAgentText(o.optionId, NAME_MAX) } : {}),
      by,
      ...(message !== undefined ? { message } : {})
    }
    journal(sid, { kind: 'permission.resolved', payload })
  }

  /** A request answered at once, without a card: journaled, then its outcome. */
  const answeredAtOnce = (sid: string, ask: AcpPermissionAsk, o: AcpPermissionOutcome, by: PermissionResolved['by']): AcpPermissionOutcome => {
    const requestId = newId()
    requested(sid, requestId, ask)
    resolved(sid, requestId, o, by)
    return o
  }

  const openOf = (sid: string): Approval[] => [...(sessions.get(sid)?.cards.values() ?? [])].map((c) => c.request)

  // The unattended policy, as a chat's (chat takeover C3): the Host is every ACP session's writer while no app is
  // attached, so a card under deny-after-60s is denied 60 s after the app left (or the card opened without one).
  const policy = createChatPolicy({
    policyOf: (sid) => sessions.get(sid)?.unattended ?? 'hold',
    isWriter: () => !d.appAttached(),
    open: (sid) => openOf(sid),
    answered: () => [],
    deny: async (sid, rid) => {
      const card = sessions.get(sid)?.cards.get(rid)
      if (card === undefined) return
      close(sid, card, refusalOf(card.options), 'unattended', UNATTENDED_DENY_MESSAGE)
    },
    log,
    ...(d.after ? { after: d.after } : {})
  })
  const review = (sid: string): void => {
    try {
      policy.review(sid)
    } catch (e) {
      log(`acp session ${sid}: the unattended policy failed: ${errText(e)}`)
    }
  }

  let offApp: () => void = () => {}
  try {
    offApp = d.onAppChange(() => {
      try {
        policy.reviewAll([...sessions.keys()])
      } catch (e) {
        log(`acp permissions: the unattended policy failed on an app change: ${errText(e)}`)
      }
    })
  } catch (e) {
    log(`acp permissions: app changes cannot be heard: ${errText(e)}`)
  }

  /** One card closed: journaled, the session told when it was the last, then the agent's answer settled. */
  function close(sid: string, card: Card, o: AcpPermissionOutcome, by: PermissionResolved['by'], message?: string): void {
    const s = sessions.get(sid)
    if (s === undefined || !s.cards.delete(card.request.id)) return
    resolved(sid, card.request.id, o, by, message)
    if (s.cards.size === 0) {
      sessions.delete(sid)
      signal(sid, false)
    }
    review(sid)
    card.settle(o)
  }

  /** Every card of the session settled cancelled, with nothing journaled or signalled. */
  function drop(sid: string): void {
    const s = sessions.get(sid)
    sessions.delete(sid)
    try {
      policy.forget(sid)
    } catch (e) {
      log(`acp session ${sid}: the unattended policy could not forget it: ${errText(e)}`)
    }
    for (const card of s?.cards.values() ?? []) card.settle(CANCELLED)
  }

  return {
    ask(sid, ask, o) {
      if (disposed) return Promise.resolve(CANCELLED)
      // UA-12: a request id the agent already has open in this session is a repeat. The two answers would carry one id,
      // so the agent could take either for either request: both end cancelled, and the first's card closes with it
      const repeated = [...(sessions.get(sid)?.cards.values() ?? [])].filter((c) => c.key === ask.requestKey)
      if (repeated.length > 0) {
        log(`acp session ${sid}: a permission request repeated the open id ${ask.requestKey.slice(0, 40)}; both answered cancelled`)
        for (const card of repeated) close(sid, card, CANCELLED, 'policy')
        return Promise.resolve(answeredAtOnce(sid, ask, CANCELLED, 'policy'))
      }
      if (o.mode === 'yolo') {
        const allow = o.onceOnly === true ? firstOf(ask.options, 'allow_once') : allowOnlyOf(ask.options)
        if (allow !== null) return Promise.resolve(answeredAtOnce(sid, ask, { outcome: 'selected', optionId: allow }, 'policy'))
      }
      const decisions = decisionsOf(ask.options)
      // Nothing a person could pick: refused, never shown as a card nobody can answer
      if (decisions.length === 0) {
        log(`acp session ${sid}: a permission request offered no option this build knows; answered cancelled`)
        return Promise.resolve(answeredAtOnce(sid, ask, CANCELLED, 'policy'))
      }
      const requestId = newId()
      const request: Approval = {
        id: requestId,
        kind: 'approval',
        about: { tool: ask.toolCall.kind !== undefined && ask.toolCall.kind !== '' ? redactAgentText(ask.toolCall.kind, NAME_MAX) : 'tool', lines: linesOf(ask.toolCall) },
        decisions
      }
      // An expiry only where the unattended deny is armed now; a later one (an app leaving) is not foretold
      const expires = o.unattended === 'deny-after-60s' && !appAttached() ? new Date(Date.now() + UNATTENDED_DENY_MS).toISOString() : undefined
      requested(sid, requestId, ask, expires)
      return new Promise<AcpPermissionOutcome>((resolve) => {
        let s = sessions.get(sid)
        if (s === undefined) sessions.set(sid, (s = { unattended: o.unattended, cards: new Map() }))
        s.unattended = o.unattended
        s.cards.set(requestId, { request, key: ask.requestKey, options: ask.options, settle: resolve })
        if (s.cards.size === 1) signal(sid, true)
        review(sid)
      })
    },

    refuse(sid, ask, why) {
      const o = why === 'no-turn' ? refusalOf(ask.options) : CANCELLED
      log(`acp session ${sid}: a permission request ${why === 'cancel' ? 'during a cancel or a close' : 'outside a turn'} was answered ${o.outcome === 'selected' ? 'reject_once' : 'cancelled'}`)
      return answeredAtOnce(sid, ask, o, why === 'cancel' ? 'cancel' : 'policy')
    },

    open: (sid) => openOf(sid).map((r) => structuredClone(r)),

    prompts(sid) {
      const ids = sid === undefined ? [...sessions.keys()] : [sid]
      return ids.flatMap((id) => chatPromptsOf(id, openOf(id)))
    },

    answer(sid, rid, a, by) {
      const card = sessions.get(sid)?.cards.get(rid)
      if (card === undefined) return { answered: false, reason: 'not-open' }
      if (a.kind !== 'approval') return { answered: false, reason: 'not-open', detail: `${rid} asks for a permission: answer it allow or deny` }
      if (by === 'cli' && a.decision === 'acceptForSession')
        return { answered: false, reason: 'not-open', detail: `the CLI allows ${rid} once only; to allow it for the session, answer it in Astera` }
      if (!card.request.decisions.includes(a.decision)) {
        const onlyAlways = a.decision === 'accept' && card.request.decisions.includes('acceptForSession')
        return {
          answered: false,
          reason: 'not-open',
          detail: onlyAlways
            ? `the agent offers ${rid} only as allow always, which the CLI does not answer; answer it in Astera`
            : `the agent does not offer ${a.decision === 'decline' ? 'a deny' : 'that answer'} for ${rid}; nothing was answered`
        }
      }
      const optionId = optionFor(a.decision, card.options)
      if (optionId === null) return { answered: false, reason: 'not-open', detail: `the agent offers no option for that answer to ${rid}` }
      close(sid, card, { outcome: 'selected', optionId }, by)
      return { answered: true }
    },

    closeAll(sid, by) {
      for (const card of [...(sessions.get(sid)?.cards.values() ?? [])]) close(sid, card, CANCELLED, by)
    },

    forget: (sid) => drop(sid),

    dispose() {
      if (disposed) return
      disposed = true
      try {
        offApp()
      } catch (e) {
        log(`acp permissions: app changes could not be left: ${errText(e)}`)
      }
      for (const sid of [...sessions.keys()]) drop(sid)
      policy.dispose()
    }
  }
}
