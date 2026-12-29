// The status bar on a registered agent's tab (release step 7, Task 3), terminal (`agt_`) or chat (`acp_`): the items
// the bar shows of a Claude tab, item for item. Its account item is the agent's badge, where a Claude tab's account dot
// is, and its registration label. Its title follows the tab's naming rule (Task 2). The chips are only the ones the
// Host's facts say the agent fills: Context and weekly, from agy's statusLine. There is no 5-hour chip, because
// Antigravity has no 5-hour bucket. Every other agent and a chat get no chips. The session count keeps its old words while no
// agent tab is open. An OpenCode tab (model profiles design 3.6, 3.9) also says the model it runs on, the profile's beside
// the one OpenCode reports when the two differ, and its tokens, from the Host's facts, except a session whose usage is all
// local billing (the person's decision, 2026-12-13): it says the model alone. Node-free.
import { terminalPresetOf } from '../../../core/agents/catalog'
import { DECLARED_AGENT_KEY } from '../../../core/agents/declaredKey'
import type { TerminalPresetKey } from '../../../core/agents/detect'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { SessionUsage } from '../../../core/types'
import { modelUsageTokens, type ModelUsageTotal, type ObservedModel } from '../../../core/modelProfiles/usage'
import { agentTabTitle, type AcpTabRef } from './acpSessions'
import type { AgentTerminalTab } from './agentTerminals'
import { modelLineOf, type TabModel } from './modelProfilesText'
import type { RemoteFacts } from './remoteSessions'

type Words = (key: MessageKey, params?: MessageParams) => string

/** host/sessionFacts.ts `SessionFacts` as `sessions-facts` carries it (the renderer cannot import the Host's module, which
 *  is node's): a session's facts, its usage, and the source of each (core/orchestration/command.ts `SessionSources`). */
export interface SessionFacts extends Omit<RemoteFacts, 'usage'> {
  usage: SessionUsage | null
  sources: {
    status: string
    prompt: string
    usage: 'statusline' | 'rollout' | 'chat' | 'agent-statusline' | 'none'
    conversation: string
  }
  /** An OpenCode session's usage by model (model profiles design 3.9); absent for any other session and when none is known. */
  modelUsage?: ModelUsageTotal[]
  /** The model OpenCode reports the session runs on (design 3.6); absent for any other session and when none is known. */
  observedModel?: ObservedModel
}

/** The bar's session count: the Claude and Codex sessions, and the agent tabs open (`agt_` and `acp_`). With no agent tab
 *  open these are the same words as before this step. */
export function sessionCountText(t: Words, claudeCodex: number, agents: number): string {
  if (agents === 0) return t('session.statusbar.count', { count: claudeCodex })
  return t('session.statusbar.countWithAgents', { count: claudeCodex + agents, agents })
}

/** The bar with no session's tab to describe: how many are open all the same, and "no sessions" only at none. */
export function openSessionsText(t: Words, claudeCodex: number, agents: number): string {
  return claudeCodex + agents > 0 ? sessionCountText(t, claudeCodex, agents) : t('session.statusbar.none')
}

/** Whether an agent tab shows usage chips: only where the Host says agy's statusLine fills its usage (an Antigravity
 *  terminal). Hidden, with no word said, for OpenCode, a chat session, and before any facts are read. */
export function agentChipsShown(facts: SessionFacts | null): boolean {
  return facts?.sources?.usage === 'agent-statusline'
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A `sessions-facts` answer's facts. Null for a refusal, a failed call, or an answer that does not say where its facts
 *  came from. */
export function sessionFactsOf(r: { status: number; body: unknown }): SessionFacts | null {
  return r.status === 200 && isRecord(r.body) && isRecord(r.body.sources) ? (r.body as unknown as SessionFacts) : null
}

/** 'plugin': a declared agent's, which the badge reads by the agent's key (its plugin's icon). */
export type AgentBadgeKind = TerminalPresetKey | 'custom' | 'plugin'

/** The badge of the agent a row names by its catalog id (`agent.id`): its own mark, its plugin's for a declared agent, or
 *  the bot for any other agent. Null while the agent is not known. */
export function agentBadgeKindOf(catalogId: string | null | undefined): AgentBadgeKind | null {
  if (!catalogId) return null
  if (DECLARED_AGENT_KEY.test(catalogId)) return 'plugin'
  return terminalPresetOf(catalogId) ?? 'custom'
}

/** What the bar shows of an agent tab, item for item as it shows a Claude tab's. */
export interface AgentBar {
  /** The session, which its facts are read for. */
  id: string
  /** The folder its calls go through (one main allows). */
  route: string
  /** The registration whose colour the bar's dot has, as a Claude tab's is its account's. Absent while not yet known. */
  registration?: string
  /** Drawn after the dot. Null while a chat tab's agent is not yet known. */
  badge: AgentBadgeKind | null
  /** The declared agent a 'plugin' badge is of, by its key. Absent for any other badge. */
  agentId?: string
  /** Its registration's label, as New Session's account list names it. */
  account: string
  /** The session's name, as its tab shows it (agentTabTitle). */
  title: string
  /** The session's folder. */
  cwd: string
  /** The session runs without permission checks: the bar draws one more item. Absent otherwise. */
  skipsChecks?: true
  /** The model the session runs on, as 'Ollama · gpt-oss:20b': its profile's, or the one OpenCode reports when it has no
   *  profile, or the reported one with the profile's beside it when the two differ. The bar draws one more item. Absent
   *  when neither is known. */
  model?: string
  /** The session's tokens as OpenCode reported them (model profiles design 3.9): the bar draws them after the model. Absent
   *  when none are known, never 0 for unknown, and for a session whose usage is all local billing (allLocal). */
  tokens?: number
}

type ModelRef = { modelProviderId: string; modelId: string }

/** The model item: the profile's model, the observed one, or the observed one with the profile's beside it. */
function modelItemOf(profile: ModelRef | undefined, observed: ModelRef | undefined, t: Words): string | undefined {
  if (profile && observed && (profile.modelProviderId !== observed.modelProviderId || profile.modelId !== observed.modelId))
    return t('modelProfiles.bar.observedDiffers', { observed: modelLineOf(observed), profile: modelLineOf(profile) })
  const shown = profile ?? observed
  return shown ? modelLineOf(shown) : undefined
}

/** Whether a session's usage is all local billing: its profile's is local and so is every row of its usage. The person's
 *  decision (2026-12-13, "표시줄에서만 숨기기"): such a session's bar shows the model alone, no count of tokens. A row of other
 *  billing (another provider picked in the chat, a model OpenCode reports with no profile) shows the count again, and so
 *  does a session with no profile (OpenCode's own settings: billing unknown). Only the bar: what is recorded and every
 *  command's answer keep the counts. */
function allLocal(profile: TabModel | undefined, rows: readonly ModelUsageTotal[] | undefined): boolean {
  return profile?.billingKind === 'local' && (rows ?? []).every((r) => r.billingKind === 'local')
}

/** What the facts add to the bar: the model and the tokens, from facts read for this session alone. */
function factsItemsOf(id: string, profile: TabModel | undefined, facts: SessionFacts | null | undefined, t: Words): Pick<AgentBar, 'model' | 'tokens'> {
  const own = facts?.id === id ? facts : null
  const model = modelItemOf(profile, own?.observedModel, t)
  const tokens = allLocal(profile, own?.modelUsage) ? undefined : modelUsageTokens(own?.modelUsage)
  return { ...(model !== undefined ? { model } : {}), ...(tokens !== undefined ? { tokens } : {}) }
}

/** The bar of the agent tab on screen, a terminal or a chat one; null for none. The title is its tab's name, as a
 *  Claude bar's is. `facts`: the Host's facts of the session, which give the model OpenCode reports and the tokens; facts
 *  of another session are not taken. */
export function agentBarOf(o: { terminal?: AgentTerminalTab | null; chat?: AcpTabRef | null; facts?: SessionFacts | null }, t: Words): AgentBar | null {
  const term = o.terminal
  if (term) {
    return {
      id: term.sessionId,
      route: term.route,
      badge: term.preset,
      ...(term.plugin !== undefined ? { agentId: term.plugin } : {}),
      account: term.name,
      title: agentTabTitle(term),
      cwd: term.cwd,
      ...(term.registration !== undefined ? { registration: term.registration } : {}),
      ...(term.skipsChecks === true ? { skipsChecks: true as const } : {}),
      ...factsItemsOf(term.sessionId, term.model ?? undefined, o.facts, t)
    }
  }
  const chat = o.chat
  if (chat) {
    return {
      id: chat.id,
      route: chat.route,
      badge: agentBadgeKindOf(chat.agentId),
      ...(agentBadgeKindOf(chat.agentId) === 'plugin' ? { agentId: chat.agentId as string } : {}),
      account: chat.agentName ?? '',
      title: agentTabTitle(chat),
      cwd: chat.cwd,
      ...(chat.registration !== undefined ? { registration: chat.registration } : {}),
      ...(chat.skipsChecks === true ? { skipsChecks: true as const } : {}),
      ...factsItemsOf(chat.id, chat.model ?? undefined, o.facts, t)
    }
  }
  return null
}
