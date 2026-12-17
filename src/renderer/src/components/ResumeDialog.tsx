import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Account, HistoryEntry, Provider, RollConfig, ScheduleConfig, SessionKind } from '../../../core/types'
import type { AgentHistoryKind } from '../../../core/agentHistory/types'
import type { AgentDetection } from '../../../core/agents/detect'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { MAX_ROLL_ACCOUNTS, resumeAccountOptions, resumeChatAllowed, resumeRollAccountIds, rollChainAfterPick } from '../../../core/resume'
import { providerOf } from '../../../core/providers/meta'
import { accountDirOf } from '../../../core/agents/agentAccount'
import { presetOf, type ExternalReviewer } from '../../../core/settings/externalReviewers'
import { isSlackReady } from '../../../core/slack/ready'
import { useI18n } from '../i18n/I18nProvider'
import { useChatAvailability } from '../hooks/useChatAvailability'
import { isGhostAccountId } from '../../../core/accounts/ghostId'
import { AccountSelect } from './AccountSelect'
import { AgentBadge } from './ProviderBadge'
import { Select, type SelectOption } from './Select'
import { LimitResumeRow } from './LimitResumeRow'
import { ScheduleFields } from './ScheduleFields'
import { SessionAccountSelect } from './SessionAccountSelect'
import { backdropProps } from '../lib/backdrop'
import { useAgentProfilesNaming } from '../lib/agentProfiles'
import { localAcpCall, type AcpTabRef } from '../lib/acpSessions'
import {
  agentChoices, agentPickAfterLoad, assistantLabel, continueChatConversation, continueConversation, continueDialogState, continueInAgent, continueOtherCanOpen,
  continuePickGroups, continueTargetChat, continueTargetLabel, continueTargets, refusalIsFinal, resumeScheduleHintKey, type AgentRegistration, type ContinueTarget
} from '../lib/agentHistory'
import { registerAgentScheduleAfterStart } from '../lib/agentSchedule'
import { limitResumeFields, type AgentTerminalTab } from '../lib/agentTerminals'
import { confirmModelChange } from '../lib/modelProfileChange'
import { callErrorText } from '../lib/remoteSessions'
import type { SessionPick } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { permissionFields, resumeAsLine, resumeProfile } from './agentProfilesText'

/** The items of the account row's list for an Antigravity or OpenCode conversation, each as New Session's picker draws an
 *  agent's (the agent's logo and its name), one whose program is not there with 못 찾음 beside it and not to be picked
 *  (sessionPick.ts, SessionAccountSelect.tsx). Exported for the tests. */
export function agentRegistrationItems(
  kind: AgentHistoryKind,
  choices: readonly { id: string; name: string; missing?: boolean }[],
  t: (key: MessageKey, params?: MessageParams) => string
): SelectOption[] {
  return choices.map((c) => ({
    value: c.id,
    label: c.name,
    icon: <AgentBadge kind={kind} />,
    meta: c.missing === true ? t('session.pick.missing') : undefined,
    disabled: c.missing === true
  }))
}

/** The registrations as the window lists them: the shown ones, each with its preset, the folder of an account of
 *  its own and whether its program is there (a failed detection read, null, marks none). */
function registrationsOf(det: AgentDetection | null, reviewers: readonly ExternalReviewer[]): (AgentRegistration & { missing: boolean })[] {
  return reviewers
    .filter((r) => r.hidden !== true)
    .map((r) => ({ id: r.id, name: r.name, preset: presetOf(r) ?? undefined, home: accountDirOf(r) ?? undefined, missing: det?.commandExists[r.id] === false }))
}

/** The account row's list for an agent's conversation: the registrations of its agent (agentRegistrationItems).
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
 *  a refusal here.
 *
 *  The other kinds (release step 7, Task 6; the person's option 1, Claude↔Codex included): while another kind's account is
 *  logged in or another agent is registered, the account row is one list in New Session's group form, the entry's own kind
 *  first (its rows as before), then the others (continueTargets). Nothing of another kind is ever picked for the person:
 *  picking one is the consent (ruling 7), and the conversation then starts anew there, briefed by the continue memo main
 *  builds — an account through the spawn (`continueFrom`), an agent's terminal with the memo's pointer as its first prompt,
 *  its chat with the memo's text (ruling 8). With only the entry's own kind, the window is exactly as before. */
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
    /** Another kind's account picked (release step 7, Task 6): a new session briefed by this history row's continue memo,
     *  in place of a resume. */
    continueFrom?: { entryId: string }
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
  const [loadedOptions, setOptions] = useState<Account[] | null>(null) // null = login status still being checked
  const [pickedId, setSelectedId] = useState<string>('')
  // Session kind — terminal (pty) or chat (a Host-owned line process resumed by its protocol thread
  // id — since slice 4c the transcript is copied into the chosen account first, same as terminal, so
  // either kind can land on any candidate the picker offers). Same seeded-and-falls-back rule as
  // NewSessionDialog. An agent conversation's too (round 3, R10): its chat is a new chat session on it.
  const [kind, setKind] = useState<SessionKind>(defaultSessionKind)
  // The saved settings — the source of the checkbox initial values and the input to the roll chain calculation
  const [savedRoll, setSavedRoll] = useState<RollConfig | null>(null)
  // The accounts as the person set them, the one to resume on first; null until they do (the saved order, or that one alone)
  const [editedChain, setEditedChain] = useState<string[] | null>(null)
  const [rollOn, setRollOn] = useState(false)
  const [rollPrompt, setRollPrompt] = useState('')
  // The Antigravity limit auto-resume choice (release step 9, preview): unticked on every open
  const [limitOn, setLimitOn] = useState(false)
  const [limitPrompt, setLimitPrompt] = useState('')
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
  const [loadedAgentRegs, setAgentRegs] = useState<{ id: string; name: string; missing: boolean }[] | null>(null)
  const [loadedAgentLoadError, setAgentLoadError] = useState<string | null>(null)
  const [agentId, setAgentId] = useState('')
  const [folderOk, setFolderOk] = useState<boolean | null>(null)
  const [refusal, setRefusal] = useState<{ text: string; final: boolean } | null>(null)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  // The other kinds' rows (release step 7, Task 6): the logged-in accounts and the registrations as read (null while read),
  // and the one picked of another kind (null: the entry's own kind, the window as before)
  const [loggedInAccounts, setLoggedInAccounts] = useState<Account[] | null>(null)
  const [allRegs, setAllRegs] = useState<AgentRegistration[] | null>(null)
  const [otherPick, setOtherPick] = useState<ContinueTarget | null>(null)
  // The account row's form, the old picker or the list with the other kinds, is decided once every read it depends on has
  // answered, so the form drawn first stays while the window is open: a list swapped in under an open dropdown took a click
  // to another kind's row (final review M-2). Until then a read counts as not back yet, and the window is as while its
  // login is checked: a Claude or Codex row's login check waits for the registrations (allRegs), an agent row's
  // registrations for the login check (loggedInAccounts). The registrations read waits for the agent search only when
  // there is an Antigravity or OpenCode registration, so a window with nothing of another kind is drawn as before.
  const options = allRegs !== null ? loadedOptions : null
  const selectedId = options !== null ? pickedId : ''
  const agentRegs = loggedInAccounts !== null ? loadedAgentRegs : null
  const agentLoadError = loggedInAccounts !== null ? loadedAgentLoadError : null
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
    let cancelled = false
    // Candidates are only logged-in accounts with the same provider as the original account —
    // resumeAccountOptions does the filtering. Cross-account between codex accounts is supported too,
    // by copying the rollout (the same mechanism as claude, with ipc branching on the path mapping).
    void Promise.all(
      accounts.map(async (a) => [a.id, await window.api.accounts.loginStatus(a.id)] as const)
    ).then((pairs) => {
      if (cancelled) return
      const loggedIn = new Set(pairs.filter(([, ok]) => ok).map(([id]) => id))
      // Each one is another kind's row too: the other provider's for a Claude or Codex row, all of them for an agent's
      setLoggedInAccounts(accounts.filter((a) => loggedIn.has(a.id)))
      // An agent conversation has no account to log in: its registrations are read below
      if (entry.agent) return
      // The owner goes in as an object: an unregistered owner is not in `accounts`, so looking it up by id
      // would fail and the provider would fall back to claude — offering claude accounts for a codex
      // transcript. Only registered accounts are passed as candidates.
      const opts = resumeAccountOptions(accounts, loggedIn, owner)
      setOptions(opts)
      setSelectedId(opts[0]?.id ?? '')
    }, () => {
      // A check that failed lists no account of another kind, so an agent row's own list is not held back by it; a Claude
      // or Codex row's stays as while it is checked, as before
      if (!cancelled) setLoggedInAccounts([])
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
  // of its agent. Read again for another entry, and nothing said about the last one stays. Every entry's window reads the
  // registrations: the other agents are another kind's rows (release step 7, Task 6).
  useEffect(() => {
    let cancelled = false
    setAllRegs(null)
    setOtherPick(null)
    setEditedChain(null)
    if (!entry.agent) {
      // A Claude or Codex row lists them only as another kind's rows, and its account row waits for them. The settings are
      // read first: with no registration that could be another kind's row there is nothing to wait for, and the row is
      // drawn with the login check, as before. Only with one is the start-up agent search awaited, then the settings read
      // again as below. A failed read lists none: the window is as before without them.
      void window.api.settings
        .getReviewerSettings()
        .then(async (s) => {
          if (continueTargets(entry, [], registrationsOf(null, s.reviewers)).other.length === 0) return []
          const det = await window.api.agentAccounts.state().catch((): AgentDetection | null => null)
          return registrationsOf(det, (await window.api.settings.getReviewerSettings()).reviewers)
        })
        .then(
          (regs) => !cancelled && setAllRegs(regs),
          () => !cancelled && setAllRegs([])
        )
      return () => {
        cancelled = true
      }
    }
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
        const regs = registrationsOf(det, s.reviewers)
        setAllRegs(regs)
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
  // Profiles are Claude/Codex sessions': an agent conversation carries none, and none goes to another kind (a profile's
  // accounts are its conversation's provider's)
  const carried = entry.agent || otherPick !== null ? null : resumeProfile(profiles, tabProfileId, savedProfile)
  const resumeAs = resumeAsLine(carried, t)

  const crossAccount = !entry.agent && otherPick === null && selectedId !== '' && selectedId !== entry.accountId
  // The account the session starts on: another kind's picked, else the entry's own pick
  const accountId = otherPick?.pick.kind === 'account' ? otherPick.pick.id : selectedId
  // The chain that actually goes to spawn, which the account slots show: the person's own, or the saved one after the provider
  // filter and the rotation reorder. An edit made for another account to resume on is not this one's
  const rollChain = !accountId ? [] : editedChain?.[0] === accountId ? editedChain : resumeRollAccountIds(savedRoll?.accountIds ?? null, accounts, accountId)
  const providerOfId = (id: string): Provider | null => {
    const a = accounts.find((x) => x.id === id)
    return a ? providerOf(a) : null
  }
  // The accounts a later slot may take, as New Session's: the same service's, signed in and in no other slot; the one a slot
  // holds stays listed in it
  const slotOptions = (held: string | null): Account[] =>
    accounts.filter((a) => a.id === held || (providerOf(a) === providerOfId(accountId) && !rollChain.includes(a.id) && (loggedInAccounts ?? []).some((x) => x.id === a.id)))
  // Several accounts roll by themselves, as in New Session; with one the box is the person's
  const multi = rollChain.length >= 2
  const rollChecked = multi || rollOn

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
  // answers (and the registrations the account row waits for), and `selectedId` is '' until then, which
  // alone makes chatAllowed false. Acting on either before it is known threw the seeded 대화 selection
  // away and never put it back. Same defect as NewSessionDialog's, with one more source of "not yet".
  useEffect(() => {
    if (otherPick !== null) return
    if (kind === 'chat' && !chatAllowed && !chatChecking && options !== null) setKind('terminal')
  }, [kind, chatAllowed, chatChecking, options, otherPick])

  // An agent conversation's 대화 (round 3, R10): as New Session offers its 대화 kind for an agent, while the Host holds agent
  // sessions and the agent has a registration (the account row's list, the one New Session's 대화 lists for it). Without
  // one it is disabled as a Claude entry's is when chat cannot start, and a 대화 seeded from the default falls back to 터미널
  // once the registrations are read and the Host has answered (`options` stays null for an agent: the Claude rule above
  // never acts on it). While the Host is still checking (chatChecking), as the Claude rule waits on it (round 3 fix round,
  // H4), nothing falls back: a 대화 the Host offers a moment later is kept.
  const agentChatAllowed = agentSessions && onOpenAgentSession !== undefined && agentRegs !== null && agentRegs.length > 0
  useEffect(() => {
    if (otherPick !== null) return
    if (entry.agent && kind === 'chat' && !agentChatAllowed && !chatChecking && agentRegs !== null) setKind('terminal')
  }, [entry.agent, kind, agentChatAllowed, chatChecking, agentRegs, otherPick])

  // The other kinds' rows (continueTargets), drawn as one list once the entry's own kind is known and another kind is there;
  // else the account row as before
  const targets = continueTargets(entry, loggedInAccounts ?? [], allRegs ?? [], owner)
  const grouped = (entry.agent ? agentRegs !== null : options !== null) && targets.other.length > 0
  // Other accounts of the agent beside the one the conversation is in: that one is then marked as the original
  const sameKindOthers = targets.other.some((x) => x.kind === entry.agent?.kind)
  const samePick: SessionPick | null = entry.agent ? (agentId !== '' ? { kind: 'agent', id: agentId } : null) : selectedId !== '' ? { kind: 'account', id: selectedId } : null
  // Whether the window starts an agent: another kind's agent picked, else the entry's own
  const toAgent = otherPick !== null ? otherPick.pick.kind === 'agent' : entry.agent !== undefined
  // The row is an Antigravity terminal's: its own conversation, or another agent's conversation continued there, never 대화
  const limitOffered = kind === 'terminal' && (otherPick !== null ? otherPick.pick.kind === 'agent' && otherPick.kind === 'antigravity' : entry.agent?.kind === 'antigravity')
  const limitFields = limitResumeFields(limitOffered, limitOn, limitPrompt)
  // Another registration, another kind of target, or 대화: what was ticked for the last one is not this one's
  const limitKey = limitOffered ? (otherPick !== null ? otherPick.pick.id : agentId) : ''
  useEffect(() => {
    setLimitOn(false)
    setLimitPrompt('')
  }, [limitKey])
  // Another kind picked: 대화 only where it can start one, the Host's answer awaited as the rules above await it
  const otherChat = otherPick !== null && continueTargetChat(otherPick, { chatEnabled, agentSessions: agentSessions && onOpenAgentSession !== undefined })
  useEffect(() => {
    if (otherPick !== null && kind === 'chat' && !otherChat && !chatChecking) setKind('terminal')
  }, [otherPick, kind, otherChat, chatChecking])

  const agentName = assistantLabel(entry, undefined)
  const agentState = continueDialogState(
    { folderExists: folderOk, choices: agentRegs, chosenId: agentId, starting, refusal, loadError: agentLoadError },
    (key) => t(key, { folder: cwd, agent: agentName, error: agentLoadError ?? '' })
  )
  // A Claude or Codex row's folder was checked before the window opened (HistoryBrowser), and is said gone only once a
  // start finds it so; an agent's row's is read above
  const otherCanOpen = otherPick !== null && continueOtherCanOpen({ target: otherPick, folderExists: entry.agent ? folderOk : (folderOk ?? true), starting, refusal })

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
  // Another account to resume on: what the person set for the others goes along within the service (a chain holds one)
  const pickAccount = (id: string): void => {
    if (editedChain?.[0] === accountId && providerOfId(id) === providerOfId(accountId)) setEditedChain(rollChainAfterPick(editedChain, id))
  }
  // A row of the list with the other kinds: the entry's own kind's is today's pick, another kind's is the person's consent to
  // continue there (ruling 7). What the last pick's start was refused for is not this one's; the row already picked, picked
  // again, is no other pick.
  const pickTarget = (p: SessionPick): void => {
    const cur = otherPick?.pick ?? samePick
    if (cur !== null && cur.kind === p.kind && cur.id === p.id) return
    const other = targets.other.find((x) => x.pick.kind === p.kind && x.pick.id === p.id) ?? null
    setOtherPick(other)
    setRefusal(null)
    if (p.kind === 'account') pickAccount(p.id)
    if (other !== null) return
    if (p.kind === 'agent') setAgentId(p.id)
    else setSelectedId(p.id)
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
        // A model profile that changed since the conversation was last open is put to the person (model profiles design 3.5)
        const r = await continueChatConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}) }, (d) => confirmModelChange(d, t))
        if (!mounted.current) return
        // Canceled: the window stays as it is, with nothing more to say
        if ('canceled' in r) return
        if ('tab' in r) {
          // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
          await registerAgentScheduleAfterStart({ id: r.tab.id, kind: 'chat', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
          onOpenAgentSession?.(r.tab)
          return
        }
        setRefusal({ text: tm(r.refusal) ?? '', final: refusalIsFinal(r.refusal) })
        return
      }
      const r = await continueConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}), ...limitFields }, (d) => confirmModelChange(d, t))
      if (!mounted.current) return
      if ('canceled' in r) return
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

  // Another kind's row: an account's session through the spawn with the continue memo (the window closes, as a resume's
  // does); an agent's through the memo here, its refusal said in the window as its own start's, and nothing started
  // without a memo (ruling 7)
  const continueOther = async (target: ContinueTarget): Promise<void> => {
    if (target.pick.kind === 'account') {
      onConfirm({
        accountIds: rollChain,
        kind,
        roll: rollChecked,
        rollPrompt: rollChecked ? rollPrompt.trim() || undefined : undefined,
        slackNotify: slackReady && slackNotify,
        schedule: schedOn ? (schedule ?? undefined) : undefined,
        bypassPermissions,
        continueFrom: { entryId: entry.id }
      })
      return
    }
    if (startingRef.current) return
    startingRef.current = true
    setStarting(true)
    setRefusal(null)
    try {
      // The folder may have gone while the window was open
      if (!(await window.api.system.pathExists(cwd))) {
        if (mounted.current) setFolderOk(false)
        return
      }
      const r = await continueInAgent(
        { brief: (entryId, folder) => window.api.history.continueBrief(entryId, folder), call: localAcpCall(cwd) },
        entry,
        kind,
        { agentId: target.pick.id, agentName: target.name, cwd, bypassPermissions, ...(slackReady && slackNotify ? { slack: true } : {}), ...limitFields }
      )
      if (!mounted.current) return
      if ('chat' in r) {
        // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
        await registerAgentScheduleAfterStart({ id: r.chat.id, kind: 'chat', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
        onOpenAgentSession?.(r.chat)
        return
      }
      if ('terminal' in r) {
        await registerAgentScheduleAfterStart({ id: r.terminal.sessionId, kind: 'terminal', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
        onOpenAgentTerminal?.(r.terminal)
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
      accountIds: rollChain,
      kind,
      roll: rollChecked,
      rollPrompt: rollChecked ? rollPrompt.trim() || undefined : undefined,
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
              disabled={starting || !(otherPick !== null ? otherChat : entry.agent ? agentChatAllowed : chatAllowed)}
              onClick={() => {
                pickKind('chat')
              }}
            >
              {t('session.kind.chat')}
            </button>
          </div>
          {/* A Host that runs no 대화 for this entry: no chat for a Claude entry, no agent sessions for an agent's (round 3 fix
              round, H5: the same window in the same state). An agent with no registration says nothing here. Another kind
              picked: that kind's */}
          {(toAgent ? !agentSessions : !chatEnabled) && !chatChecking && (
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
          {grouped ? (
            <div className={toAgent ? 'account-slot single' : 'account-slot'}>
              <span className="slot-label">{t('session.new.accountSlotPrimary')}</span>
              <SessionAccountSelect
                groups={continuePickGroups(targets, (x) => ((x.pick.kind === 'account' ? x.pick.id === entry.accountId : sameKindOthers && targets.same.includes(x)) ? x.name + t('session.resume.originalAccountSuffix') : x.name))}
                value={otherPick?.pick ?? samePick}
                onChange={pickTarget}
                disabled={starting}
              />
            </div>
          ) : entry.agent ? (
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
            <div className="account-slot">
              <span className="slot-label">{t('session.new.accountSlotPrimary')}</span>
              <AccountSelect
                accounts={options}
                value={selectedId}
                onChange={(id) => {
                  pickAccount(id)
                  setSelectedId(id)
                }}
                suffixOf={(a) => (a.id === entry.accountId ? t('session.resume.originalAccountSuffix') : null)}
              />
            </div>
          )}
          {/* The accounts it moves on to at a limit, as New Session's slots. An agent does not roll. */}
          {!toAgent &&
            rollChain.slice(1).map((id, i) => (
              <div className="account-slot" key={i + 1}>
                <span className="slot-label">{t('session.new.accountSlotRoll', { slot: i + 2 })}</span>
                <AccountSelect accounts={slotOptions(id)} value={id} onChange={(v) => setEditedChain(rollChain.map((x, j) => (j === i + 1 ? v : x)))} />
                <button
                  className="slot-remove"
                  aria-label={t('session.new.removeAccountSlot')}
                  title={t('session.new.removeAccountSlot')}
                  onClick={() => setEditedChain(rollChain.filter((_, j) => j !== i + 1))}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          {!toAgent && accountId !== '' && rollChain.length < MAX_ROLL_ACCOUNTS && slotOptions(null).length > 0 && (
            <button className="add-account" onClick={() => setEditedChain([...rollChain, slotOptions(null)[0].id])}>
              {t('session.new.addAccountSlot')}
            </button>
          )}
          {crossAccount && (
            <span className="roll-prompt-hint">{t('session.resume.crossAccountHint')}</span>
          )}
          {/* Another kind picked: where the conversation goes, and what of it goes along */}
          {otherPick !== null && (
            <span className="roll-prompt-hint">{otherPick.kind === entry.agent?.kind ? t('session.resume.otherAgentAccount', { account: otherPick.name }) : t('session.resume.otherAgent', { agent: continueTargetLabel(otherPick.kind) })}</span>
          )}
          {/* The agent's registrations that could not be read, said beside the list the accounts still fill */}
          {grouped && agentLoadError !== null && <span className="warn">{agentState.accountNotice}</span>}
        </div>
        {/* Rolling now applies to 대화 too (slice 4c) — see NewSessionDialog's own note. An agent does not roll. */}
        {!toAgent && (
          <label className="row check-small">
            <input type="checkbox" checked={rollChecked} disabled={multi} onChange={(e) => setRollOn(e.target.checked)} />
            {t('session.new.rollLabel')}
            {multi && <span className="check-note">{t('session.new.multiAccountAuto')}</span>}
          </label>
        )}
        {!toAgent && rollChecked && (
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
          </div>
        )}
        {limitOffered && <LimitResumeRow on={limitOn} onOn={setLimitOn} prompt={limitPrompt} onPrompt={setLimitPrompt} />}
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
          <ScheduleFields initial={schedule ?? savedSchedule} onChange={setSchedule} chat={kind === 'chat'} hintKey={resumeScheduleHintKey(entry, kind, otherPick)} />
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
            disabled={(otherPick !== null ? !otherCanOpen : entry.agent ? !agentState.canOpen : !selectedId) || (schedOn && !schedule)}
            onClick={otherPick !== null ? () => void continueOther(otherPick) : entry.agent ? () => void startAgent() : confirm}
          >
            {t('session.resume.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
