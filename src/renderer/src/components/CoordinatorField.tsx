import { useEffect, useMemo, useState } from 'react'
import type { Account, McpAccess } from '../../../core/types'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import { useI18n } from '../i18n/I18nProvider'
import { chatCoordinatorsOffered, coordinatorKindOf, declaredCoordinates, kindToggleShown, staleAgentPick, unverifiedCoordinators, type CoordinatorKind } from '../lib/coordinatorPick'
import { declaredAgentOf } from '../../../core/agents/declared'
import type { OrchDoor } from '../lib/orchDoor'
import { PICK_KIND_LABEL, loadAgentPickData, pickItemOf, sessionPickGroups, type PickGroup, type SessionPick } from '../lib/sessionPick'
import { AccountSelect } from './AccountSelect'
import { LimitResumeRow } from './LimitResumeRow'
import { SessionAccountSelect, accountsOnly } from './SessionAccountSelect'

/** Whether the field lists agents: the Host offers them and one is in the list, or picked. Otherwise it is the plain
 *  account list it always was, its "pick an account" row and its hint those of before the agents came. */
export function coordinatorListsAgents(agentsOffered: boolean, groups: readonly PickGroup[], value: SessionPick | null): boolean {
  return agentsOffered && (!accountsOnly(groups) || value?.kind === 'agent')
}

/** Whether the limit auto-resume row is drawn: the picked agent is Antigravity (release step 9, preview). Never for an
 *  account, Claude, Codex or OpenCode, and never where agents are not offered (a remote runtime). */
export function coordinatorLimitOffered(agentsOffered: boolean, groups: readonly PickGroup[], value: SessionPick | null, kind: CoordinatorKind = 'terminal'): boolean {
  return agentsOffered && kind === 'terminal' && value?.kind === 'agent' && pickItemOf(groups, value)?.kind === 'antigravity'
}

type Unverified = { terminal: ReadonlySet<string>; chat: ReadonlySet<string> }

/** The coordinator list: accounts and the registered agents the Host offers. With chat offered it is the chat list (every
 *  registration, a chat only agent among them), else the terminal list; the unverified mark follows the kind each item
 *  would coordinate from. */
export function coordinatorGroups(o: {
  agentsOffered: boolean
  chatOffered: boolean
  kind: CoordinatorKind
  accounts: Account[]
  data: { regs: ExternalReviewer[]; commandExists: Record<string, boolean>; usage: AgentUsageStore; untrusted?: ReadonlySet<string> } | null
  unverified: Unverified
  now?: number
}): PickGroup[] {
  if (!o.agentsOffered) return []
  return sessionPickGroups({
    sessionKind: o.chatOffered ? 'chat' : 'terminal', accounts: o.accounts, regs: o.data?.regs ?? [], commandExists: o.data?.commandExists ?? {},
    usage: o.data?.usage ?? {}, now: o.now ?? Date.now(), terminalAgents: true, chatAccounts: o.chatOffered, chatAgents: o.chatOffered, untrusted: o.data?.untrusted
  })
    // A plugin's agent only where its plugin lets it coordinate from the list's side
    .map((g) => (g.kind === 'plugin' ? { ...g, items: g.items.filter((i) => declaredCoordinates(i.agentId, o.chatOffered ? 'chat' : 'terminal')) } : g))
    .filter((g) => g.items.length > 0)
    .map((g) => ({
      ...g,
      items: g.items.map((i) => {
        if (i.pick.kind !== 'agent') return i
        const set = o.unverified[coordinatorKindOf(i, o.kind, o.chatOffered)]
        return set.has(i.pick.id) ? { ...i, unverified: true } : i
      })
    }))
}

/** The terminal or chat choice of an agent that has both, drawn as New Session draws its session kind. */
export function CoordinatorKindToggle({ shown, kind, onKind }: { shown: boolean; kind: CoordinatorKind; onKind: (k: CoordinatorKind) => void }): React.JSX.Element | null {
  const { t } = useI18n()
  if (!shown) return null
  return (
    <div className="kind-segmented coordinator-kind" role="group" aria-label={t('jobs.new.coordinatorKind')}>
      <button type="button" className={`segmented${kind === 'terminal' ? ' active' : ''}`} onClick={() => onKind('terminal')}>
        {t('session.kind.terminal')}
      </button>
      <button type="button" className={`segmented${kind === 'chat' ? ' active' : ''}`} onClick={() => onKind('chat')}>
        {t('session.kind.chat')}
      </button>
    </div>
  )
}

type LimitState = { on: boolean; onOn: (v: boolean) => void; prompt: string; onPrompt: (v: string) => void }

/** A tick and its text do not outlive the pick they were made for: they are cleared where the row is not offered. */
export function resetLimitUnlessOffered(offered: boolean, limit: LimitState): void {
  if (offered) return
  if (limit.on) limit.onOn(false)
  if (limit.prompt !== '') limit.onPrompt('')
}

/** The limit auto-resume row of an Antigravity coordinator (release step 9, preview), drawn below the worker-account row. */
export function CoordinatorLimit({
  agentsOffered, groups, value, limit, kind
}: {
  /** The session kind the pick coordinates from; the row is for a terminal one. */
  kind?: CoordinatorKind
  agentsOffered: boolean
  groups: readonly PickGroup[]
  value: SessionPick | null
  limit: LimitState
}): React.JSX.Element | null {
  const offered = coordinatorLimitOffered(agentsOffered, groups, value, kind)
  const { on, onOn, prompt, onPrompt } = limit
  useEffect(() => {
    resetLimitUnlessOffered(offered, { on, onOn, prompt, onPrompt })
  }, [offered, on, onOn, prompt, onPrompt])
  if (!offered) return null
  return (
    <div className="field">
      <LimitResumeRow on={on} onOn={onOn} prompt={prompt} onPrompt={onPrompt} />
    </div>
  )
}

/** The coordinator of a new Job, as New Session picks its account: Claude and Codex accounts, and, where the Host offers
 *  them, the terminal-capable Antigravity and OpenCode agents with the catalog's "unverified" beside them. An agent is
 *  given the Claude/Codex account it may hand work to. With no agent to list the field is the plain account list it always
 *  was (coordinatorListsAgents). */
export function CoordinatorField({
  accounts, agentsOffered, chatHost, kind, onKind, value, onChange, workerAccountId, onWorkerAccount, door, limit, children
}: {
  /** Whether the Host takes a chat coordinator (`chatHostOffered`); chat is then offered while MCP access is "Read and control". */
  chatHost: boolean
  /** Terminal or chat for Antigravity and OpenCode; kept to what the pick allows (a chat only agent is chat, an account terminal). */
  kind: CoordinatorKind
  onKind: (k: CoordinatorKind) => void
  accounts: Account[]
  /** Whether Antigravity and OpenCode are listed (`agentCoordinatorsOffered`). */
  agentsOffered: boolean
  value: SessionPick | null
  onChange: (p: SessionPick | null) => void
  workerAccountId: string | null
  onWorkerAccount: (id: string) => void
  door: Pick<OrchDoor, 'command' | 'runtimeId' | 'projectKey'>
  /** The limit auto-resume choice an Antigravity coordinator is started with: whether it is ticked and its text. */
  limit?: LimitState
  /** Drawn at the end of the field (a note about the account list). */
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const [data, setData] = useState<{ regs: ExternalReviewer[]; commandExists: Record<string, boolean>; usage: AgentUsageStore; untrusted?: ReadonlySet<string> } | null>(null)
  const [unverified, setUnverified] = useState<Unverified>({ terminal: new Set(), chat: new Set() })
  const [mcpAccess, setMcpAccess] = useState<McpAccess | null>(null)
  useEffect(() => {
    if (!chatHost) return
    let alive = true
    window.api.settings.getMcpAccess().then((a) => alive && setMcpAccess(a), () => alive && setMcpAccess(null))
    return () => {
      alive = false
    }
  }, [chatHost])
  const chatOffered = chatCoordinatorsOffered({ chatHost, mcpAccess })
  useEffect(() => {
    if (!agentsOffered) return
    let alive = true
    void loadAgentPickData(window.api)
      .then((d) => alive && setData({ regs: d.regs, commandExists: d.detection.commandExists, usage: d.usage, untrusted: d.untrusted }))
      .catch(() => alive && setData({ regs: [], commandExists: {}, usage: {} }))
    return () => {
      alive = false
    }
  }, [agentsOffered])
  useEffect(() => {
    if (!agentsOffered) return
    let alive = true
    door
      .command('agents-eligible', { role: 'coordinator' })
      .then((r) => alive && setUnverified(unverifiedCoordinators(r)))
      .catch(() => {})
    return () => {
      alive = false
    }
    // The door is made again on each render of its screen; what it addresses is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentsOffered, door.runtimeId, door.projectKey])
  const groups: PickGroup[] = useMemo(
    () => coordinatorGroups({ agentsOffered, chatOffered, kind, accounts, data, unverified }),
    [agentsOffered, chatOffered, kind, accounts, data, unverified]
  )

  const agent = value?.kind === 'agent' ? value : null
  // An agent pick is dropped once agents are no longer offered, so nothing sends `coordinatorAgent` to a Host that does not take it
  useEffect(() => {
    if (staleAgentPick(value, agentsOffered)) onChange(null)
  }, [value, agentsOffered, onChange])
  const item = agent !== null ? pickItemOf(groups, agent) : undefined
  // The first account is the worker account until the person picks another
  useEffect(() => {
    if (agent === null || accounts.length === 0) return
    if (workerAccountId === null || !accounts.some((a) => a.id === workerAccountId)) onWorkerAccount(accounts[0].id)
  }, [agent, accounts, workerAccountId, onWorkerAccount])
  // The kind follows the pick: a chat only agent is chat, an account or a Claude/Codex pick terminal (an agent not read yet waits)
  const effKind = coordinatorKindOf(item, kind, chatOffered)
  useEffect(() => {
    if (agent !== null && item === undefined) return
    if (effKind !== kind) onKind(effKind)
  }, [agent, item, effKind, kind, onKind])
  const listsAgents = coordinatorListsAgents(agentsOffered, groups, value)
  const agentName =
    item === undefined ? '' : item.kind === 'custom' ? item.name : item.kind === 'plugin' ? (declaredAgentOf(item.agentId ?? '')?.name ?? item.name) : PICK_KIND_LABEL[item.kind].replace('(Gemini)', '')

  return (
    <>
      <div className="field">
        <label>{t('jobs.new.coordinator')}</label>
        {listsAgents ? (
          <SessionAccountSelect groups={groups} value={value} onChange={onChange} ariaLabel={t('jobs.new.coordinator')} placeholder={t('jobs.new.coordinatorPickAny')} />
        ) : (
          <AccountSelect
            accounts={accounts}
            value={value?.kind === 'account' ? value.id : ''}
            onChange={(id) => onChange(id === '' ? null : { kind: 'account', id })}
            allLabel={t('jobs.new.coordinatorPick')}
          />
        )}
        <CoordinatorKindToggle shown={kindToggleShown(item, chatOffered)} kind={effKind} onKind={onKind} />
        <p className="modal-hint">{t(listsAgents ? (chatOffered ? 'jobs.new.coordinatorChatHint' : 'jobs.new.coordinatorAgentsHint') : 'jobs.new.coordinatorHint')}</p>
        {children}
      </div>
      {agent !== null && accounts.length > 0 && (
        <div className="field">
          <label>{t('jobs.new.workerAccount')}</label>
          <AccountSelect accounts={accounts} value={workerAccountId ?? accounts[0].id} onChange={onWorkerAccount} />
          {agentName !== '' && <p className="modal-hint">{t('jobs.new.workerAccountHint', { agent: agentName })}</p>}
        </div>
      )}
      {limit !== undefined && <CoordinatorLimit agentsOffered={agentsOffered} groups={groups} value={value} limit={limit} kind={effKind} />}
    </>
  )
}
