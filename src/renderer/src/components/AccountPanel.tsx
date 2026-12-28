import { useEffect, useRef, useState } from 'react'
import type { Account, Provider } from '../../../core/types'
import type { Message, MessageKey } from '../../../core/i18n'
import { ACCOUNT_PRESETS, declaredSignInCommandOf, isAccountPreset, type AccountPreset } from '../../../core/agents/agentAccount'
import { declaredAgentOf, type DeclaredAgentList } from '../../../core/agents/declared'
import { DECLARED_AGENT_KEY } from '../../../core/agents/declaredKey'
import { DETECTED_NAME } from '../../../core/agents/detect'
import { MAX_REVIEWER_NAME } from '../../../core/settings/externalReviewers'
import { PROVIDERS, PROVIDER_META, providerOf } from '../../../core/providers/meta'
import { toast } from '../lib/toast'
import { useI18n } from '../i18n/I18nProvider'
import { useAccountStatus } from '../hooks/useAccountStatus'
import { useAccountUsage } from '../hooks/useAccountUsage'
import type { AgentAccounts } from '../hooks/useAgentAccounts'
import { AgentBadge, ProviderBadge } from './ProviderBadge'
import { FolderGlyph } from './FolderGlyph'
import { AccountRow } from './AccountRow'
import { AgentAccountRowList } from './AgentAccountRows'
import { backdropProps } from '../lib/backdrop'
import { useDeclaredAgentList } from '../lib/pluginRows'

/** The agents with accounts of their own beside the two providers: theirs is a registration, not an `Account` (agentAccount.ts).
 *  A string beside them is a declared agent's key: a plugin that gives its agent accounts (provider plugin SDK §4). */
type AccountKind = Provider | AccountPreset | (string & {})
const ACCOUNT_KINDS: readonly AccountKind[] = [...PROVIDERS, ...ACCOUNT_PRESETS]
const isDeclaredKind = (k: AccountKind): boolean => !isAccountPreset(k) && DECLARED_AGENT_KEY.test(k)
const kindName = (k: AccountKind): string =>
  isAccountPreset(k) ? DETECTED_NAME[k] : isDeclaredKind(k) ? (declaredAgentOf(k)?.name ?? k) : PROVIDER_META[k as Provider].displayName
const KindBadge = ({ kind }: { kind: AccountKind }): React.JSX.Element =>
  isAccountPreset(kind) ? <AgentBadge kind={kind} /> : isDeclaredKind(kind) ? <AgentBadge kind="plugin" agentId={kind} /> : <ProviderBadge provider={kind as Provider} />

/** The kinds the add dialog offers: the built-in ones, then each live declared agent whose plugin gives it accounts, in the
 *  list's order. Exported for the tests. */
export function accountKindsOf(list: DeclaredAgentList): AccountKind[] {
  return [...ACCOUNT_KINDS, ...list.agents.filter((a) => a.dormant === null && a.account !== undefined).map((a) => a.key)]
}

/** How a new account signs in: the agent's `/login`, or the steps its own first screen says. Exported for the tests. */
export const LOGIN_HINT: Record<Provider | AccountPreset, MessageKey> & Partial<Record<string, MessageKey>> = {
  claude: 'account.add.loginHintClaude',
  codex: 'account.add.loginHintCodex',
  antigravity: 'account.add.loginHintAntigravity',
  copilot: 'account.add.loginHintCommand',
  grok: 'account.add.loginHintScreen',
  kimi: 'account.add.loginHintCommand',
  qwen: 'account.add.loginHintScreen',
  pi: 'account.add.loginHintPi',
  'deepseek-harness': 'account.add.loginHintDeepSeek',
  hermes: 'account.add.loginHintHermes'
}

/** How a new account of `kind` signs in: the built-in words, or as its plugin declares: in a sign-in tab with the command
 *  it names, or in a session in the plugin's own words (the screen's where it gives none). Exported for the tests. */
export function loginHintOf(kind: AccountKind): Message {
  const a = isDeclaredKind(kind) ? declaredAgentOf(kind) : undefined
  if (a === undefined) return { key: LOGIN_HINT[kind] ?? 'account.add.loginHintScreen' }
  const command = declaredSignInCommandOf(kind)
  if (command !== null) return { key: 'account.add.loginHintPluginTerminal', params: { command } }
  const signIn = a.account?.signIn
  if (signIn?.in === 'session' && signIn.hint !== undefined) return { key: 'account.add.loginHintPlugin', params: { plugin: a.plugin.displayName, hint: signIn.hint } }
  return { key: 'account.add.loginHintScreen' }
}

/** DeepSeek's dsh-tui the search found beside its dsh, which adding the account allows to run too (dshTui.ts). Exported for
 *  the tests. */
export function TerminalProgramNote({ path }: { path: string }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <p className="modal-hint terminal-program">
      {t('account.add.terminalProgram', { path })}
      <br />
      {t('account.add.terminalProgramNote')}
    </p>
  )
}

interface DetectItem {
  /** The folder shown: an account's, or the one an agent's PC login is in. */
  path: string
  /** Null: it could not be told. */
  loggedIn: boolean | null
  label: string
  selected: boolean
  kind: AccountKind
  /** What agentAccounts.add takes for an agent's: its folder, null for the PC's own sign-in. */
  dir?: string | null
}

/** The kind of the account to add or import: a card for each, with its logo, a real radio inside. Exported for the tests. */
export function AccountKindPicker<K extends AccountKind>({
  name,
  kinds,
  value,
  onChange
}: {
  name: string
  kinds: readonly K[]
  value: K
  onChange: (k: K) => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="field">
      <label>{t('account.field.kind')}</label>
      <div className="account-kinds" role="radiogroup" aria-label={t('account.field.kind')}>
        {kinds.map((k) => (
          <label key={k} className="account-kind">
            <input type="radio" className="sr-only" name={name} checked={value === k} onChange={() => onChange(k)} />
            <KindBadge kind={k} />
            <span className="account-kind-name">{kindName(k)}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

/** `agents`: the registered agents found on this PC, listed after the accounts as Settings > 계정 lists them. */
export function AccountPanel({ accounts, agents }: { accounts: Account[]; agents: AgentAccounts }): React.JSX.Element {
  const { t, tm } = useI18n()
  const declared = useDeclaredAgentList()
  const { loginMap, emailMap, defaultIdByProvider } = useAccountStatus(accounts)
  const usage = useAccountUsage()
  // Which row has its usage detail open. One at a time, so the answer belongs to the list
  // rather than to each row. Keyed by account id — configDir can be shared by two accounts.
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addLabel, setAddLabel] = useState('')
  const [addCopySettings, setAddCopySettings] = useState(true)
  const [addProvider, setAddProvider] = useState<AccountKind>('claude')
  const [adding, setAdding] = useState(false)
  const [importDir, setImportDir] = useState<string | null>(null)
  const [importLabel, setImportLabel] = useState('')
  const [importProvider, setImportProvider] = useState<Provider>('claude')
  const [detectItems, setDetectItems] = useState<DetectItem[] | null>(null)
  // A ref, not only state: two clicks (or Enter and a click) in one frame both see the state still false.
  const importing = useRef(false)
  const [importBusy, setImportBusy] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const autoDetectDone = useRef(false)

  useEffect(() => {
    // "Loading finished" is not inferred from how many times the accounts prop's effect has run — under
    // React.StrictMode (main.tsx) the effect runs twice right after mount, which can produce a false
    // positive, so this queries directly to decide whether loading has finished.
    if (autoDetectDone.current) return
    autoDetectDone.current = true // set before the async query starts (guard against StrictMode double invocation)
    void window.api.accounts
      .list()
      .then((list) => {
        if (list.length === 0) void runDetect(true)
      })
      .catch(() => {
        /* Do not auto-open if the query fails */
      })
  }, [])

  const runDetect = async (isAuto: boolean): Promise<void> => {
    if (!isAuto) setDetecting(true)
    try {
      // By itself it never offers an agent's account the person took out; asked, it shows one, not picked
      const [candidates, own] = await Promise.all([window.api.accounts.detect(), window.api.agentAccounts.candidates(!isAuto).catch(() => [])])
      if (isAuto && candidates.length + own.length === 0) return // the automatic trigger only opens when there are candidates
      setDetectItems([
        ...candidates.map((c) => ({ path: c.configDir, loggedIn: c.loggedIn, label: c.suggestedLabel, selected: true, kind: c.provider })),
        ...own.map((c) => ({ path: c.path, loggedIn: c.loggedIn, label: c.label, selected: !c.removed, kind: c.preset ?? c.plugin, dir: c.dir }))
      ])
    } catch (err) {
      console.warn('Account auto-detection failed', err)
      if (!isAuto)
        toast.error(
          t('account.detect.failed', { detail: err instanceof Error ? err.message : String(err) })
        )
    } finally {
      setDetecting(false)
    }
  }

  const toggleDetectItem = (idx: number): void => {
    setDetectItems((items) => items?.map((it, i) => (i === idx ? { ...it, selected: !it.selected } : it)) ?? null)
  }

  const setDetectLabel = (idx: number, label: string): void => {
    setDetectItems((items) => items?.map((it, i) => (i === idx ? { ...it, label } : it)) ?? null)
  }

  const importSelected = async (): Promise<void> => {
    if (!detectItems || importing.current) return
    importing.current = true
    setImportBusy(true)
    let failCount = 0
    let refused: Message | null = null
    for (const item of detectItems.filter((it) => it.selected)) {
      try {
        if (isAccountPreset(item.kind) || isDeclaredKind(item.kind)) {
          const r = isAccountPreset(item.kind)
            ? await window.api.agentAccounts.add({ preset: item.kind, label: item.label.trim(), dir: item.dir })
            : await window.api.agentAccounts.add({ plugin: item.kind, label: item.label.trim(), dir: item.dir })
          if (!r.ok) {
            failCount++
            refused = r.message
          }
        } else {
          await window.api.accounts.import({ label: item.label.trim(), configDir: item.path, provider: item.kind as Provider })
        }
      } catch {
        failCount++
      }
    }
    if (detectItems.some((it) => it.selected && (isAccountPreset(it.kind) || isDeclaredKind(it.kind)))) await agents.reload()
    importing.current = false
    setImportBusy(false)
    setDetectItems(null)
    if (failCount > 0) toast.error([t('account.import.someFailed', { count: failCount }), tm(refused)].filter(Boolean).join(' '))
  }

  const openAdd = (): void => {
    setAddLabel('')
    setAddCopySettings(true)
    setAddProvider('claude')
    setAddOpen(true)
  }

  const submitAdd = async (): Promise<void> => {
    const label = addLabel.trim()
    if (!label) return
    if (adding) return
    setAdding(true)
    try {
      // A plugin's agent: its own folder under the plugin's root, signed in as its plugin says; nothing to copy settings from
      if (isDeclaredKind(addProvider)) {
        const r = await window.api.agentAccounts.add({ plugin: addProvider, label })
        if (!r.ok) {
          toast.error(tm(r.message) ?? '')
          return
        }
        await agents.reload()
        setAddOpen(false)
        return
      }
      if (isAccountPreset(addProvider)) {
        const r = await window.api.agentAccounts.add({ preset: addProvider, label, copySettings: addCopySettings })
        if (!r.ok) {
          toast.error(tm(r.message) ?? '')
          return
        }
        if (r.warning) toast.error(tm(r.warning) ?? '')
        await agents.reload()
        setAddOpen(false)
        return
      }
      const account = await window.api.accounts.create({ label, provider: addProvider as Provider })
      // Both providers import settings now. A brand-new account is never the default (it has no
      // credentials yet), so this always copies from an existing account rather than onto itself. If that
      // provider has nothing logged in there is no source, and syncSettings reports that.
      if (addCopySettings) {
        const r = await window.api.accounts.syncSettings(account.id)
        if (!r.ok) toast.error(t('account.add.syncFailed', { detail: tm(r.message ?? null) ?? '' }))
      }
      setAddOpen(false)
    } catch (err) {
      // Said, and the dialog stays for another try (audit UI-10).
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(false)
    }
  }

  const startImport = async (): Promise<void> => {
    const dir = await window.api.system.pickFolder()
    if (!dir) return
    // The provider is guessed from which of the two emails can be read — if it is wrong the user fixes it with the cards
    const claudeEmail = await window.api.accounts.emailOfDir(dir)
    const codexEmail = claudeEmail ? null : await window.api.accounts.emailOfDir(dir, 'codex')
    setImportProvider(codexEmail ? 'codex' : 'claude')
    setImportLabel(claudeEmail ?? codexEmail ?? dir)
    setImportDir(dir)
  }

  const submitImport = async (): Promise<void> => {
    const label = importLabel.trim()
    if (!label || !importDir || importFormBusy) return
    setImportFormBusy(true)
    try {
      await window.api.accounts.import({ label, configDir: importDir, provider: importProvider })
      setImportDir(null)
    } catch (err) {
      // A folder gone or unreadable is said, not left unhandled (audit UI-10).
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setImportFormBusy(false)
    }
  }
  /** The import form's submit in flight (audit UI-10). */
  const [importFormBusy, setImportFormBusy] = useState(false)
  /** An agent picked whose program the search did not find: said in the dialog, and nothing can be added. */
  const agentMissing = isAccountPreset(addProvider) && agents.det !== null && !agents.det.presets[addProvider].found

  return (
    <section className="account-panel">
      <header className="panel-header">
        <h2>
          {t('account.panel.title')} <span className="count">{accounts.length + agents.count}</span>
        </h2>
        <div className="panel-actions">
          <button
            className="icon-btn"
            aria-label={t('account.add.button')}
            title={t('account.add.button')}
            onClick={openAdd}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
              <line x1="8" y1="2.5" x2="8" y2="13.5" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
            </svg>
          </button>
          <button
            className="icon-btn"
            aria-label={t('account.import.button')}
            title={t('account.import.button')}
            onClick={() => void startImport()}
          >
            {/* This is a panel header toolbar, so it is bigger than the sidebar rows (14) — 16, the same as the +/⟳ SVGs beside it */}
            <FolderGlyph size={16} />
          </button>
          <button
            className="icon-btn"
            aria-label={t('account.detect.button')}
            title={t('account.detect.button')}
            disabled={detecting}
            onClick={() => void runDetect(false)}
          >
            {detecting ? <span className="loading-spinner" /> : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13.4 8a5.4 5.4 0 1 1-1.5-3.8" />
                <path d="M13.6 2.6V5.2H11" />
              </svg>
            )}
          </button>
        </div>
      </header>
      <ul>
        {accounts.map((a) => (
          <AccountRow
            key={a.id}
            account={a}
            loggedIn={loginMap[a.id]}
            email={emailMap[a.id]}
            isDefault={defaultIdByProvider[providerOf(a)] === a.id}
            usage={usage[a.configDir]}
            expanded={expandedId === a.id}
            onToggle={() => setExpandedId((cur) => (cur === a.id ? null : a.id))}
          />
        ))}
        <AgentAccountRowList
          settings={agents.settings}
          det={agents.det}
          usage={agents.usage}
          now={Date.now()}
          signIn={agents.signIn}
          expandedId={expandedId}
          onToggle={(id) => setExpandedId((cur) => (cur === id ? null : id))}
        />
        {accounts.length + agents.count === 0 && <li className="empty">{t('account.panel.empty')}</li>}
      </ul>
      {addOpen && (
        <div className="modal-backdrop" {...backdropProps(() => setAddOpen(false))}>
          {/* Wider than the other dialogs, its kind cards five a row (styles.css .modal.account-add) */}
          <div className="modal account-add" onClick={(e) => e.stopPropagation()}>
            <h2>{t('account.add.title')}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void submitAdd()
              }}
            >
              <AccountKindPicker name="add-provider" kinds={accountKindsOf(declared)} value={addProvider} onChange={setAddProvider} />
              <div className="field">
                <label>{t('account.field.label')}</label>
                <input
                  autoFocus
                  type="text"
                  value={addLabel}
                  maxLength={isAccountPreset(addProvider) || isDeclaredKind(addProvider) ? MAX_REVIEWER_NAME : undefined}
                  placeholder={t('account.add.labelPlaceholder')}
                  onChange={(e) => setAddLabel(e.target.value)}
                />
              </div>
              {/* Shown for every built-in kind: each imports from its own default account. A plugin's agent has no settings
                  Astera knows to copy */}
              {!isDeclaredKind(addProvider) && (
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={addCopySettings}
                    onChange={(e) => setAddCopySettings(e.target.checked)}
                  />
                  <span>{t('account.add.copySettingsLabel')}</span>
                </label>
              )}
              {agentMissing ? <p className="warn-text">{t('account.agent.notInstalled', { agent: kindName(addProvider) })}</p> : <p className="modal-hint">{tm(loginHintOf(addProvider))}</p>}
              {addProvider === 'deepseek-harness' && !agentMissing && agents.det?.presets['deepseek-harness'].terminal !== undefined && (
                <TerminalProgramNote path={agents.det.presets['deepseek-harness'].terminal} />
              )}
              {/* What Hermes asks before, which is not what the other agents ask before (spec 2026-12-19) */}
              {addProvider === 'hermes' && !agentMissing && <p className="modal-hint">{t('account.add.asksHermes')}</p>}
              <div className="row right">
                <button type="button" onClick={() => setAddOpen(false)}>
                  {t('common.cancel')}
                </button>
                <button className="primary" type="submit" disabled={adding || agentMissing || !addLabel.trim()}>
                  {adding ? t('account.add.adding') : t('account.add.button')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {importDir && (
        <div className="modal-backdrop" {...backdropProps(() => setImportDir(null))}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t('account.import.title')}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void submitImport()
              }}
            >
              <AccountKindPicker name="import-provider" kinds={PROVIDERS} value={importProvider} onChange={setImportProvider} />
              <div className="field">
                <label>{t('account.field.label')}</label>
                <input
                  autoFocus
                  type="text"
                  value={importLabel}
                  onChange={(e) => setImportLabel(e.target.value)}
                />
              </div>
              <div className="row right">
                <button type="button" onClick={() => setImportDir(null)}>
                  {t('common.cancel')}
                </button>
                <button className="primary" type="submit" disabled={!importLabel.trim()}>
                  {t('account.import.button')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {detectItems && (
        <div className="modal-backdrop" {...backdropProps(() => setDetectItems(null))}>
          <div className="modal detect" onClick={(e) => e.stopPropagation()}>
            <h2>{t('account.detect.title')}</h2>
            {detectItems.length === 0 ? (
              <p className="empty">{t('account.detect.empty')}</p>
            ) : (
              <ul className="detect-list">
                {detectItems.map((item, idx) => (
                  <li key={item.path} className="detect-row">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={() => toggleDetectItem(idx)}
                    />
                    <KindBadge kind={item.kind} />
                    <div className="detect-main">
                      <input
                        type="text"
                        value={item.label}
                        maxLength={isAccountPreset(item.kind) || isDeclaredKind(item.kind) ? MAX_REVIEWER_NAME : undefined}
                        onChange={(e) => setDetectLabel(idx, e.target.value)}
                      />
                      <span className="detect-path">{item.path}</span>
                    </div>
                    {item.loggedIn !== null && (
                      <span className={item.loggedIn ? 'badge ok' : 'badge'}>
                        {item.loggedIn ? t('account.status.loggedIn') : t('account.status.notLoggedIn')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="row right">
              <button type="button" onClick={() => setDetectItems(null)}>
                {t('common.cancel')}
              </button>
              {detectItems.length > 0 && (
                <button
                  className="primary"
                  type="button"
                  disabled={
                    importBusy ||
                    !detectItems.some((it) => it.selected) ||
                    detectItems.some((it) => it.selected && !it.label.trim())
                  }
                  onClick={() => void importSelected()}
                >
                  {t('account.detect.importSelected')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
