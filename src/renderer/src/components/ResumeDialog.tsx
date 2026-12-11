import { useEffect, useRef, useState } from 'react'
import type { Account, HistoryEntry, RollConfig, ScheduleConfig, SessionKind } from '../../../core/types'
import type { AgentHistoryKind } from '../../../core/agentHistory/types'
import type { AgentDetection } from '../../../core/agents/detect'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { resumeAccountOptions, resumeChatAllowed, resumeRollAccountIds } from '../../../core/resume'
import { presetOf } from '../../../core/settings/externalReviewers'
import { isSlackReady } from '../../../core/slack/ready'
import { useI18n } from '../i18n/I18nProvider'
import { useChatAvailability } from '../hooks/useChatAvailability'
import { isGhostAccountId } from '../../../core/accounts/ghostId'
import { AccountSelect } from './AccountSelect'
import { AgentBadge } from './ProviderBadge'
import { Select, type SelectOption } from './Select'
import { ScheduleFields } from './ScheduleFields'
import { backdropProps } from '../lib/backdrop'
import { useAgentProfilesNaming } from '../lib/agentProfiles'
import { localAcpCall, type AcpTabRef } from '../lib/acpSessions'
import { agentChoices, agentPickAfterLoad, assistantLabel, continueChatConversation, continueConversation, continueDialogState, refusalIsFinal, resumeScheduleHintKey } from '../lib/agentHistory'
import { registerAgentScheduleAfterStart } from '../lib/agentSchedule'
import type { AgentTerminalTab } from '../lib/agentTerminals'
import { callErrorText } from '../lib/remoteSessions'
import { toast } from '../lib/toast'
import { permissionFields, resumeAsLine, resumeProfile } from './agentProfilesText'

/** The items of the account row's list for an Antigravity or OpenCode conversation, each as New Session's picker draws an
 *  agent's (the agent's logo, "<name> 계정"), one whose program is not there with 못 찾음 beside it and not to be picked
 *  (sessionPick.ts, SessionAccountSelect.tsx). Exported for the tests. */
export function agentRegistrationItems(
  kind: AgentHistoryKind,
  choices: readonly { id: string; name: string; missing?: boolean }[],
  t: (key: MessageKey, params?: MessageParams) => string
): SelectOption[] {
  return choices.map((c) => ({
    value: c.id,
    label: t('session.pick.agentAccount', { name: c.name }),
    icon: <AgentBadge kind={kind} />,
    meta: c.missing === true ? t('session.pick.missing') : undefined,
    disabled: c.missing === true
  }))
}

/** The account row's list for an Antigravity or OpenCode conversation: the registrations of its agent (agentRegistrationItems).
 *  In place of the list, what the row lacks, in the window's warn style (none registered, or a read that failed); nothing
 *  while the registrations are read. Exported for the tests. */
export function AgentRegistrationSelect({
  kind,
  choices,
  value,
  onChange,
  notice,
  disabled
}: {
  kind: AgentHistoryKind
  choices: { id: string; name: string; missing?: boolean }[] | null
  value: string
  onChange: (id: string) => void
  notice: string | null
  disabled?: boolean
}): React.JSX.Element | null {
  const { t } = useI18n()
  if (notice !== null) return <span className="warn">{notice}</span>
  if (choices === null) return null
  return (
    <Select
      items={agentRegistrationItems(kind, choices, t)}
      value={value}
      onChange={onChange}
      disabled={disabled}
      noCheck
    />
  )
}

/** Modal for resuming a session from history. Only logged-in accounts appear as candidates and the
 *  original account is preselected. Picking a different account makes ipc copy the transcript into that
 *  account's configDir before --resume — since slice 4c both 터미널 and 대화 resume this way, so either
 *  kind can run on any candidate the picker offers (resumeChatAllowed).
 *
 *  The rolling, scheduler, Slack and permission checkboxes are settled here. ipc.ts used to quietly
 *  revive the saved rolling and schedule settings (with no way to turn them off) and there was no way
 *  at all to enable Slack. Now the saved values are only the checkbox initial values, and what goes to
 *  spawn is what the user settled on.
 *
 *  An Antigravity or OpenCode conversation (`entry.agent`) is resumed in the same window: it continues in its own folder, on
 *  a registration of its agent, in a terminal or (round 3, R10) a chat, as a Claude entry's, so the window lists those
 *  registrations in the account row for either kind and hides what an agent has no use for (the original account, rolling,
 *  profiles). 대화 is offered as New Session offers its 대화 kind for an agent (`agentSessions`, a registration). Its confirm
 *  starts the agent's terminal or chat session itself (`onOpenAgentTerminal` or `onOpenAgentSession` gets its tab) and says
 *  a refusal here. */
export function ResumeDialog({
  entry,
  cwd,
  accounts,
  ghostAccounts,
  defaultSessionKind,
  tabProfileId,
  onConfirm,
  onCancel,
  onOpenAgentTerminal,
  agentSessions = false,
  onOpenAgentSession
}: {
  entry: HistoryEntry
  cwd: string
  accounts: Account[]
  /** Unregistered sources. Used only to identify the entry's owner — a ghost can never be a candidate,
   *  because resuming needs an account that can authenticate. */
  ghostAccounts: Account[]
  /** Which kind the dialog opens on (the Settings default). Seeds the selection below and nothing
   *  more — picking the other one here belongs to this session and is not written back. */
  defaultSessionKind: SessionKind
  /** The agent profile of an open tab that holds this conversation, which goes before the one the app recorded. */
  tabProfileId: string | undefined
  onConfirm: (opts: {
    accountIds: string[] // [0] = the account to continue on, with the chain after it when rolling is on
    kind: SessionKind
    roll: boolean
    rollPrompt?: string
    slackNotify: boolean
    /** Left out when the resume carries a profile: the profile decides (permissionFields) */
    bypassPermissions?: boolean
    schedule?: ScheduleConfig
    /** The agent profile the resume carries (resumeProfile), when it carries one. */
    agentProfileId?: string
  }) => void
  onCancel: () => void
  /** An agent conversation's new terminal tab, once its start was taken. */
  onOpenAgentTerminal?: (tab: AgentTerminalTab) => void
  /** Whether this computer's Host holds agent sessions, as New Session's `agentSessions`: an agent's 대화 is offered while it
   *  does (round 3, R10). */
  agentSessions?: boolean
  /** An agent conversation's new chat tab, once its start was taken (round 3, R10). */
  onOpenAgentSession?: (tab: AcpTabRef) => void
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const [options, setOptions] = useState<Account[] | null>(null) // null = login status still being checked
  const [selectedId, setSelectedId] = useState<string>('')
  // Session kind — terminal (pty) or chat (a Host-owned line process resumed by its protocol thread
  // id — since slice 4c the transcript is copied into the chosen account first, same as terminal, so
  // either kind can land on any candidate the picker offers). Same seeded-and-falls-back rule as
  // NewSessionDialog. An agent conversation's too (round 3, R10): its chat is a new chat session on it.
  const [kind, setKind] = useState<SessionKind>(defaultSessionKind)
  // The saved settings — the source of the checkbox initial values and the input to the roll chain calculation
  const [savedRoll, setSavedRoll] = useState<RollConfig | null>(null)
  const [rollOn, setRollOn] = useState(false)
  const [rollPrompt, setRollPrompt] = useState('')
  const [savedSchedule, setSavedSchedule] = useState<ScheduleConfig | null>(null)
  const [schedOn, setSchedOn] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleConfig | null>(null)
  const [slackNotify, setSlackNotify] = useState(false)
  const [slackReady, setSlackReady] = useState(false)
  const [bypassPermissions, setBypassPermissions] = useState(false)
  // The agent profile the app recorded for the conversation (sessions.resumeDefaults), so its MCP servers come back
  const [savedProfile, setSavedProfile] = useState<string | null>(null)
  const [loadedDefaults, setLoadedDefaults] = useState(false) // mount ScheduleFields only after the prefill
  // An agent conversation's: the registrations of its agent (null while read; `missing`: its program is not there), the one
  // chosen, whether its folder is there, a refusal of the start (`final`: a retry cannot change it), and a start in flight
  // (a ref as well: state is stale for a second click in one tick)
  const [agentRegs, setAgentRegs] = useState<{ id: string; name: string; missing: boolean }[] | null>(null)
  const [agentLoadError, setAgentLoadError] = useState<string | null>(null)
  const [agentId, setAgentId] = useState('')
  const [folderOk, setFolderOk] = useState<boolean | null>(null)
  const [refusal, setRefusal] = useState<{ text: string; final: boolean } | null>(null)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The entry's owner, registered or not. undefined means not even detection knows the directory any
  // more (an old entry whose folder is gone) — resume still works on another account.
  const owner = accounts.find((a) => a.id === entry.accountId) ?? ghostAccounts.find((a) => a.id === entry.accountId)
  const ownerGone = owner === undefined || isGhostAccountId(owner.id)

  useEffect(() => {
    // An agent conversation has no account to log in: its registrations are read below
    if (entry.agent) return
    let cancelled = false
    // Candidates are only logged-in accounts with the same provider as the original account —
    // resumeAccountOptions does the filtering. Cross-account between codex accounts is supported too,
    // by copying the rollout (the same mechanism as claude, with ipc branching on the path mapping).
    void Promise.all(
      accounts.map(async (a) => [a.id, await window.api.accounts.loginStatus(a.id)] as const)
    ).then((pairs) => {
      if (cancelled) return
      const loggedIn = new Set(pairs.filter(([, ok]) => ok).map(([id]) => id))
      // The owner goes in as an object: an unregistered owner is not in `accounts`, so looking it up by id
      // would fail and the provider would fall back to claude — offering claude accounts for a codex
      // transcript. Only registered accounts are passed as candidates.
      const opts = resumeAccountOptions(accounts, loggedIn, owner)
      setOptions(opts)
      setSelectedId(opts[0]?.id ?? '')
    })
    return () => {
      cancelled = true
    }
  }, [accounts, entry.accountId])

  useEffect(() => {
    // The saved rolling and schedule settings become the checkbox initial values. A failed lookup is
    // swallowed — the modal still opens with everything defaulted off. Slack readiness is decided by
    // isSlackReady (looking only at webhookUrl means a user who configured just the bot path cannot
    // turn it on).
    let cancelled = false
    void window.api.slack.getConfig().then((c) => {
      if (!cancelled) setSlackReady(isSlackReady(c))
    })
    // An agent conversation has no saved rolling, schedule or profile: every box starts off
    if (entry.agent) {
      setLoadedDefaults(true)
      return () => {
        cancelled = true
      }
    }
    void window.api.sessions
      .resumeDefaults(entry.sessionId)
      .then((d) => {
        if (cancelled) return
        setSavedRoll(d.roll)
        setRollOn(d.roll !== null)
        setRollPrompt(d.roll?.prompt ?? '')
        setSavedSchedule(d.schedule)
        setSchedOn(d.schedule !== null)
        setSavedProfile(d.agentProfileId)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadedDefaults(true)
      })
    return () => {
      cancelled = true
    }
  }, [entry.sessionId])

  // An agent conversation continues only in its own folder (a folder that is gone is said, never picked), on a registration
  // of its agent. Read again for another entry, and nothing said about the last one stays.
  useEffect(() => {
    if (!entry.agent) return
    let cancelled = false
    setAgentRegs(null)
    setAgentLoadError(null)
    setFolderOk(null)
    setRefusal(null)
    void window.api.system.pathExists(entry.projectPath).then(
      (ok) => !cancelled && setFolderOk(ok),
      () => !cancelled && setFolderOk(false)
    )
    // Once the start-up agent search under way ended, as New Session reads them, so a registration it made is listed, with
    // whether each one's program is there (a failed detection read marks none). The settings read itself, not
    // loadAgentPickData, which answers a failed read as an empty list.
    void window.api.agentAccounts
      .state()
      .catch((): AgentDetection | null => null)
      .then(async (det) => ({ det, s: await window.api.settings.getReviewerSettings() }))
      .then(({ det, s }) => {
        if (cancelled) return
        const regs = s.reviewers
          .filter((r) => r.hidden !== true)
          .map((r) => ({ id: r.id, name: r.name, preset: presetOf(r) ?? undefined, missing: det?.commandExists[r.id] === false }))
        const own = agentChoices(entry, regs).map(({ id, name, missing }) => ({ id, name, missing }))
        setAgentRegs(own)
        setAgentId((cur) => agentPickAfterLoad(cur, own))
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setAgentLoadError(callErrorText(err))
        setAgentRegs([])
      })
    return () => {
      cancelled = true
    }
  }, [entry])

  // The profile the resume carries, decided once (an open tab's first, then the record) and only while the shared list
  // has it (read again once when it does not name it yet): the same one is said under the controls, decides the
  // permission as in the New Session dialog, and goes to the spawn. None: the dialog is today's.
  const wantedProfile = entry.agent ? null : (tabProfileId ?? savedProfile)
  const profiles = useAgentProfilesNaming(wantedProfile !== null ? [wantedProfile] : [])
  // Profiles are Claude/Codex sessions': an agent conversation carries none
  const carried = entry.agent ? null : resumeProfile(profiles, tabProfileId, savedProfile)
  const resumeAs = resumeAsLine(carried, t)

  const crossAccount = !entry.agent && selectedId !== '' && selectedId !== entry.accountId
  // The chain that actually goes to spawn — the display uses this value too (the result after the provider filter and the rotation reorder)
  const rollChain = selectedId ? resumeRollAccountIds(savedRoll?.accountIds ?? null, accounts, selectedId) : []
  const labelOf = (id: string): string => accounts.find((a) => a.id === id)?.label ?? id

  // The Host poll is shared with NewSessionDialog; either provider's account can open a chat session.
  const { enabled: chatEnabled, checking: chatChecking } = useChatAvailability()
  // Resuming one is no narrower than starting one any more (resumeChatAllowed) — the chat spawn path
  // copies the transcript into the chosen account too, so any candidate the picker offers works.
  const chatAllowed = resumeChatAllowed({ chatEnabled, selectedId })
  // A remembered 대화 falls back to 터미널 while it is unavailable — never persisted, so it is offered
  // again once the condition clears (same reasoning as NewSessionDialog's own fallback effect). Picking
  // another account is one of those conditions: the choice comes back the moment the owner is picked
  // again, which is why the fallback is state here and never written back to the setting.
  // Two things here are unknown for the first moment rather than false: whether the Host can run 대화
  // at all (chatChecking), and which account this resumes on — `options` is null until the login probe
  // answers, and `selectedId` is '' until then, which alone makes chatAllowed false. Acting on either
  // before it is known threw the seeded 대화 selection away and never put it back. Same defect as
  // NewSessionDialog's, with one more source of "not yet".
  useEffect(() => {
    if (kind === 'chat' && !chatAllowed && !chatChecking && options !== null) setKind('terminal')
  }, [kind, chatAllowed, chatChecking, options])

  // An agent conversation's 대화 (round 3, R10): as New Session offers its 대화 kind for an agent, while the Host holds agent
  // sessions and the agent has a registration (the account row's list, the one New Session's 대화 lists for it). Without
  // one it is disabled as a Claude entry's is when chat cannot start, and a 대화 seeded from the default falls back to 터미널
  // once the registrations are read and the Host has answered (`options` stays null for an agent: the Claude rule above
  // never acts on it). While the Host is still checking (chatChecking), as the Claude rule waits on it (round 3 fix round,
  // H4), nothing falls back: a 대화 the Host offers a moment later is kept.
  const agentChatAllowed = agentSessions && onOpenAgentSession !== undefined && agentRegs !== null && agentRegs.length > 0
  useEffect(() => {
    if (entry.agent && kind === 'chat' && !agentChatAllowed && !chatChecking && agentRegs !== null) setKind('terminal')
  }, [entry.agent, kind, agentChatAllowed, chatChecking, agentRegs])

  const agentName = assistantLabel(entry, undefined)
  const agentState = continueDialogState(
    { folderExists: folderOk, choices: agentRegs, chosenId: agentId, starting, refusal, loadError: agentLoadError },
    (key) => t(key, { folder: entry.projectPath, agent: agentName, error: agentLoadError ?? '' })
  )

  // Another registration: what the last one's start was refused for is not this one's (as New Session's agent form)
  const pickAgent = (id: string): void => {
    setAgentId(id)
    setRefusal(null)
  }
  // Another kind likewise (round 3, R10): what 대화 was refused for is not 터미널's. A Claude entry's has none to drop. The
  // kind already picked, pressed again, is no other kind: a refusal that holds the confirm stays (round 3 fix round, H3)
  const pickKind = (k: SessionKind): void => {
    if (k === kind) return
    setKind(k)
    setRefusal(null)
  }

  // While an agent's start is in flight the window stays: its tab opens when the start lands
  const close = (): void => {
    if (!startingRef.current) onCancel()
  }

  // The agent's terminal on the conversation, with 권한, Slack and the schedule as New Session's agent terminal start sends them;
  // under 대화 its chat session, as New Session's agent chat start sends them (round 3, R10)
  const startAgent = async (): Promise<void> => {
    const chosen = agentRegs?.find((c) => c.id === agentId)
    if (!entry.agent || !chosen || startingRef.current) return
    startingRef.current = true
    setStarting(true)
    setRefusal(null)
    try {
      // The folder may have gone while the window was open
      if (!(await window.api.system.pathExists(entry.projectPath))) {
        if (mounted.current) setFolderOk(false)
        return
      }
      if (kind === 'chat') {
        const r = await continueChatConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}) })
        if (!mounted.current) return
        if ('tab' in r) {
          // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
          await registerAgentScheduleAfterStart({ id: r.tab.id, kind: 'chat', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
          onOpenAgentSession?.(r.tab)
          return
        }
        setRefusal({ text: tm(r.refusal) ?? '', final: refusalIsFinal(r.refusal) })
        return
      }
      const r = await continueConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}) })
      if (!mounted.current) return
      if ('tab' in r) {
        // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
        await registerAgentScheduleAfterStart({ id: r.tab.sessionId, kind: 'terminal', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
        onOpenAgentTerminal?.(r.tab)
        return
      }
      setRefusal({ text: tm(r.refusal) ?? '', final: refusalIsFinal(r.refusal) })
    } catch (err) {
      if (mounted.current) setRefusal({ text: callErrorText(err), final: false })
    } finally {
      startingRef.current = false
      if (mounted.current) setStarting(false)
    }
  }

  const confirm = (): void => {
    if (!selectedId) return
    onConfirm({
      accountIds: rollOn ? rollChain : [selectedId],
      kind,
      roll: rollOn,
      rollPrompt: rollOn ? rollPrompt.trim() || undefined : undefined,
      slackNotify: slackReady && slackNotify,
      schedule: schedOn ? (schedule ?? undefined) : undefined,
      ...permissionFields(carried?.id, bypassPermissions)
    })
  }

  return (
    <div className="modal-backdrop" {...backdropProps(close)}>
      <div className="modal resume" onClick={(e) => e.stopPropagation()}>
        <h2>{t('session.resume.title')}</h2>
        {/* Heads the form as its own ruled-off section, as in NewSessionDialog: the way the resumed
            session runs is decided before the conversation, folder and account it applies to. */}
        <div className="field kind-field">
          <label>{t('session.new.kindLabel')}</label>
          <div className="kind-segmented">
            {/* Held while an agent's start is in flight, as the rest of its window (an account's start closes the window) */}
            <button
              type="button"
              className={`segmented${kind === 'terminal' ? ' active' : ''}`}
              disabled={starting}
              onClick={() => {
                pickKind('terminal')
              }}
            >
              {t('session.kind.terminal')}
            </button>
            <button
              type="button"
              className={`segmented${kind === 'chat' ? ' active' : ''}`}
              disabled={starting || !(entry.agent ? agentChatAllowed : chatAllowed)}
              onClick={() => {
                pickKind('chat')
              }}
            >
              {t('session.kind.chat')}
            </button>
          </div>
          {/* A Host that runs no 대화 for this entry: no chat for a Claude entry, no agent sessions for an agent's (round 3 fix
              round, H5: the same window in the same state). An agent with no registration says nothing here */}
          {(entry.agent ? !agentSessions : !chatEnabled) && !chatChecking && (
            <span className="kind-note">{t('session.new.kindHostOld')}</span>
          )}
        </div>
        <div className="field">
          <label>{t('session.resume.conversationLabel')}</label>
          <span className="path">{entry.title}</span>
        </div>
        <div className="field">
          <label>{t('session.field.projectFolder')}</label>
          <span className="path">{cwd}</span>
        </div>
        {/* Only when the owning account is gone. With it alive the picker already preselects it and puts
            the '(original account)' suffix on it, so a second row would just repeat that. */}
        {ownerGone && !entry.agent && (
          <div className="field">
            <label>{t('session.resume.originAccount')}</label>
            <span className="path">
              {owner?.label ?? entry.accountId}
              <em className="origin-deleted">{t('session.resume.originDeleted')}</em>
            </span>
          </div>
        )}
        <div className="field">
          <label>{t('session.field.account')}</label>
          {entry.agent ? (
            <AgentRegistrationSelect
              kind={entry.agent.kind}
              choices={agentRegs}
              value={agentId}
              onChange={pickAgent}
              notice={agentState.accountNotice}
              disabled={starting}
            />
          ) : options === null ? (
            <span className="check-note">{t('session.resume.checkingLogin')}</span>
          ) : options.length === 0 ? (
            <span className="warn">{t('session.resume.noLoggedInAccounts')}</span>
          ) : (
            <AccountSelect
              accounts={options}
              value={selectedId}
              onChange={setSelectedId}
              suffixOf={(a) => (a.id === entry.accountId ? t('session.resume.originalAccountSuffix') : null)}
            />
          )}
          {crossAccount && (
            <span className="roll-prompt-hint">{t('session.resume.crossAccountHint')}</span>
          )}
        </div>
        {/* Rolling now applies to 대화 too (slice 4c) — see NewSessionDialog's own note. An agent does not roll. */}
        {!entry.agent && (
          <label className="row check-small">
            <input type="checkbox" checked={rollOn} onChange={(e) => setRollOn(e.target.checked)} />
            {t('session.new.rollLabel')}
          </label>
        )}
        {!entry.agent && rollOn && (
          <div className="field roll-prompt-field">
            <input
              type="text"
              className="roll-prompt-input"
              value={rollPrompt}
              maxLength={500}
              placeholder={t('session.new.rollPromptPlaceholder')}
              onChange={(e) => setRollPrompt(e.target.value)}
            />
            <span className="roll-prompt-hint">{t('session.new.rollPromptHint')}</span>
            {rollChain.length >= 2 && (
              <span className="roll-prompt-hint">
                {t('session.resume.rollChainHint', { chain: rollChain.map(labelOf).join(' → ') })}
              </span>
            )}
          </div>
        )}
        {/* The label follows the field below it — see NewSessionDialog's own note. */}
        <label className="row check-small">
          <input type="checkbox" checked={schedOn} onChange={(e) => setSchedOn(e.target.checked)} />
          {t(kind === 'chat' ? 'session.new.schedLabelChat' : 'session.new.schedLabel')}
        </label>
        {/* Mounted only after the saved-value lookup finishes — ScheduleFields reads initial exactly
            once, at mount. schedule ?? savedSchedule: on a toggle off and back on, a value the user
            already edited (schedule) is restored first, and before any edit it is filled from the saved
            value (savedSchedule). schedule only ever holds the last value that was valid (an
            intermediate state with an empty command sends null from onChange and is not recorded), so
            that limitation carries over here as well. */}
        {schedOn && loadedDefaults && (
          <ScheduleFields initial={schedule ?? savedSchedule} onChange={setSchedule} chat={kind === 'chat'} hintKey={resumeScheduleHintKey(entry, kind)} />
        )}
        <label className="row check-small">
          <input
            type="checkbox"
            checked={slackReady && slackNotify}
            disabled={!slackReady}
            onChange={(e) => setSlackNotify(e.target.checked)}
          />
          {t('session.new.slackNotify')}
          {!slackReady && <span className="check-note">{t('session.new.slackNeedsWebhook')}</span>}
        </label>
        {/* A profile the resume carries decides the permission, as a picked one does in the New Session dialog */}
        {carried === null && (
          <label className="row check-small">
            <input
              type="checkbox"
              checked={bypassPermissions}
              onChange={(e) => setBypassPermissions(e.target.checked)}
            />
            {t('session.new.bypassPermissions')}
          </label>
        )}
        {resumeAs !== null && <p className="modal-hint">{resumeAs}</p>}
        {agentState.notice !== null && <p className="warn">{agentState.notice}</p>}
        <div className="row right">
          <button onClick={onCancel} disabled={starting}>{t('common.cancel')}</button>
          <button
            className="primary"
            disabled={(entry.agent ? !agentState.canOpen : !selectedId) || (schedOn && !schedule)}
            onClick={entry.agent ? () => void startAgent() : confirm}
          >
            {t('session.resume.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
