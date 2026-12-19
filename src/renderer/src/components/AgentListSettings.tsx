import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, CircleCheck, Plus, RefreshCw, Search, Settings } from 'lucide-react'
import type { Message, MessageKey } from '../../../core/i18n'
import { testStateOf, type AgentState } from '../../../core/agents/agentStateNames'
import type { AgentCheck } from '../../../core/agents/agentChecks'
import type { AgentInstance } from '../../../core/agents/resolve'
import type { AgentRow } from '../../../core/agents/view'
import { catalogEntry } from '../../../core/agents/catalog'
import { declaredAgentOf } from '../../../core/agents/declared'
import { ROLES } from '../../../core/agents/types'
import { installCommandFor, type InstallableCli } from '../../../core/install/cliInstall'
import { MAX_EXTERNAL_REVIEWERS, REVIEWER_PRESETS, type ExternalReviewer } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { useAgentRegistrations } from '../hooks/useAgentRegistrations'
import { useCliInstall } from '../hooks/useCliInstall'
import {
  cannotStartActionsOf, cannotStartOf, declaredCommandLines, declaredModeOf, declaredSourceOf, kindLineOf, rowActionsOf, screenNameOf, stateLabelKey, visibleRows,
  type AgentFilter, type RowAction
} from '../lib/agentListView'
import { agentInUseText } from '../lib/agentAccounts'
import { agentBadgeKindOf } from '../lib/agentStatusBar'
import { arrowStep } from '../lib/arrowStep'
import { useDeclaredAgentList } from '../lib/pluginRows'
import { toast } from '../lib/toast'
import { AgentDetailsDialog } from './AgentDetailsDialog'
import { AgentBadge, ProviderBadge } from './ProviderBadge'

type External = Extract<AgentInstance, { kind: 'external' }>

const FILTERS: readonly AgentFilter[] = ['all', 'installed', 'available', 'plugin', 'custom']
const OS_NAMES: Readonly<Record<string, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const NATIVE_CLIS: ReadonlySet<string> = new Set<InstallableCli>(['claude', 'codex'])
/** The details whose value runs long: a path, where it comes from, what it runs, the last Test with its line. Each takes a
 *  whole line of the details, the others two to a line (the approved mockup). */
const WIDE_DETAILS: ReadonlySet<MessageKey> = new Set<MessageKey>(['agentList.detail.path', 'agentList.detail.source', 'agentList.detail.command', 'agentList.detail.lastTest'])

/** The agent's logo in its line's tile: Claude's and Codex's as their accounts show them, every other one's own mark, a
 *  plugin's from its plugin, a bot for one Astera has no mark for. */
function markOf(row: AgentRow): React.JSX.Element {
  if (row.kind === 'native') return <ProviderBadge provider={row.agentId === 'codex' ? 'codex' : 'claude'} />
  return <AgentBadge kind={agentBadgeKindOf(row.agentId) ?? 'custom'} agentId={row.agentId} />
}

const pad = (n: number): string => String(n).padStart(2, '0')
/** Local HH:mm of an ISO time; '' when it does not parse. */
function clockOf(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** Local YYYY-MM-DD HH:mm, for the last Test, which can be days old. */
function dateClockOf(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clockOf(iso)}`
}

const externalsOf = (row: AgentRow): External[] => row.instances.flatMap((i) => (i.kind === 'external' ? [i] : []))
const accountCountOf = (row: AgentRow): number => row.instances.reduce((n, i) => n + (i.kind === 'account' ? i.accountIds.length : 0), 0)

/** Settings › 에이전트 목록 (agents screen design 4.1): every agent Astera knows, from the Host's rows (agentList.read), with
 *  its state and its next step. The order, filters, screen names and buttons are lib/agentListView.ts's; what a button does
 *  to a registration is useAgentRegistrations's, on main's copy of it (the Host rows carry variable names only), so this tab
 *  asks and signs exactly as Settings › 에이전트 › 검토자 does. Opening the tab and reading the list run no agent program;
 *  only [다시 찾기] asks main to look where the programs are, and only [테스트] runs one, through the launch gate. */
export function AgentListSettings(p: { onOpenAccounts(): void; onAddCustom(): void; onOpenTerminal(regId: string): void; onOpenPlugins(): void }): React.JSX.Element {
  const { t } = useI18n()
  const regs = useAgentRegistrations()
  // A plugin's rows read this window's list of declared agents (why one cannot start, where it comes from): drawn again
  // each time it is set
  useDeclaredAgentList()
  // null while the first read is under way
  const [list, setList] = useState<{ rows: AgentRow[] } | { error: string } | null>(null)
  const [filter, setFilter] = useState<AgentFilter>('all')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  // What is open below a line: `guide:<agent id>` its install guide, `about:<line key>` its read-only details
  const [open, setOpen] = useState<Record<string, true>>({})
  // The registration whose 자세히 dialog is open
  const [details, setDetails] = useState<string | null>(null)
  // An answer that arrives after the tab is gone sets nothing
  const alive = useRef(true)

  const read = (): Promise<void> =>
    window.api.agentList.read().then(
      (r) => {
        if (alive.current) setList(r.ok ? { rows: r.rows } : { error: r.error })
      },
      (err: unknown) => {
        if (alive.current) setList({ error: err instanceof Error ? err.message : String(err) })
      }
    )
  useEffect(() => {
    alive.current = true
    // The first read waits for main's start-up search, which agentAccounts.state() awaits: the Host answers Claude and
    // Codex from the agent-search.json that search writes, and reads them as never searched before it. A failed answer
    // still reads, so the list says what is known.
    void window.api.agentAccounts
      .state()
      .catch(() => undefined)
      .then(read)
    return () => {
      alive.current = false
    }
  }, [])

  /** Main looks again where the programs are (it may register OpenCode it found), then the list and the
   *  registrations the buttons act on are read again. A failed search still reads: the list says what is known. */
  const searchAgain = async (): Promise<void> => {
    setSearching(true)
    await window.api.agentAccounts.refresh().catch(() => undefined)
    regs.reload()
    await read()
    if (alive.current) setSearching(false)
  }
  const install = useCliInstall(() => void searchAgain())

  const toggle = (key: string): void =>
    setOpen((o) => {
      if (!o[key]) return { ...o, [key]: true }
      const { [key]: _closed, ...rest } = o
      return rest
    })

  /** A plugin's agent is registered by main from its declaration (the line was consented to at the install). */
  const registerDeclared = async (key: string): Promise<void> => {
    const r = await window.api.settings.registerDeclaredAgent(key).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    if (!r.ok) toast.error('message' in r ? t(r.message.key, r.message.params) : r.error)
    regs.reload()
    await read()
  }

  /** A registration taken out, as Settings › 계정 takes out an account: main refuses while a session runs on it. */
  const removeRegistration = async (id: string): Promise<void> => {
    try {
      const out = await window.api.agentAccounts.remove(id, false)
      if (!out.ok) toast.error(agentInUseText(out.titles, t))
    } catch {
      toast.error(t('settings.reviewer.saveFailed'))
    }
    regs.reload()
    await read()
  }

  const registerRow = async (row: AgentRow, preset: (typeof REVIEWER_PRESETS)[number], command: string): Promise<void> => {
    const result = await regs.register({ name: screenNameOf(row), command, args: [...preset.args], preset: preset.key })
    if (result === 'limit') toast.error(t('settings.reviewer.limit', { max: MAX_EXTERNAL_REVIEWERS }))
    else if (result === 'invalid') toast.error(t('settings.reviewer.invalidCommand'))
    await read()
  }

  const stateText = (state: AgentState, check: AgentCheck | undefined, count: number): string =>
    state === 'ready' || state === 'error'
      ? t(stateLabelKey(state), { time: check === undefined ? '' : clockOf(check.at) })
      : state === 'accounts'
        ? count === 1
          ? t('agentList.state.accountsOne')
          : t(stateLabelKey(state), { count })
        : t(stateLabelKey(state))

  /** The details' last Test: the state it left the registration in, as the row says it (testStateOf), with its day and
   *  time, then the line the agent said when it failed. */
  const lastTestText = (check: AgentCheck): string => {
    const state = testStateOf(check)
    const when = dateClockOf(check.at)
    const head = state === 'ready' || state === 'error' ? t(stateLabelKey(state), { time: when }) : [t(stateLabelKey(state)), when].filter((x) => x).join(' · ')
    return head + (check.message ? ` · ${check.message}` : '')
  }

  /** The read-only details of a line: only what is known, never an "Unknown". `inst` is the registration the line is
   *  for; a row with several registrations says only what they share, each registration's line the rest. */
  const aboutOf = (row: AgentRow, inst: External | undefined, shared: boolean): Array<[MessageKey, string]> => {
    const roles = ROLES.filter((r) => row.roles[r].status === 'supported').map((r) => t(`agentList.role.${r}` as MessageKey))
    // A plugin's agent: the sides and lines its declaration names (none once the declaration is gone), never verified here
    const plugin = row.source === 'plugin'
    const declared = plugin ? declaredAgentOf(row.agentId) : undefined
    const mode = declared === undefined ? undefined : declaredModeOf(declared)
    const said = (m: Message): string => t(m.key, m.params)
    const check = inst?.lastCheck
    // 이 PC: the OS and the architecture, each only when known
    const os = OS_NAMES[window.api.platform] ?? window.api.platform
    const thisPc = os ? [os, window.api.arch].filter((x) => x).join(' ') : ''
    const lines: Array<[MessageKey, string | undefined]> = [
      ['agentList.detail.os', thisPc],
      ['agentList.detail.runtime', t('agentList.detail.runtimeLocal')],
      ['agentList.detail.path', inst?.command ?? (shared ? undefined : row.path)],
      ['agentList.detail.version', check?.version],
      [
        'agentList.detail.mode',
        plugin
          ? mode && [mode.acp && t('agentList.kind.acp'), mode.terminal && t('agentList.detail.modeTerminal')].filter((x) => x).join(' · ')
          : t(row.kind === 'native' ? 'agentList.kind.native' : 'agentList.kind.acp')
      ],
      ['agentList.detail.support', plugin ? t('session.pick.unverified') : roles.length > 0 ? roles.join(', ') : undefined],
      ['agentList.detail.chatCoordinator', row.chatCoordinator === undefined ? undefined : row.chatCoordinator.status === 'supported' ? t('agentList.detail.chatCoordinatorSupported') : t('session.pick.unverified')],
      ['agentList.detail.source', plugin ? said(declaredSourceOf(row)) : t(row.source === 'custom' ? 'agentList.detail.sourceCustom' : 'agentList.detail.sourceBuiltin')],
      ['agentList.detail.command', declared === undefined ? undefined : declaredCommandLines(declared).join(' · ')],
      ['agentList.detail.trust', inst?.trusted === undefined ? undefined : t(inst.trusted ? 'agentList.detail.trusted' : 'agentList.state.untrusted')],
      // Design 4.1: one line for every catalog agent; a custom registration's billing is not known, so its line is hidden
      ['agentList.detail.billing', row.source === 'builtin' ? t('agentList.detail.billingProvider') : undefined],
      ['agentList.detail.lastTest', check === undefined ? undefined : lastTestText(check)]
    ]
    const known = lines.flatMap(([label, value]) => (value === undefined || value === '' ? [] : [[label, value] as [MessageKey, string]]))
    // The approved mockup: the short values two to a line first, then the long ones a line each
    return [...known.filter(([label]) => !WIDE_DETAILS.has(label)), ...known.filter(([label]) => WIDE_DETAILS.has(label))]
  }

  const buttonOf = (a: RowAction, row: AgentRow, inst: External | undefined): React.JSX.Element | null => {
    // The registration as main holds it: the confirm shows it, and the Test and the save act on it
    const reg: ExternalReviewer | undefined = inst === undefined ? undefined : regs.settings?.reviewers.find((r) => r.id === inst.id)
    switch (a) {
      case 'search':
        return (
          <button key={a} disabled={searching} onClick={() => void searchAgain()}>
            {t('agentList.searchAgain')}
          </button>
        )
      case 'install-guide':
        // A custom agent has no guide to show
        return row.install === undefined ? null : (
          <button key={a} aria-expanded={open[`guide:${row.agentId}`] === true} onClick={() => toggle(`guide:${row.agentId}`)}>
            {t('agentList.action.install-guide')}
          </button>
        )
      case 'install-native': {
        // The app installer, as Settings › 정보 offers it: no command for this platform means no button
        if (!NATIVE_CLIS.has(row.agentId) || installCommandFor(row.agentId as InstallableCli, window.api.platform) === null) return null
        const phase = install.phase
        return (
          <button key={a} type="button" disabled={phase.state === 'running'} onClick={() => install.install(row.agentId as InstallableCli)}>
            {phase.state === 'running' && phase.cli === row.agentId ? t('setup.installing') : t('agentList.action.install-native')}
          </button>
        )
      }
      case 'register': {
        if (row.source === 'plugin') {
          return (
            <button key={a} onClick={() => void registerDeclared(row.agentId)}>
              {t('agentList.action.register')}
            </button>
          )
        }
        // Ruling R5: the preset's arguments, as the Host row carries none; no preset, no [등록]
        const preset = REVIEWER_PRESETS.find((x) => x.key === catalogEntry(row.agentId)?.presetKey)
        const command = row.path
        if (preset === undefined || command === undefined) return null
        return (
          <button key={a} disabled={regs.settings === null} onClick={() => void registerRow(row, preset, command)}>
            {t('agentList.action.register')}
          </button>
        )
      }
      case 'confirm':
        return (
          <button
            key={a}
            disabled={reg === undefined}
            onClick={() => {
              if (reg !== undefined) void regs.confirmRow(reg).then(read)
            }}
          >
            {t('agents.trust.confirm')}
          </button>
        )
      case 'details':
        // The approved mockup: the gear after the words, as the Plugins tab's Configure
        return (
          <button
            key={a}
            type="button"
            className="plugin-icon-btn"
            aria-label={t('agents.details.open')}
            title={t('agents.details.open')}
            disabled={reg === undefined}
            onClick={() => setDetails(reg?.id ?? null)}
          >
            <Settings size={15} aria-hidden="true" />
          </button>
        )
      case 'test':
        return (
          <button
            key={a}
            disabled={reg === undefined || regs.testing[reg.id] === true}
            onClick={() => {
              if (reg !== undefined) void regs.test(reg.id, reg.name).then(read)
            }}
          >
            {t('settings.reviewer.test')}
          </button>
        )
      case 'open-terminal':
        return inst === undefined ? null : (
          <button key={a} onClick={() => p.onOpenTerminal(inst.id)}>
            {t('agentList.action.open-terminal')}
          </button>
        )
      case 'accounts':
        return (
          <button key={a} onClick={p.onOpenAccounts}>
            {t('agentList.action.accounts')}
          </button>
        )
      case 'find-plugin':
        return (
          <button key={a} onClick={p.onOpenPlugins}>
            {t('agentList.action.find-plugin')}
          </button>
        )
      case 'remove':
        return inst === undefined ? null : (
          <button key={a} onClick={() => void removeRegistration(inst.id)}>
            {t('agentList.action.remove')}
          </button>
        )
      default:
        return null
    }
  }

  /** The install guide below a row: the command to copy, the docs, and for the older agent where to go instead. */
  const guideOf = (row: AgentRow): React.JSX.Element | null => {
    const g = row.install
    if (g === undefined || !open[`guide:${row.agentId}`]) return null
    const command = g.command
    return (
      <div className="agent-list-more">
        {command !== undefined && (
          <div className="settings-reviewer-row">
            <code className="settings-reviewer-line" title={command}>
              {command}
            </code>
            {/* The app's own clipboard path, as other screens copy: synchronous through main, so nothing is left to reject */}
            <button onClick={() => window.api.clipboard.writeText(command)}>{t('agentList.copy')}</button>
          </div>
        )}
        {/* A plugin may declare a command and no page */}
        {g.docs !== '' && (
          <div className="settings-reviewer-row">
            <button onClick={() => void window.api.system.openExternal(g.docs)}>{t('agentList.docs')}</button>
          </div>
        )}
      </div>
    )
  }

  /** The app installer's progress under the native row it runs for, as Settings › 정보 shows it. */
  const installProgressOf = (row: AgentRow): React.JSX.Element | null => {
    const phase = install.phase
    if (phase.state === 'idle' || phase.cli !== row.agentId) return null
    return (
      <div className="agent-list-more">
        {phase.state === 'done' && phase.ok && <span className="settings-hint">{t('settings.info.cliInstallDone')}</span>}
        {phase.state === 'done' && !phase.ok && (
          <span className="settings-hint is-warning">
            {t('setup.failed')} {t('setup.failedHelp')}
          </span>
        )}
        {phase.state === 'unseen' && (
          <div className="settings-reviewer-row">
            <span className="settings-hint">{t('setup.notFoundYet', { name: screenNameOf(row) })}</span>
            <button type="button" onClick={() => void window.api.system.relaunch()}>
              {t('setup.restart')}
            </button>
          </div>
        )}
        {install.log !== '' && (
          <div className="settings-reviewer-row">
            <button type="button" onClick={() => install.setLogOpen((prev) => !prev)}>
              {install.logOpen ? t('setup.hideLog') : t('setup.showLog')}
            </button>
          </div>
        )}
        {install.log !== '' && install.logOpen && (
          <pre ref={install.logRef} className="settings-cli-log">
            {install.log}
          </pre>
        )}
      </div>
    )
  }

  /** One line: an agent's row, or (`inst` with `sub`) one registration of a row that has several. `check`: the Test the
   *  state's time is from; `shared`: the row line of several registrations, which carries no button. Drawn as the approved
   *  mockup (12-20): a line of the Plugins tab's table, then what needs the person under it. */
  const lineOf = (
    row: AgentRow,
    o: { key: string; name: string; state: AgentState; check?: AgentCheck; inst?: External; sub?: boolean; shared?: boolean }
  ): React.JSX.Element => {
    const { key, name, state, inst } = o
    const about = `about:${key}`
    const expanded = open[about] === true
    // A plugin's agent that cannot start: its plugin on the row, taking out on each registration's line, never a start
    const refusal = cannotStartOf(row)
    // A row with several registrations shows only its state: each registration's line has the buttons
    const actions =
      refusal !== null ? cannotStartActionsOf(refusal, { row: !o.sub, registration: inst !== undefined }) : o.shared ? [] : rowActionsOf(row, state, inst?.preset)
    const id = inst?.id
    // The chip's colour: usable, failing, or neither
    const tone = refusal !== null || state === 'error' ? ' is-failed' : state === 'ready' || state === 'accounts' ? ' is-ready' : ''
    const testing = id !== undefined && regs.testing[id] === true
    const result = id !== undefined && !testing ? regs.results[id] : undefined
    const guide = o.sub ? null : guideOf(row)
    const progress = !o.sub && row.kind === 'native' ? installProgressOf(row) : null
    const notes = testing || result !== undefined || (!o.sub && refusal !== null) || guide !== null || progress !== null || expanded
    return (
      <div key={key} className={`agent-list-entry${o.sub ? ' agent-list-sub' : ''}${refusal !== null ? ' agent-list-dormant' : ''}`}>
        <div className="agent-list-main">
          {o.sub ? (
            <span className="agent-list-indent" />
          ) : (
            <span className="plugin-tile agent-list-tile" aria-hidden="true">
              {markOf(row)}
            </span>
          )}
          <div className="plugin-row-text">
            <span
              className="plugin-name agent-list-name"
              role="button"
              tabIndex={0}
              aria-expanded={expanded}
              title={name}
              onClick={() => toggle(about)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                toggle(about)
              }}
            >
              {name}
            </span>
            {!o.sub && <span className="plugin-row-desc agent-list-kind">{kindLineOf(row).map((m) => t(m.key, m.params)).join(' · ')}</span>}
          </div>
          <span className="plugin-row-status">
            <span className={`plugin-status${tone}`}>{refusal !== null ? t('agentList.state.cannotStart') : stateText(state, o.check, accountCountOf(row))}</span>
          </span>
          <span className="agent-list-actions">
            {[...actions.filter((a) => a !== 'details'), ...actions.filter((a) => a === 'details')].map((a) => buttonOf(a, row, inst))}
            <button
              type="button"
              className="plugin-icon-btn agent-list-expand"
              aria-expanded={expanded}
              aria-label={t(expanded ? 'agentList.collapse' : 'agentList.expand')}
              title={t(expanded ? 'agentList.collapse' : 'agentList.expand')}
              onClick={() => toggle(about)}
            >
              {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
            </button>
          </span>
        </div>
        {notes && (
          <div className="agent-list-notes">
            {!o.sub && refusal !== null && <span className="settings-hint is-warning">{t(refusal.key, refusal.params)}</span>}
            {testing && (
              <span className="settings-hint settings-reviewer-result">
                <span className="loading-spinner" /> {t('settings.reviewer.testing')}
              </span>
            )}
            {result !== undefined && (
              <span className={`settings-hint settings-reviewer-result${result.ok ? ' is-ok' : ' is-warning'}`}>
                {result.ok && <CircleCheck size={14} aria-hidden="true" />}
                {result.text}
              </span>
            )}
            {guide}
            {progress}
            {expanded && (
              <dl className="agent-list-about">
                {aboutOf(row, inst, o.shared === true).map(([label, value]) => (
                  <div key={label} className={`agent-list-pair${WIDE_DETAILS.has(label) ? ' full' : ''}`}>
                    <dt>{t(label)}</dt>
                    <dd>{label === 'agentList.detail.command' ? <code className="agent-list-code">{value}</code> : value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
      </div>
    )
  }

  /** A row's lines: one, or its state and then one indented line per registration (the same preset registered twice). */
  const linesOf = (row: AgentRow): React.JSX.Element[] => {
    const state = row.state ?? 'unsearched'
    const externals = externalsOf(row)
    const one = externals.length === 1 ? externals[0] : undefined
    if (externals.length <= 1) return [lineOf(row, { key: row.agentId, name: screenNameOf(row), state: one?.state ?? state, check: one?.lastCheck, inst: one })]
    // The row's state is its best registration's (view.ts's bestState), and so is its time
    const best = externals.find((i) => i.state === state)
    return [
      lineOf(row, { key: row.agentId, name: screenNameOf(row), state, check: best?.lastCheck, shared: true }),
      ...externals.map((inst) => lineOf(row, { key: inst.id, name: inst.name, state: inst.state ?? state, check: inst.lastCheck, inst, sub: true }))
    ]
  }

  const detailsOf = details === null ? undefined : regs.settings?.reviewers.find((r) => r.id === details)

  return (
    <div className="settings-group agent-list">
      {/* The approved mockup (12-20): the Plugins tab's tabs (ARIA's tabs pattern, the arrows move between them) and its
          toolbar */}
      <div className="agent-list-top">
        <div className="plugins-tabs" role="tablist" aria-label={t('settings.tab.agentList')}>
          {FILTERS.map((f) => (
            <button
              key={f}
              id={`agent-list-tab-${f}`}
              type="button"
              role="tab"
              aria-selected={filter === f}
              aria-controls="agent-list-panel"
              tabIndex={filter === f ? 0 : -1}
              className={'plugins-tab' + (filter === f ? ' active' : '')}
              onClick={() => setFilter(f)}
              onKeyDown={(e) => {
                const to = arrowStep(FILTERS, filter, e.key)
                if (to === null) return
                e.preventDefault()
                setFilter(to)
                document.getElementById(`agent-list-tab-${to}`)?.focus()
              }}
            >
              {t(`agentList.filter.${f}` as MessageKey)}
            </button>
          ))}
        </div>
        <div className="plugins-toolbar">
          <label className="plugins-search">
            <Search size={14} aria-hidden="true" />
            <input type="search" aria-label={t('agentList.search')} placeholder={t('agentList.search')} value={query} spellCheck={false} autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button type="button" className="plugins-add" disabled={searching} onClick={() => void searchAgain()}>
            <RefreshCw size={14} aria-hidden="true" />
            {t('agentList.searchAgain')}
          </button>
          <button type="button" className="primary plugins-add" onClick={p.onAddCustom}>
            <Plus size={14} aria-hidden="true" />
            {t('agentList.add')}
          </button>
        </div>
      </div>
      {list === null && <span className="loading-spinner" aria-hidden="true" />}
      {list !== null && 'error' in list && (
        <div className="settings-reviewer-row">
          <span className="settings-hint is-warning">{t('agentList.loadFailed')}</span>
          <button
            onClick={() => {
              setList(null)
              void read()
            }}
          >
            {t('agentList.retry')}
          </button>
        </div>
      )}
      {list !== null && 'rows' in list && (
        <div id="agent-list-panel" className="agent-list-table" role="tabpanel" aria-labelledby={`agent-list-tab-${filter}`}>
          <div className="agent-list-head" aria-hidden="true">
            <span />
            <span>{t('agentList.col.agent')}</span>
            <span>{t('agentList.col.status')}</span>
            <span />
          </div>
          <div className="agent-list-rows">{visibleRows(list.rows, filter, query).flatMap(linesOf)}</div>
        </div>
      )}
      {detailsOf !== undefined && (
        <AgentDetailsDialog
          registration={detailsOf}
          stored={regs.states?.stored[detailsOf.id] ?? []}
          onClose={() => setDetails(null)}
          onSave={async (next, secrets, needsConfirm) => {
            const saved = await regs.saveDetails(next, secrets, needsConfirm)
            await read()
            return saved
          }}
        />
      )}
    </div>
  )
}
