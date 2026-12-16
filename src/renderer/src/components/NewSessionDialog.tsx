import { useEffect, useRef, useState } from 'react'
import type {
  Account,
  DefaultAgent,
  BranchRef,
  ScheduleConfig,
  SessionKind,
  Provider,
  RepoProbe,
  WorktreeCreateProgress
} from '../../../core/types'
import type { UnattendedPermission } from '../../../core/chat/types'
import { providerOf } from '../../../core/providers/meta'
import { rollChainCandidates } from '../../../core/resume'
import { isSlackReady } from '../../../core/slack/ready'
import { useChatAvailability } from '../hooks/useChatAvailability'
import { useAccountStatus } from '../hooks/useAccountStatus'
import { branchPickerState, orderBranchesForPicker } from '../../../core/worktrees/base'
import {
  isWaitingReason,
  startBlockedBy,
  worktreeOption,
  repoUnknownHint,
  type StartBlocked
} from '../../../core/sessions/startBlocked'
import type { MessageKey } from '../../../core/i18n'
import { toast } from '../lib/toast'
import { registerAgentScheduleAfterStart } from '../lib/agentSchedule'
import { trackWorktreeCreate } from '../lib/worktreeCreate'
import { useI18n } from '../i18n/I18nProvider'
import { AccountSelect } from './AccountSelect'
import { AgentProfileField } from './AgentProfileField'
import { ModelProfileField, modelProfileFields, useModelProfileChoice } from './ModelProfileField'
import { permissionFields } from './agentProfilesText'
import { useAgentProfiles } from '../lib/agentProfiles'
import { BranchGlyph } from './BranchGlyph'
import { Select, type SelectOption } from './Select'
import { ScheduleFields } from './ScheduleFields'
import { StartingOverlay } from './WorktreeCreateStatus'
import { WorktreeFields } from './WorktreeFields'
import { agentStartFailureText, prepareAgentFolder, type AgentFolder } from '../lib/agentWorktree'
import { notifyCreated } from '../lib/worktreeBus'
import { spawnErrorMessage } from '../lib/spawnErrors'
import { X } from 'lucide-react'
import { backdropProps } from '../lib/backdrop'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import type { AgentDetection } from '../../../core/agents/detect'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import { defaultAgentPick, hasAccountGroup, loadAgentPickData, pickAfterKindSwitch, pickItemOf, pickValue, sessionPickGroups, type SessionPick } from '../lib/sessionPick'
import { SessionAccountSelect } from './SessionAccountSelect'
import { acpRefusalMessage, acpRowsOf, acpTabOf, createAgentSessionArgs, localAcpCall, type AcpTabRef } from '../lib/acpSessions'
import { callErrorText } from '../lib/remoteSessions'
import { limitResumeFields, startAgentTerminal, type AgentTerminalTab } from '../lib/agentTerminals'
import { LimitResumeRow } from './LimitResumeRow'

const SOFT_LIMIT = 12
const MAX_ROLL_ACCOUNTS = 3
// The full product names the two neighbouring warnings already use (codexMissingPre/claudeMissingPre)
// — cliFailsHere/cliFailsHereUnknown fill their own {cli} placeholder with this instead of the raw
// provider id, so all three lines name the tool the same way.
const CLI_LABEL: Record<Provider, string> = { claude: 'Claude Code CLI', codex: 'Codex CLI' }

export function NewSessionDialog({
  accounts,
  runningCount,
  initialCwd = null, // prefill from WorktreePanel's 'start session'
  onSpawn,
  onCancel,
  defaultSessionKind,
  initialPick,
  initialKind,
  runtimes = [],
  onRemote,
  agentSessions = false,
  onAgentSession,
  onAgentTerminal,
  onOpenAgentList,
  settingsOpen = false
}: {
  accounts: Account[]
  runningCount: number
  initialCwd?: string | null
  /** Which kind the dialog opens on (the Settings default). Seeds the selection below and nothing
   *  more — picking the other one here belongs to this session and is not written back. */
  defaultSessionKind: SessionKind
  /** Settings › 에이전트 목록's [터미널 열기] (agents screen design 3.2): the agent and the kind the dialog opens on. Like
   *  `initialCwd` and `defaultSessionKind` they seed the selection and start nothing: the person still presses 시작. */
  initialPick?: Extract<SessionPick, { kind: 'agent' }>
  initialKind?: SessionKind
  onSpawn: (opts: {
    accountIds: string[]
    cwd: string
    saveDefault: boolean
    kind: SessionKind
    roll: boolean
    rollPrompt?: string
    slackNotify: boolean
    /** The dialog's checkbox, absent when a profile is picked: an explicit value would win over the profile's permission. */
    bypassPermissions?: boolean
    /** The picked agent profile (Agent Profiles design §6), absent for None. */
    agentProfileId?: string
    /** chat takeover P8: the new chat session's unattended-permission policy. Absent for a terminal
     *  session, which has no such policy at all. */
    unattendedPermission?: UnattendedPermission
    useWorktree: boolean
    worktreeName?: string
    worktreeBaseRef?: string
    /** Set when a worktree is being made: the id its progress and Cancel go by (worktrees.create's opId). */
    worktreeOpId?: string
    repoRoot: string | null
    schedule?: ScheduleConfig
  }) => void | Promise<void>
  onCancel: () => void
  /** Paired Runtimes (remote runtime design Phase 9b): when there are any, the dialog opens with a choice of where
   *  the session runs, this computer first. Picking a Runtime hands over to its own dialog (`onRemote`). */
  runtimes?: Array<{ runtimeId: string; name: string }>
  onRemote?: (runtimeId: string) => void
  /** S5 Task 11: whether this computer's Host holds ACP agent sessions (it announced `acp-sessions`). Only then are the
   *  registered agents listed beside the accounts (S5c), and only then are they read. */
  agentSessions?: boolean
  /** An agent session started here, for its tab. */
  onAgentSession?: (tab: AcpTabRef) => void
  /** S5b Task 9: an agent terminal session (Antigravity, OpenCode) started from an agent picked in the Terminal kind, for its
   *  tab. Offered while `agentSessions` is (the same Host feature holds them). */
  onAgentTerminal?: (tab: AgentTerminalTab) => void
  /** The picker's last row, 에이전트 목록…: opens Settings › 에이전트 목록 above this dialog, which stays open beneath it.
   *  Without it the picker ends with its last item as before. */
  onOpenAgentList?: () => void
  /** Whether Settings is open above this dialog. When it goes from open to closed the agent data is read again, so an
   *  agent registered there is in the list at once. */
  settingsOpen?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [cwd, setCwd] = useState<string | null>(initialCwd)
  // Account slots — [0] is the primary account, slots 1 and 2 are the switch order once the limit is hit
  const [accountIds, setAccountIds] = useState<string[]>([accounts[0]?.id ?? ''])
  const [saveDefault, setSaveDefault] = useState(false)
  // Session kind — terminal (pty) or chat (a Host-owned line process, no terminal at all). Seeded
  // from the Settings default and forced back to 'terminal' below whenever chat is not available, so
  // the toggle never sticks on a choice the person cannot actually start. Changing it here is this
  // session's business — it is not written back to the setting.
  const [kind, setKind] = useState<SessionKind>(initialKind ?? defaultSessionKind)
  // A start of an agent session in flight: it may take minutes (the agent's initialize), and the dialog stays open
  const [agentStarting, setAgentStarting] = useState(false)
  // Whether the agent start under way makes a worktree: the choice when its folder step ran, so ticking the box mid-start
  // neither opens the creating overlay nor hides it
  const [agentWorktree, setAgentWorktree] = useState(false)
  // S5c: the registered agents sit in the account list beside the Claude and Codex accounts, Antigravity and OpenCode in
  // either kind and any other agent in Chat. Each kind lists them only while the Host holds its agent sessions and the
  // app can open their tabs. Picking one makes the session that agent's: no profile, roll or schedule is offered, since
  // the agent has its own sign-in and none of them reach it. `agentPick` is the picked registration's id, null while an
  // account is picked.
  const terminalAgentsOn = agentSessions && onAgentTerminal !== undefined
  const chatAgentsOn = agentSessions && onAgentSession !== undefined
  const [agentData, setAgentData] = useState<{ regs: ExternalReviewer[]; detection: AgentDetection | null; usage: AgentUsageStore; untrusted?: ReadonlySet<string> } | null>(null)
  const [agentPick, setAgentPick] = useState<string | null>(null)
  const [folderAgent, setFolderAgent] = useState<DefaultAgent | null>(null)
  // The folder's remembered agent is the first pick for that folder only (design §8.6, when the window opens): true once it
  // was applied or the person changed the kind, until the folder changes
  const folderAgentSettled = useRef(false)
  // Whether `agentPick` is the person's own pick in this dialog, not one the app made (a folder's remembered agent, the seed,
  // a kind switch's move): a folder picked after keeps it, as it keeps an account the person picked
  const agentPickedByPerson = useRef(false)
  // The agent `initialPick` names, until the person picks something else. The agents are read after the window opens, so
  // it is picked once the list has it, and again after a folder pick drops it: it names no folder's agent, and a folder's
  // remembered agent does not replace it.
  const seededAgent = useRef(initialPick?.id ?? null)
  // How many times Settings was closed over this dialog: each is one more read of the agent data
  const [settingsClosed, setSettingsClosed] = useState(0)
  const settingsWasOpen = useRef(settingsOpen)
  useEffect(() => {
    if (settingsWasOpen.current && !settingsOpen) setSettingsClosed((n) => n + 1)
    settingsWasOpen.current = settingsOpen
  }, [settingsOpen])
  // Read on open and after each close of Settings, and only while the Host holds agent sessions: a Host without them gets no
  // agent read at all. The list in view stays until the new read lands, so the picker does not blink.
  useEffect(() => {
    if (!agentSessions) return
    let cancelled = false
    void loadAgentPickData(window.api)
      .then((d) => !cancelled && setAgentData(d))
      .catch(() => !cancelled && setAgentData({ regs: [], detection: null, usage: {} }))
    return () => {
      cancelled = true
    }
  }, [agentSessions, settingsClosed])
  const [rollMode, setRollMode] = useState(false) // auto-resume toggle for a single account
  const [rollPrompt, setRollPrompt] = useState('') // text to send on a rolling resume (empty means the default)
  const [slackNotify, setSlackNotify] = useState(false) // Slack progress notifications
  // **전역 권한 모드가 이 칸의 기본값이다**(AgentPermissionMode, 기본 'yolo'). 초기값을 true 로 두는
  // 것은 아래 fetch 가 돌아오기 전의 한 프레임을 위해서다 — false 로 시작하면 기본이 켜짐인 설정에서
  // 체크박스가 꺼진 채 잠깐 보였다가 켜진다. 사람이 이 모달에서 끄면 그 세션에만 적용되고 전역
  // 설정은 그대로다: 이 체크박스는 언제나 "이번 세션"을 말한다. The Antigravity and OpenCode forms show the same box from
  // the same state (release step 5, Task 7a).
  const [bypassPermissions, setBypassPermissions] = useState(true) // start without permission prompts
  // The picked agent profile (Agent Profiles design §6), undefined for None: it fills the account list and decides the
  // permission, so the checkbox is hidden while one is picked.
  const [profileId, setProfileId] = useState<string | undefined>(undefined)
  const profiles = useAgentProfiles()
  const [slackReady, setSlackReady] = useState(false) // whether a webhook URL is configured — the checkbox is disabled when it is not
  // Both CLIs, because either one can be the missing one — the app opens with just one installed.
  // Two different questions live here, asked two different ways (design D3, fix round 2):
  // cliInstalled is cwd-independent ("is it on this machine at all", asked once on mount below) and
  // cliOk is per-folder ("does it run here", re-asked on every cwd change further down) — conflating
  // them into one `--version` call was round 1's mistake: a shell that cannot find a binary writes its
  // own "not recognized"/"not found" to stderr, which reads exactly like the binary itself refusing to
  // run once it exists, so a genuinely missing CLI took the wrong branch and hid the install prompt.
  const [cliInstalled, setCliInstalled] = useState({ claude: true, codex: true })
  const [cliOk, setCliOk] = useState({ claude: true, codex: true })
  // stderr's first line per CLI, from the same per-folder check as cliOk — undefined until a check
  // has actually failed with something to say (a passing check, one that hasn't run yet for this
  // folder, or one that died silently inside its own timeout all leave nothing to show)
  const [cliError, setCliError] = useState<{ claude?: string; codex?: string }>({})
  // Result of the git repo check (probeRepoRoot). `unknown` is git not answering within its short
  // deadline — a UNC or \\wsl$ folder — which leaves Start open and holds back only the worktree option.
  const [repoProbe, setRepoProbe] = useState<RepoProbe | null>(null)
  const repoRoot = repoProbe?.kind === 'repo' ? repoProbe.root : null
  // Whether the per-folder CLI check below is still running. It does not gate Start (see that effect),
  // but on a slow share it can take its full 10 s, and a line saying so beats silence.
  const [checkingCli, setCheckingCli] = useState(false)
  const [resolvingRepo, setResolvingRepo] = useState(false) // blocks start while the check runs — stops a spawn with the previous repoRoot
  const [useWorktree, setUseWorktree] = useState(false)
  const [wtName, setWtName] = useState('')
  // Base-branch candidates. null = not loaded yet (or the lookup failed) — the select stays hidden then and
  // creation falls back to the automatic detection, exactly as before this picker existed.
  const [branches, setBranches] = useState<BranchRef[] | null>(null)
  // git did not answer the branch-list question — shown as "could not check", never as an empty list
  const [branchesUnavailable, setBranchesUnavailable] = useState(false)
  const [wtBaseRef, setWtBaseRef] = useState('')
  // The effect below reads the current pick but must not re-run when it changes, or picking a branch would
  // immediately refetch the list. Same ref-mirror idiom as HistoryBrowser's accountFilterRef.
  const wtBaseRefRef = useRef('')
  wtBaseRefRef.current = wtBaseRef
  // Recurring command scheduler. ScheduleFields assembles the input, this only holds the result
  const [schedOn, setSchedOn] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleConfig | null>(null)
  // Shows the wait between the start click and the tab opening (splitting off a worktree takes a few
  // seconds: fetch, worktree add, copying the includes). This flag also stops a second click from
  // creating two worktrees.
  const [starting, setStarting] = useState(false)
  // What the worktree creation behind that wait is doing (stage, copy counts), whether it is done (the
  // session is starting), and whether Cancel was pressed. The tracker is the one creation being watched.
  const [wtProgress, setWtProgress] = useState<WorktreeCreateProgress | null>(null)
  const [wtCreated, setWtCreated] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const wtTrack = useRef<ReturnType<typeof trackWorktreeCreate> | null>(null)
  const touched = useRef(false)
  // On success App closes this modal (setShowNew(false)), so finally can run after unmount
  // Set again on every mount, not only in the initial value: StrictMode's dev-only unmount and remount
  // runs the cleanup once, and a ref left false then drops every progress report for the dialog's life.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    // isSlackReady (core/slack/ready.ts) shares its criteria with SlackNotifier.applyConfig() in
    // src/core/slack/notifier.ts — under the old condition that only looked at webhookUrl, a user who had set
    // only botToken + channelId could not tick the checkbox even though the bot path was actually on.
    void window.api.slack.getConfig().then((c) => setSlackReady(isSlackReady(c)))
    void window.api.settings
      .getAgentPermissionMode()
      .then((m) => setBypassPermissions(m === 'yolo'))
    // Existence, not runnability — asked once here because it does not depend on which folder gets
    // picked (design D3, fix round 2). The per-folder question below has its own effect on [cwd].
    void window.api.system.checkCliInstalled().then(setCliInstalled)
  }, [])

  useEffect(() => {
    // Loaded when the checkbox is ticked, not on every modal open — there is no reason to run git until the
    // user actually wants a worktree. A failure leaves branches null, which hides the select and lets
    // createWorktree detect the base as it always has — and when git did not answer, the dialog says the
    // list could not be checked instead of quietly showing nothing.
    if (!useWorktree || !repoRoot) return
    let cancelled = false
    setBranchesUnavailable(false)
    void window.api.worktrees
      .listBranches(repoRoot)
      .then(({ branches: list, detected }) => {
        if (cancelled) return
        // Reconcile rather than overwrite: the pick survives toggling the checkbox, but a pick left over
        // from a previous project folder does not — it is not in this repo's list, and keeping it left the
        // picker on its "nothing selected" placeholder
        const picker = branchPickerState({ branches: list, detected, current: wtBaseRefRef.current })
        if (picker.kind === 'unavailable') {
          // Not "no branches": git did not answer. The worktree option stays on and creation detects the
          // base automatically, but the person is told the list could not be checked.
          setBranches(null)
          setBranchesUnavailable(true)
          return
        }
        if (picker.kind === 'noBase') {
          // Nothing to fork from (a repo with no commits yet). Refusing here beats letting the start
          // button run: the loading overlay is opaque and covers the Cancel button, and outside-click
          // close is disabled while starting, so a failure mid-flight leaves no way out of the modal.
          toast.error(t('session.new.worktreeNoBase'))
          setUseWorktree(false)
          setBranches(null)
          return
        }
        setBranches(picker.branches)
        setWtBaseRef(picker.base)
      })
      .catch(() => {
        if (cancelled) return
        setBranches(null)
        setBranchesUnavailable(true)
      })
    return () => {
      cancelled = true
    }
  }, [useWorktree, repoRoot])

  // 세션이 돌 폴더에서 검사한다 — 앱의 cwd 에서 돌리면 toolchain 관리자가 읽을 manifest 가 없어
  // 무조건 통과하고, 그 통과를 믿은 채 세션만 죽는다(설계 D3). 폴더가 바뀌면 다시 묻는다.
  //
  // 이 결과(cliOk/cliError)는 아래 cliFailsHere 경고에만 쓰인다 — 최종 리뷰 파동(F1) 전에는 시작
  // 버튼도 이 답을 기다렸고(checkingCli), 그래서 검사가 끝나기 전 최대 10초 동안 폴더를 고르고도
  // 버튼이 죽어 있었다. cliMissing 이 이제 "설치돼 있는지" 만 묻고 "이 폴더에서 도는지"는 F5 의
  // 우회 재시도가 살아서 처리하므로, 이 검사의 답은 더 이상 버튼을 막을 이유가 없다 — 그래서
  // checkingCli 플래그는 없앴다: 아무것도 결정하지 않는 불을 들고 있을 이유가 없다.
  useEffect(() => {
    if (!cwd) return
    let cancelled = false
    setCheckingCli(true)
    void window.api.system
      .checkCli(cwd)
      .then((c) => {
        if (cancelled) return
        setCliOk({ claude: c.claude.ok, codex: c.codex.ok })
        setCliError({ claude: c.claude.error, codex: c.codex.error })
      })
      .catch(() => {
        /* An IPC failure says nothing about the CLI — keep the previous answer, just stop "checking" */
      })
      .finally(() => {
        if (!cancelled) setCheckingCli(false)
      })
    return () => {
      cancelled = true
      setCheckingCli(false)
    }
  }, [cwd])

  useEffect(() => {
    // git repo check plus the default-account preselect. A worktree session uses the mapping keyed by the original repo too
    if (!cwd) return
    let cancelled = false
    setResolvingRepo(true) // disable the start button until the check finishes so nothing spawns with the previous repoRoot
    // Drop the branch list the moment the folder changes. It belongs to the previous repository, and until
    // the new fetch lands the picker would be offering branches that are not in this repo at all.
    setBranches(null)
    setBranchesUnavailable(false)
    void (async () => {
      let probe: RepoProbe
      try {
        probe = await window.api.worktrees.isGitRepo(cwd)
      } catch {
        // An IPC failure is "could not check", not "not a repo" — Start stays open, the worktree option waits
        probe = { kind: 'unknown', reason: 'error' }
      } finally {
        if (!cancelled) setResolvingRepo(false)
      }
      if (cancelled) return
      setRepoProbe(probe)
      if (probe.kind !== 'repo') setUseWorktree(false)
      const root = probe.kind === 'repo' ? probe.root : null
      void window.api.projects.getDefaultAgent(root ?? cwd).then((a) => { if (!cancelled) setFolderAgent(a) }, () => {})
      const id = await window.api.projects.getDefaultAccount(root ?? cwd)
      if (cancelled || !id || touched.current || !accounts.some((a) => a.id === id)) return
      setAccountIds((prev) => (prev.includes(id) ? prev : [id, ...prev.slice(1)]))
    })()
    return () => {
      cancelled = true
      setResolvingRepo(false) // the check was discarded — clear it so nothing stays stuck (the new cwd's effect sets it back to true)
    }
  }, [cwd, accounts])

  const pick = async (): Promise<void> => {
    const dir = await window.api.system.pickFolder()
    if (dir) {
      touched.current = false // a new folder means a new preselect context
      setUseWorktree(false) // a new folder may be a different repo, so the previous folder's worktree option and name no longer apply
      setWtName('')
      // The old folder's remembered agent, and an agent picked for it, are not the new folder's; its own is read with its
      // repo probe (final review I2). An agent the person picked here is theirs, not the folder's: it stays, and the new
      // folder's remembered agent does not replace it. The same folder picked again is not read again, so it keeps what it has.
      if (dir !== cwd) {
        if (!agentPickedByPerson.current) setAgentPick(null)
        setFolderAgent(null)
        folderAgentSettled.current = agentPickedByPerson.current
      }
      setCwd(dir)
    }
  }

  // Only the undefined-tolerant wrapper is local to this file, the decision itself is delegated to providerOf
  const provider = (a: Account | undefined): Provider => (a ? providerOf(a) : 'claude')
  const primaryProvider = provider(accounts.find((a) => a.id === accountIds[0]))
  // The two questions kept apart (design D3, fix round 2) — see the cliInstalled/cliOk declarations
  // above for why one probe cannot safely answer both.
  const primaryInstalled = cliInstalled[primaryProvider]
  const primaryRunsHere = cliOk[primaryProvider]
  // Whether the CLI this account needs is missing from this machine at all — the only thing that
  // gates starting. primaryRunsHere (does it run in *this* folder) used to be folded in here too
  // (fix round 2), and that was the bug the final review wave found: a CLI a toolchain manager
  // refuses to run for this folder (Volta rejecting a broken package.json — the reviewer's own
  // machine) is exactly the case F5's one-shot bypass retry exists to survive, and gating Start on it
  // made that retry unreachable for the one machine it was built for — the shim was found, the
  // per-folder probe failed, Start stayed dead, nothing ever spawned, so the fix never ran. Kept out
  // of this flag on purpose now: primaryRunsHere still drives the cliFailsHere warning below (the
  // true, more specific statement) and F5 gets its chance. Still checked broadly, not just for a
  // plain single-account session — rolling supports codex too (codexCoordinator.ts) and so do Slack
  // notifications (turn completion is detected from rollout's task_complete), so this flag must not
  // hide either of those.
  const primaryCliMissing = !primaryInstalled
  // 대화 is available once the Host has announced the proc-* family — either provider's account can
  // open one. The poll lives in the hook, shared with ResumeDialog.
  const { enabled: chatEnabled, checking: chatChecking } = useChatAvailability()
  // Chat is offered once either can start one (R14): the proc-* family for an account, or the Host's agent sessions for
  // an agent. Without proc the Chat list has no account, and an account start there is blocked (see `blocked`).
  const chatOffered = chatEnabled || chatAgentsOn
  // The same login map the sidebar's account rows use — no new IPC. Only the roll slots consult it
  // (spec §15.4): slot 0 is where the user chose to run, and that choice fails visibly on its own.
  const { loginMap } = useAccountStatus(accounts)
  // A 대화 default falls back to 터미널 while it is unavailable — never written back, so the setting
  // survives a temporary gap (the Host still connecting) and chat is offered again once it clears.
  //
  // Gated on the Host having actually answered. Without that this fired on mount every time, because
  // an unanswered poll reads as "not enabled": the selection the setting had just seeded was dropped
  // before the Host could say yes, and nothing put it back afterwards (reported — the setting said
  // 대화 and the dialog opened on 터미널).
  useEffect(() => {
    if (kind === 'chat' && !chatOffered && !chatChecking) setKind('terminal')
  }, [kind, chatOffered, chatChecking])
  // Per-slot options: this slot's current value plus any account no other slot uses (no duplicates).
  // Rolling slots (1 and 2) only offer accounts with the same provider as the primary account, and
  // drop any account the login probe has answered "logged out" for (spec §15.4) — a slot already
  // holding an account keeps showing it regardless, so the control never renders with a value absent
  // from its own option list.
  const options = (slot: number): Account[] => {
    const live = slot === 0 ? null : new Set(rollChainCandidates(accounts.map((a) => a.id), loginMap))
    return accounts.filter(
      (a) =>
        (slot === 0 || provider(a) === primaryProvider) &&
        (a.id === accountIds[slot] || !accountIds.includes(a.id)) &&
        (live === null || a.id === accountIds[slot] || live.has(a.id))
    )
  }
  // The one account list (S5c Task 5): slot 0's accounts under Claude and Codex, then the agents this kind lists. A picked
  // agent the list no longer offers, or whose program is missing, leaves the dialog on the account form.
  const groups = sessionPickGroups({ sessionKind: kind, accounts: options(0), regs: agentData?.regs ?? [], commandExists: agentData?.detection?.commandExists ?? {}, usage: agentData?.usage ?? {}, now: Date.now(), terminalAgents: terminalAgentsOn, chatAccounts: chatEnabled, chatAgents: chatAgentsOn, untrusted: agentData?.untrusted })
  const groupsKey = groups.map((g) => g.kind + ':' + g.items.map((i) => pickValue(i.pick) + (i.disabled ? '!' : '')).join(',')).join('|')
  // The kind switch (R15): only an agent pick the new list lacks moves, or an account pick when no account is offered.
  // Not while Chat is still being checked: an unanswered Host lists no account there yet, which is not "none offered".
  useEffect(() => {
    if (kind === 'chat' && chatChecking) return
    if (agentPick === null && hasAccountGroup(groups)) return
    const current: SessionPick = agentPick !== null ? { kind: 'agent', id: agentPick } : { kind: 'account', id: accountIds[0] ?? '' }
    const next = pickAfterKindSwitch(current, groups)
    if (next === null || pickValue(next) === pickValue(current)) return
    agentPickedByPerson.current = false
    if (next.kind === 'agent') setAgentPick(next.id)
    else { setAgentPick(null); setAccountIds([next.id]) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, groupsKey, chatChecking, cwd])
  // The folder's remembered agent, the first time the list has it for the kind, unless the person has picked something
  // themselves or changed the kind; at most once per folder
  useEffect(() => {
    if (folderAgent === null || touched.current || folderAgentSettled.current) return
    const p = defaultAgentPick(folderAgent, kind, groups)
    if (p === null) return
    folderAgentSettled.current = true
    agentPickedByPerson.current = false
    setAgentPick(p.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderAgent, groupsKey, kind])
  useEffect(() => {
    const id = seededAgent.current
    if (id === null || agentPick === id) return
    const it = pickItemOf(groups, { kind: 'agent', id })
    if (it === undefined || it.disabled) return
    folderAgentSettled.current = true
    agentPickedByPerson.current = false
    setAgentPick(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupsKey, agentPick])
  // The person's kind: the folder's remembered agent is not applied after it
  const chooseKind = (k: SessionKind): void => {
    if (k !== kind) folderAgentSettled.current = true
    setKind(k)
  }
  const agentItem = agentPick === null ? undefined : pickItemOf(groups, { kind: 'agent', id: agentPick })
  const agentChosen = agentItem !== undefined && !agentItem.disabled ? agentItem : undefined
  const onPick = (p: SessionPick): void => {
    // The person's own pick ends the seeded one
    seededAgent.current = null
    if (p.kind === 'agent') {
      // The person's choice now: a folder's default must not replace it, nor a folder picked after drop it
      touched.current = true
      agentPickedByPerson.current = true
      setAgentPick(p.id)
      return
    }
    agentPickedByPerson.current = false
    setAgentPick(null)
    // Slot 0's own change, as its AccountSelect made it before S5c
    const v = p.id
    touched.current = true
    // Changing the primary account's provider collapses the rolling slots — a mixed chain cannot be built
    const nextProvider = provider(accounts.find((a) => a.id === v))
    setAccountIds((prev) =>
      nextProvider !== primaryProvider
        ? [v]
        : prev.map((x, i) => (i === 0 ? v : x))
    )
  }
  // One element, drawn in slot 0 of the account form and at the head of a picked agent's form (R12). With no agent in the
  // list it is slot 0's AccountSelect as it was before the agents came
  const picker = <SessionAccountSelect groups={groups} plainAccounts={options(0)} value={agentChosen ? agentChosen.pick : { kind: 'account', id: accountIds[0] }} onChange={onPick} disabled={starting || agentStarting} footer={onOpenAgentList ? { label: t('session.pick.agentList'), onSelect: onOpenAgentList } : undefined} />
  const canAdd =
    accountIds.length < MAX_ROLL_ACCOUNTS &&
    accounts.some(
      (a) =>
        provider(a) === primaryProvider && !accountIds.includes(a.id) && loginMap[a.id] !== false
    )
  // Whether rolling is on — with multiple accounts (2+) it is always on (checkbox pinned and disabled), with a single account the user toggles it
  const multi = accountIds.length >= 2
  // The current branch leads, outside any group: forking from what you are on is the common case, and the
  // automatic probe could never express it (it only looks at origin/*, main, master). orderBranchesForPicker
  // then puts remotes and locals in two runs — listBranches sorts the whole set by date, which interleaves
  // them and made the group headings repeat all the way down. Date order survives inside each run.
  const branchItems: SelectOption[] = orderBranchesForPicker(branches ?? []).map((b) => ({
    value: b.name,
    label: b.name,
    icon: <BranchGlyph />,
    group: b.current
      ? undefined
      : b.remote
        ? t('session.new.worktreeBaseRemote')
        : t('session.new.worktreeBaseLocal'),
    meta: b.current ? t('session.new.worktreeBaseCurrent') : b.updatedAt.slice(5, 10)
  }))

  const rollChecked = multi ? true : rollMode

  const wtOption = worktreeOption(repoProbe)
  const withWorktree = !!repoRoot && useWorktree
  const worktreeFields = (
    <WorktreeFields
      option={wtOption}
      unknownHint={repoUnknownHint(repoProbe?.kind === 'unknown' ? repoProbe.reason : 'error')}
      useWorktree={useWorktree}
      onUseWorktree={setUseWorktree}
      name={wtName}
      onName={setWtName}
      branchItems={branchItems}
      baseRef={wtBaseRef}
      onBaseRef={setWtBaseRef}
      showBase={!!branches && branches.length > 0}
      branchesUnavailable={branchesUnavailable}
    />
  )

  // The folder an agent session starts in: this folder, or a new worktree made for it the way an account's start makes
  // one (progress and Cancel on the same overlay). The start itself is the agent form's.
  const prepareAgentFolderHere = async (): Promise<AgentFolder> => {
    if (!cwd) return { kind: 'failed', raw: '' }
    setAgentWorktree(withWorktree && !!repoRoot)
    if (!withWorktree || !repoRoot) return { kind: 'ready', cwd, worktreeName: null }
    setWtProgress(null)
    setWtCreated(false)
    setCancelling(false)
    const track = trackWorktreeCreate(
      {
        on: (channel, cb) => window.api.on(channel, cb),
        cancelCreate: (opId) => window.api.worktrees.cancelCreate(opId)
      },
      crypto.randomUUID(),
      (p) => {
        if (!mounted.current) return
        if (p === null) setWtCreated(true)
        else setWtProgress(p)
      }
    )
    wtTrack.current = track
    try {
      return await prepareAgentFolder({
        cwd,
        worktree: { repoRoot, name: wtName, baseRef: wtBaseRef, opId: track.opId },
        create: window.api.worktrees.create,
        onWarning: (w) => toast.info(t(w.key, w.params)),
        onCreated: notifyCreated
      })
    } finally {
      track.stop()
      wtTrack.current = null
    }
  }
  const onAgentStarting = (s: boolean): void => {
    setAgentStarting(s)
    if (!s && mounted.current) {
      setAgentWorktree(false)
      setWtProgress(null)
      setWtCreated(false)
      setCancelling(false)
    }
  }

  const start = async (): Promise<void> => {
    if (!cwd || starting) return
    setStarting(true)
    setWtProgress(null)
    setWtCreated(false)
    setCancelling(false)
    const track = withWorktree
      ? trackWorktreeCreate(
          {
            on: (channel, cb) => window.api.on(channel, cb),
            cancelCreate: (opId) => window.api.worktrees.cancelCreate(opId)
          },
          crypto.randomUUID(),
          (p) => {
            if (!mounted.current) return
            if (p === null) setWtCreated(true)
            else setWtProgress(p)
          }
        )
      : null
    wtTrack.current = track
    try {
      // onSpawn (App.spawn) handles failures internally with a toast and does not reject — both
      // success and failure come back here, and on success App has already closed the modal so the
      // setStarting below is a no-op.
      await onSpawn({
        // Rolling used to be terminal-only (a Host-owned line process had no CLI to hook a rolling
        // resume into) — since slice 4c 대화 rolls too, so nothing here is kind-gated any more.
        accountIds,
        cwd,
        saveDefault,
        kind,
        roll: rollChecked,
        rollPrompt: rollChecked ? rollPrompt.trim() || undefined : undefined,
        slackNotify: slackReady && slackNotify,
        ...permissionFields(profileId, bypassPermissions),
        // Round 3, U1: a new chat session holds a request nobody answers (the command layer's option and a saved session's
        // choice are as they were; no screen offers the choice)
        ...(kind === 'chat' ? { unattendedPermission: 'hold' as const } : {}),
        useWorktree: withWorktree,
        worktreeName: wtName.trim() || undefined,
        worktreeBaseRef: wtBaseRef || undefined,
        ...(track ? { worktreeOpId: track.opId } : {}),
        repoRoot,
        schedule: schedOn ? (schedule ?? undefined) : undefined
      })
    } finally {
      track?.stop()
      wtTrack.current = null
      if (mounted.current) {
        setStarting(false)
        setCancelling(false)
        setWtProgress(null)
        setWtCreated(false)
      }
    }
  }

  // Cancel on the busy overlay: main aborts the creation and rolls back what it made; the create call
  // then rejects with WORKTREE_CANCELLED, App says so, and this dialog stays open to try again.
  const cancelWorktree = (): void => {
    if (!wtTrack.current || cancelling) return
    setCancelling(true)
    wtTrack.current.cancel()
  }

  // Chat offered through the Host's agent sessions alone lists no account, so an account start there has none (R14). Not
  // said while the Host's answer is awaited: that is not yet "no proc".
  const blocked = kind === 'chat' && !chatEnabled && !chatChecking ? 'no-account' : startBlockedBy({
    cwd: cwd ?? '',
    starting,
    resolvingRepo,
    accountIds,
    cliMissing: primaryCliMissing,
    schedOn,
    hasSchedule: schedule !== null
  })

  return (
    // While starting, an outside click does not close this — the worktree creation and spawn already
    // under way are not cancelled, so if only the modal disappears the user mistakes it for a cancel.
    // Cancelling a worktree creation is the overlay's own Cancel button.
    <div className="modal-backdrop" {...backdropProps(() => !starting && !agentStarting && onCancel())}>
      <div className="modal new-session" onClick={(e) => e.stopPropagation()}>
        {(starting || (agentStarting && agentWorktree)) && (
          <StartingOverlay
            withWorktree={starting ? withWorktree : agentWorktree}
            progress={wtProgress}
            created={wtCreated}
            cancelling={cancelling}
            onCancel={cancelWorktree}
          />
        )}
        <h2>{t('session.new.title')}</h2>
        {runtimes.length > 0 && onRemote && (
          <div className="field">
            <label>{t('remote.sessions.runtime')}</label>
            <Select
              items={[
                { value: 'local', label: t('remote.sessions.thisComputer') },
                ...runtimes.map((r) => ({ value: r.runtimeId, label: r.name }))
              ]}
              value="local"
              onChange={(v) => v !== 'local' && onRemote(v)}
            />
          </div>
        )}
        {runningCount >= SOFT_LIMIT && (
          <p className="warn">{t('session.new.runningWarning', { count: runningCount })}</p>
        )}
        {/* Gated on the dedicated existence probe (cliInstalled), not on whether the per-folder check
            said anything — round 1 tried inferring "not installed" from an absent stderr line, but a
            shell running a binary it cannot find still writes its own "not recognized"/"not found",
            which reads exactly like the binary complaining once installed. That made a genuinely
            missing CLI take the "does not run in this folder" branch below instead of this one,
            hiding the install prompt for the one case that most needs it (design D3). */}
        {!agentChosen && !primaryInstalled && (
          <p className="warn">
            {t(
              primaryProvider === 'codex'
                ? 'session.new.codexMissingPre'
                : 'session.new.claudeMissingPre'
            )}{' '}
            <code>
              {primaryProvider === 'codex'
                ? 'npm install -g @openai/codex'
                : 'npm install -g @anthropic-ai/claude-code'}
            </code>{' '}
            {t('session.new.cliMissingPost')}
          </p>
        )}
        {/* The kind is the first decision — how the session runs at all — so it heads the form as its
            own section, ruled off from the folder and account it applies to. Placed between those two
            it read as one more field of the same run, and where the kind ended and the account began
            could not be told apart (reported from a hand check of the dialog). */}
        <div className="field kind-field">
          <label>{t('session.new.kindLabel')}</label>
          <div className="kind-segmented">
            {/* Held while an agent starts: leaving its form would drop its reply */}
            <button
              type="button"
              className={`segmented${kind === 'terminal' ? ' active' : ''}`}
              disabled={agentStarting}
              onClick={() => chooseKind('terminal')}
            >
              {t('session.kind.terminal')}
            </button>
            <button
              type="button"
              className={`segmented${kind === 'chat' ? ' active' : ''}`}
              disabled={!chatOffered || agentStarting}
              onClick={() => chooseKind('chat')}
            >
              {t('session.kind.chat')}
            </button>
          </div>
          {!chatOffered && !chatChecking && (
            <span className="kind-note">{t('session.new.kindHostOld')}</span>
          )}
        </div>
        <div className="field">
          <label>{t('session.field.projectFolder')}</label>
          <div className="row">
            <span className="path">{cwd ?? t('session.new.folderNotSelected')}</span>
            <button onClick={() => void pick()} disabled={agentStarting}>
              {t('session.new.pickFolder')}
            </button>
          </div>
        </div>
        {agentChosen && kind === 'chat' && onAgentSession ? (
          <AgentChatStart
            picker={picker}
            agent={{ id: agentChosen.pick.id, name: agentChosen.name }}
            preset={agentChosen.kind}
            cwd={cwd}
            onOpen={onAgentSession}
            onCancel={onCancel}
            onStarting={onAgentStarting}
            worktree={worktreeFields}
            prepareFolder={prepareAgentFolderHere}
            checking={resolvingRepo}
            slackReady={slackReady}
            remember={saveDefault} onRemember={setSaveDefault} rememberAt={cwd ? (repoRoot ?? cwd) : null}
            bypass={bypassPermissions} onBypass={setBypassPermissions}
          />
        ) : agentChosen && kind === 'terminal' && onAgentTerminal ? (
          <AgentTerminalStart
            picker={picker}
            agent={{ id: agentChosen.pick.id, name: agentChosen.name }}
            preset={agentChosen.kind}
            cwd={cwd}
            onOpen={onAgentTerminal}
            onCancel={onCancel}
            onStarting={onAgentStarting}
            worktree={worktreeFields}
            prepareFolder={prepareAgentFolderHere}
            checking={resolvingRepo}
            slackReady={slackReady}
            remember={saveDefault} onRemember={setSaveDefault} rememberAt={cwd ? (repoRoot ?? cwd) : null}
            bypass={bypassPermissions} onBypass={setBypassPermissions}
          />
        ) : (
          <>
            {worktreeFields}
            <AgentProfileField
              profiles={profiles}
              accounts={accounts}
              value={profileId ?? ''}
              hint={t('agentProfiles.pick.permission')}
              onChange={(p, ids) => {
                setProfileId(p?.id)
                // The profile's accounts are the person's choice now: the folder's default account must not replace them
                if (p) {
                  touched.current = true
                  setAccountIds(ids)
                }
              }}
            />
            <div className="field">
              <label>{t('session.field.account')}</label>
              {accountIds.map((id, slot) => (
                <div className="account-slot" key={slot}>
                  <span className="slot-label">
                    {slot === 0
                      ? t('session.new.accountSlotPrimary')
                      : t('session.new.accountSlotRoll', { slot: slot + 1 })}
                  </span>
                  {/* Slot 0 is the one account list, agents included (R12); the roll slots keep AccountSelect */}
                  {slot === 0 ? (
                    picker
                  ) : (
                    <AccountSelect
                      accounts={options(slot)}
                      value={id}
                      onChange={(v) => {
                        if (slot === 0) touched.current = true
                        // Changing the primary account's provider collapses the rolling slots — a mixed chain cannot be built
                        const nextProvider = provider(accounts.find((a) => a.id === v))
                        setAccountIds((prev) =>
                          slot === 0 && nextProvider !== primaryProvider
                            ? [v]
                            : prev.map((p, i) => (i === slot ? v : p))
                        )
                      }}
                    />
                  )}
                  {slot > 0 && (
                    <button
                      className="slot-remove"
                      aria-label={t('session.new.removeAccountSlot')}
                      title={t('session.new.removeAccountSlot')}
                      onClick={() => setAccountIds((prev) => prev.filter((_, i) => i !== slot))}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
              {canAdd && (
                <button
                  className="add-account"
                  onClick={() =>
                    setAccountIds((prev) => {
                      const next = accounts.find(
                        (a) => provider(a) === primaryProvider && !prev.includes(a.id)
                      )
                      return next ? [...prev, next.id] : prev
                    })
                  }
                >
                  {t('session.new.addAccountSlot')}
                </button>
              )}
            </div>
            {/* Rolling now applies to 대화 too (slice 4c) — its resume path copies the transcript into
                the next account exactly as 터미널's does, so the same chain mechanism can hook into it.
                Unguarded by kind, with the schedule and Slack rows kept in the same order after it
                (spec §5.6). */}
            <label className="row check-small">
              <input
                type="checkbox"
                checked={rollChecked}
                disabled={multi}
                onChange={(e) => setRollMode(e.target.checked)}
              />
              {t('session.new.rollLabel')}
              {multi && <span className="check-note">{t('session.new.multiAccountAuto')}</span>}
            </label>
            {rollChecked && (
              <div className="field roll-prompt-field">
                {/* Keep the placeholder in sync with the actual default claudeCoordinator.ts and codexCoordinator.ts send
                    (the rolling.continuePrompt key) — that key follows the app language too, so in both ko
                    and en, session.new.rollPromptPlaceholder and rolling.continuePrompt must hold the same value. */}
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
            {/* The label follows the field below it: a 대화 gets a prompt sent as a new turn, a 터미널 gets a
                command run in its shell. */}
            <label className="row check-small">
              <input type="checkbox" checked={schedOn} onChange={(e) => setSchedOn(e.target.checked)} />
              {t(kind === 'chat' ? 'session.new.schedLabelChat' : 'session.new.schedLabel')}
            </label>
            {/* initial={schedule} restores the previous input when this is toggled off and back on —
                ScheduleFields loses its internal state on unmount, so the parent holds the last value that
                was valid (schedule) and feeds it back in. An intermediate input state with an empty command
                is not restored, because onChange emits null for it so it never reaches schedule — not a
                complete fix, but it covers the common case (toggling the checkbox). */}
            {schedOn && <ScheduleFields initial={schedule} onChange={setSchedule} chat={kind === 'chat'} />}
            {/* Slack notifications work for every provider — claude detects turn completion through the
                statusLine hook, codex through rollout's task_complete */}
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
            <label className="row check-small">
              <input type="checkbox" checked={saveDefault} onChange={(e) => setSaveDefault(e.target.checked)} />
              {t('session.new.saveDefaultAccount')}
            </label>
            {/* A picked profile decides the permission (its line sits under the picker) */}
            {profileId === undefined && (
              <label className="row check-small">
                <input
                  type="checkbox"
                  checked={bypassPermissions}
                  onChange={(e) => setBypassPermissions(e.target.checked)}
                />
                {t('session.new.bypassPermissions')}
              </label>
            )}
            {/* checkCli now runs in the chosen folder, not the app's own cwd, so a toolchain manager that
                refuses this folder's manifest gets caught here instead of killing the session after Start
                (design D3). Gated on primaryInstalled — the dedicated existence probe above — rather than
                on whether the per-folder check said anything, so this and the "not found" warning above
                are strictly mutually exclusive and neither can show for the wrong reason (fix round 2).
                When the per-folder check died inside its own timeout with nothing to say (a hung shell
                shim), there is no reason to quote — cliFailsHereUnknown reads sensibly without one instead
                of interpolating "undefined" into the sentence. */}
            {primaryInstalled && !primaryRunsHere && (
              <p className="warn-text">
                {cliError[primaryProvider] !== undefined
                  ? t('session.new.cliFailsHere', {
                      cli: CLI_LABEL[primaryProvider],
                      reason: cliError[primaryProvider] as string
                    })
                  : t('session.new.cliFailsHereUnknown', { cli: CLI_LABEL[primaryProvider] })}
              </p>
            )}
            <div className="row right">
              <button onClick={onCancel} disabled={starting}>
                {t('common.cancel')}
              </button>
              <button className="primary" disabled={starting || blocked !== null} onClick={() => void start()}>
                {t('session.new.start')}
              </button>
            </div>
            {/* 왜 못 누르는지 말한다. 다섯 조건 중 둘은 비동기로 늦게 풀려서, 다 골라 놓고도 버튼이 죽어
                있다가 갑자기 살아나는 것처럼 보였다(설계 D4) */}
            {blocked !== null && (
              // 기다리면 풀리는 사유에만 스피너가 붙는다. 글씨만으로는 "내가 뭘 안 했나" 와 "앱이 일하는
              // 중" 이 똑같이 읽히고, 회색 버튼 앞에서 사람이 찾는 답이 바로 그 둘 중 어느 쪽이냐다.
              <p className="modal-hint start-blocked">
                {isWaitingReason(blocked) && <span className="loading-spinner small" aria-hidden="true" />}
                {t(START_BLOCKED_KEY[blocked])}
              </p>
            )}
            {/* The per-folder CLI check does not hold Start, but on a slow share it can run for its full
                10 s — say it is running rather than leave the warning above to appear out of nowhere. */}
            {checkingCli && !starting && (
              <p className="modal-hint start-blocked">
                <span className="loading-spinner small" aria-hidden="true" />
                {t('session.new.checkingCli')}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** What a blocked Start says, by the reason startBlockedBy gives (the Claude form's and the agent forms' alike). */
const START_BLOCKED_KEY: Record<StartBlocked, MessageKey> = {
  'no-cwd': 'session.new.blocked.noCwd',
  'no-account': 'session.new.blocked.noAccount',
  'cli-missing': 'session.new.blocked.cliMissing',
  'no-schedule': 'session.new.blocked.noSchedule',
  'checking-folder': 'session.new.blocked.checkingFolder'
}

/** The scheduler and Slack rows of the Antigravity and OpenCode start forms (release step 5, mockup AgyStart): the
 *  Claude form's own rows (same classes, same ScheduleFields with its repeat dropdown), with the words of a session that
 *  is sent a command or a prompt and posts to its own Slack thread. The form holds the state. */
function AgentSchedSlackRows({
  chat,
  schedOn,
  onSchedOn,
  schedule,
  onSchedule,
  slackReady,
  slack,
  onSlack
}: {
  chat: boolean
  schedOn: boolean
  onSchedOn: (v: boolean) => void
  schedule: ScheduleConfig | null
  onSchedule: (v: ScheduleConfig | null) => void
  slackReady: boolean
  slack: boolean
  onSlack: (v: boolean) => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <>
      <label className="row check-small">
        <input type="checkbox" checked={schedOn} onChange={(e) => onSchedOn(e.target.checked)} />
        {t(chat ? 'session.new.schedLabelChat' : 'session.new.schedLabel')}
      </label>
      {schedOn && <ScheduleFields initial={schedule} onChange={onSchedule} chat={chat} hintKey={chat ? 'session.new.schedHintAgentChat' : 'session.new.schedHintAgent'} />}
      <label className="row check-small">
        <input type="checkbox" checked={slackReady && slack} disabled={!slackReady} onChange={(e) => onSlack(e.target.checked)} />
        {t('session.new.slackNotify')}
        {!slackReady && <span className="check-note">{t('session.new.slackNeedsWebhook')}</span>}
      </label>
      <span className="roll-prompt-hint slack-agent-hint">{t('session.new.slackAgentHint')}</span>
    </>
  )
}

/** The Chat kind with an agent picked in the account list (S5 Task 11, S5c): the agent started on this computer's Host in
 *  the dialog's folder (`sessions-create --agent`). Only the picker, Cancel and Start are offered, as for a Claude account (R13): no title or first message, and nothing
 *  an account's session takes (a profile, a roll) beyond its scheduler and Slack rows and its "권한 확인 없이 실행" box
 *  (release step 5). The session takes its default name and its first request is typed in it. A refusal is the app's own
 *  words, from its code. */
export function AgentChatStart({
  picker,
  agent,
  preset,
  cwd,
  onOpen,
  onCancel,
  onStarting,
  worktree,
  prepareFolder,
  checking,
  remember,
  onRemember,
  slackReady = false,
  rememberAt,
  bypass,
  onBypass
}: {
  picker: React.ReactNode
  agent: { id: string; name: string }
  /** The picked registration's preset: the model profile field is OpenCode's alone. */
  preset?: string
  cwd: string | null
  onOpen: (tab: AcpTabRef) => void
  onCancel: () => void
  onStarting: (s: boolean) => void
  worktree: React.ReactNode
  prepareFolder: () => Promise<AgentFolder>
  checking: boolean
  remember: boolean
  onRemember: (v: boolean) => void
  /** Whether a webhook is set: the Slack box is off and says so until it is. */
  slackReady?: boolean
  rememberAt: string | null
  /** "권한 확인 없이 실행" for this session (release step 5, Task 7a): the dialog's box, seeded from the app-wide mode as the
   *  Claude form's is. Ticked, Astera answers the agent's requests allow once; unticked, each opens a card. */
  bypass: boolean
  onBypass: (v: boolean) => void
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const [starting, setStarting] = useState(false)
  // The scheduler and Slack rows (release step 5): this form holds what they ask, as the Claude form's dialog does
  const [schedOn, setSchedOn] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleConfig | null>(null)
  const [slack, setSlack] = useState(false)
  const modelProfile = useModelProfileChoice(preset, rememberAt)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // What another agent's start was refused for is not this one's
  useEffect(() => setError(null), [agent.id])

  const start = async (): Promise<void> => {
    if (!cwd || starting) return
    setStarting(true)
    onStarting(true)
    setError(null)
    let kept: string | null = null
    try {
      const folder = await prepareFolder()
      if (!mounted.current) return
      if (folder.kind === 'cancelled') return setError(t('worktree.error.cancelled'))
      if (folder.kind === 'failed') return setError(tm(spawnErrorMessage(folder.raw)))
      kept = folder.worktreeName
      const r = await localAcpCall(folder.cwd)('sessions-create', createAgentSessionArgs({ agentId: agent.id, cwd: folder.cwd, title: '', prompt: '', bypassPermissions: bypass, ...(slackReady && slack ? { slack: true } : {}), ...modelProfileFields(preset, modelProfile.value) }))
      if (!mounted.current) return
      const [row] = r.status === 200 ? acpRowsOf([r.body]) : []
      // Its calls go through the folder it was started in, which main has just allowed
      if (row) {
        // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
        await registerAgentScheduleAfterStart({ id: row.id, kind: 'chat', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
        // The tab opens either way; a remember that fails needs no words
        if (remember && rememberAt !== null) void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'chat' }).catch(() => {})
        if (remember && rememberAt !== null && preset === 'opencode') void window.api.projects.setDefaultModelProfile(rememberAt, modelProfile.value || null).catch(() => {})
        return onOpen(acpTabOf(row, folder.cwd))
      }
      setError(agentStartFailureText(tm(acpRefusalMessage(r, { agent: agent.name, model: modelProfile.modelId })) ?? '', kept, t))
    } catch (err) {
      if (mounted.current) setError(agentStartFailureText(callErrorText(err), kept, t))
    } finally {
      if (mounted.current) {
        setStarting(false)
        onStarting(false)
      }
    }
  }

  const blockedBy = startBlockedBy({ cwd: cwd ?? '', starting: false, resolvingRepo: checking, accountIds: [], cliMissing: false, schedOn, hasSchedule: schedule !== null })
  const blocked = blockedBy ? t(START_BLOCKED_KEY[blockedBy]) : null
  return (
    <>
      <div className="field">
        <label>{t('session.field.account')}</label>
        <div className="account-slot single">
          <span className="slot-label">{t('session.new.accountSlotPrimary')}</span>
          {picker}
        </div>
      </div>
      <ModelProfileField preset={preset} value={modelProfile.value} onChange={modelProfile.setValue} />
      {worktree}
      <AgentSchedSlackRows
        chat={true}
        schedOn={schedOn}
        onSchedOn={setSchedOn}
        schedule={schedule}
        onSchedule={setSchedule}
        slackReady={slackReady}
        slack={slack}
        onSlack={setSlack}
      />
      <label className="row check-small"><input type="checkbox" checked={remember} onChange={(e) => onRemember(e.target.checked)} />{t('session.new.saveDefaultAccount')}</label>
      <label className="row check-small"><input type="checkbox" checked={bypass} onChange={(e) => onBypass(e.target.checked)} />{t('session.new.bypassPermissions')}</label>
      {error !== null && <p className="warn">{error}</p>}
      <div className="row right">
        <button onClick={onCancel} disabled={starting}>
          {t('common.cancel')}
        </button>
        <button className="primary" disabled={starting || blocked !== null} onClick={() => void start()}>
          {starting ? t('remote.sessions.starting') : t('session.new.start')}
        </button>
      </div>
      {blocked !== null && <p className="modal-hint start-blocked">{blocked}</p>}
    </>
  )
}

/** The Terminal kind with an agent picked in the account list (S5b Task 9, S5c): Start starts it on this computer's Host
 *  in the dialog's folder (`sessions-create --agent --kind terminal`). Only the picker, Cancel and Start are offered, as
 *  for a Claude account (R13): no title, and nothing an account's session takes, since the agent signs in on its own,
 *  beyond its scheduler and Slack rows and its "권한 확인 없이 실행" box (release step 5). The tab takes its default name.
 *  A refusal is the app's own words, from its code. */
export function AgentTerminalStart({
  picker,
  agent,
  preset,
  cwd,
  onOpen,
  onCancel,
  onStarting,
  worktree,
  prepareFolder,
  checking,
  remember,
  onRemember,
  slackReady = false,
  rememberAt,
  bypass,
  onBypass
}: {
  picker: React.ReactNode
  agent: { id: string; name: string }
  /** The picked registration's preset: the limit auto-resume row (release step 9, preview) is Antigravity's alone. */
  preset?: string
  cwd: string | null
  onOpen: (tab: AgentTerminalTab) => void
  onCancel: () => void
  onStarting: (s: boolean) => void
  worktree: React.ReactNode
  prepareFolder: () => Promise<AgentFolder>
  checking: boolean
  remember: boolean
  onRemember: (v: boolean) => void
  /** Whether a webhook is set: the Slack box is off and says so until it is. */
  slackReady?: boolean
  rememberAt: string | null
  /** "권한 확인 없이 실행" for this session (release step 5, Task 7a): the dialog's box, seeded from the app-wide mode as the
   *  Claude form's is. Ticked, the agent's own flag that approves without asking; unticked, it asks. Every resume keeps it. */
  bypass: boolean
  onBypass: (v: boolean) => void
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const [starting, setStarting] = useState(false)
  // The scheduler and Slack rows (release step 5): this form holds what they ask, as the Claude form's dialog does
  const [schedOn, setSchedOn] = useState(false)
  const [schedule, setSchedule] = useState<ScheduleConfig | null>(null)
  const [slack, setSlack] = useState(false)
  const modelProfile = useModelProfileChoice(preset, rememberAt)
  // The Antigravity limit auto-resume choice (release step 9, preview): unticked on every open and never remembered
  const [limitOn, setLimitOn] = useState(false)
  const [limitPrompt, setLimitPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // What another agent's start was refused for is not this one's
  useEffect(() => setError(null), [agent.id])
  useEffect(() => {
    setLimitOn(false)
    setLimitPrompt('')
  }, [agent.id])

  const start = async (): Promise<void> => {
    if (!cwd || starting) return
    setStarting(true)
    onStarting(true)
    setError(null)
    let kept: string | null = null
    try {
      const folder = await prepareFolder()
      if (!mounted.current) return
      if (folder.kind === 'cancelled') return setError(t('worktree.error.cancelled'))
      if (folder.kind === 'failed') return setError(tm(spawnErrorMessage(folder.raw)))
      kept = folder.worktreeName
      // Through the folder it starts in (a new worktree's path once made), which main allows; its tab's calls go through it too
      const r = await startAgentTerminal(localAcpCall(folder.cwd), { agentId: agent.id, cwd: folder.cwd, title: '', agentName: agent.name, bypassPermissions: bypass, ...(slackReady && slack ? { slack: true } : {}), ...limitResumeFields(preset === 'antigravity', limitOn, limitPrompt), ...modelProfileFields(preset, modelProfile.value), ...(modelProfile.modelId !== undefined ? { modelId: modelProfile.modelId } : {}) })
      if (!mounted.current) return
      // The schedule is the session's, by the id the Host gave it; the tab opens whether or not it was taken
      if ('tab' in r) await registerAgentScheduleAfterStart({ id: r.tab.sessionId, kind: 'terminal', schedOn, schedule, register: window.api.scheduler.registerAgent, warn: (k) => toast.error(t(k)) })
      // The tab opens either way; a remember that fails needs no words
      if ('tab' in r && remember && rememberAt !== null) void window.api.projects.setDefaultAgent(rememberAt, { id: agent.id, kind: 'terminal' }).catch(() => {})
      if ('tab' in r && remember && rememberAt !== null && preset === 'opencode') void window.api.projects.setDefaultModelProfile(rememberAt, modelProfile.value || null).catch(() => {})
      if ('tab' in r) return onOpen(r.tab)
      setError(agentStartFailureText(tm(r.refusal) ?? '', kept, t))
    } catch (err) {
      if (mounted.current) setError(agentStartFailureText(callErrorText(err), kept, t))
    } finally {
      if (mounted.current) {
        setStarting(false)
        onStarting(false)
      }
    }
  }

  const blockedBy = startBlockedBy({ cwd: cwd ?? '', starting: false, resolvingRepo: checking, accountIds: [], cliMissing: false, schedOn, hasSchedule: schedule !== null })
  const blocked = blockedBy ? t(START_BLOCKED_KEY[blockedBy]) : null
  return (
    <>
      <div className="field">
        <label>{t('session.field.account')}</label>
        <div className="account-slot single">
          <span className="slot-label">{t('session.new.accountSlotPrimary')}</span>
          {picker}
        </div>
      </div>
      <ModelProfileField preset={preset} value={modelProfile.value} onChange={modelProfile.setValue} />
      {worktree}
      {preset === 'antigravity' && <LimitResumeRow on={limitOn} onOn={setLimitOn} prompt={limitPrompt} onPrompt={setLimitPrompt} />}
      <AgentSchedSlackRows
        chat={false}
        schedOn={schedOn}
        onSchedOn={setSchedOn}
        schedule={schedule}
        onSchedule={setSchedule}
        slackReady={slackReady}
        slack={slack}
        onSlack={setSlack}
      />
      <label className="row check-small"><input type="checkbox" checked={remember} onChange={(e) => onRemember(e.target.checked)} />{t('session.new.saveDefaultAccount')}</label>
      <label className="row check-small"><input type="checkbox" checked={bypass} onChange={(e) => onBypass(e.target.checked)} />{t('session.new.bypassPermissions')}</label>
      {error !== null && <p className="warn">{error}</p>}
      <div className="row right">
        <button onClick={onCancel} disabled={starting}>
          {t('common.cancel')}
        </button>
        <button className="primary" disabled={starting || blocked !== null} onClick={() => void start()}>
          {starting ? t('remote.sessions.starting') : t('session.new.start')}
        </button>
      </div>
      {blocked !== null && <p className="modal-hint start-blocked">{blocked}</p>}
    </>
  )
}
