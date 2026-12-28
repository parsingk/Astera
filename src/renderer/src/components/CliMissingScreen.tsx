import { useState } from 'react'
import { BUILTIN_CATALOG, installGuideFor } from '../../../core/agents/catalog'
import { TERMINAL_PRESET_ORDER } from '../../../core/agents/detect'
import { installCommandFor, type InstallableCli } from '../../../core/install/cliInstall'
import { CATALOGS, LANGS } from '../../../core/i18n'
import { useI18n } from '../i18n/I18nProvider'
import { useCliInstall } from '../hooks/useCliInstall'
import { screenNameOf } from '../lib/agentListView'
import { AgentBadge } from './ProviderBadge'

/** The two programs, in the order they are offered. Neither is recommended over the other: the app
 *  runs both, and picking for someone is a claim this screen has no business making. */
const CLIS: readonly { id: InstallableCli; name: string; what: 'setup.claudeWhat' | 'setup.codexWhat' }[] =
  [
    { id: 'claude', name: 'Claude Code', what: 'setup.claudeWhat' },
    { id: 'codex', name: 'Codex', what: 'setup.codexWhat' }
  ]

/** The agents a person installs themselves, below those two (agents screen design 4.4), in the order the app lists them.
 *  Guidance only: the catalog's install command and docs, one click behind the same link, and no install button, because
 *  Astera never downloads or runs an installer for them. [다시 찾기] then finds what was installed. `models`: not its
 *  maker's own model but many, which says more than the maker's name. */
const AGENTS = TERMINAL_PRESET_ORDER.map((preset) => {
  const entry = BUILTIN_CATALOG.find((e) => e.presetKey === preset)!
  return { id: entry.id, preset, name: screenNameOf({ agentId: entry.id, name: entry.name }), publisher: entry.publisher, entry, models: preset === 'pi' || preset === 'opencode' }
})

// The phase union, the install call, the streamed log and the success re-check now live in
// hooks/useCliInstall.ts — Settings grew the same button (CliInstallRows.tsx) and two copies of this
// would have been two places to get the subscription and the `unseen` case right.

/**
 * The screen shown when neither program is installed and no registered agent can be picked either,
 * with no remote computer paired either: with both missing and no other agent to start, there is
 * nothing to run here (the gate is App.tsx's, with lib/appEntry.ts). Its last row is for a person whose
 * agents are all on another computer (remote verification design F5).
 *
 * It installs them rather than only naming them, with each vendor's own native installer for this
 * platform (core/install/cliInstall.ts holds the commands and why they are the native ones).
 *
 * Written for someone who has just installed the app and may never have opened a terminal. So the
 * command is not the first thing on screen — a button is, with a line saying where the download comes
 * from — and the command sits one click behind it for whoever wants to read or run it. The installer's
 * own output is behind the same kind of click, except on a failure, which is the one moment it is the
 * most useful thing here.
 *
 * It follows the stored language, and carries its own language switch. Those two go together: this
 * screen replaces the whole workbench, so the rail with the settings modal on it is never drawn, and
 * without a switch of its own a stored language someone cannot read would be a room with no door.
 */
export function CliMissingScreen({
  onFound,
  onSearchAgain,
  onRemote
}: {
  /** A fresh CLI check, once an install has made one appear. Handing it up is what takes this screen
   *  off the screen: App renders the workbench as soon as either one is present.
   *
   *  Existence, not runnability — the same question the gate in App.tsx that draws this screen asks,
   *  and it has to be the same one. Asked as "does `--version` succeed here", a CLI that installed
   *  perfectly well but that a toolchain manager refuses to run in the app's working directory would
   *  report back as still missing, and this screen would sit there offering to install what is
   *  already installed. */
  onFound: (installed: { claude: boolean; codex: boolean }) => void
  /** After [다시 찾기] ran main's search again: App reads what can be picked now, and answers true when that takes this
   *  screen away (an agent New Session can pick, as the gate in App.tsx asks, or Claude Code or Codex found after all). */
  onSearchAgain: () => Promise<boolean>
  /** [연결] on the last row: into the app, with Settings › Remote open (remote verification design F5). */
  onRemote: () => void
}): React.JSX.Element {
  const { t, lang, setLang } = useI18n()
  const [shown, setShown] = useState<string | null>(null) // whose command is expanded
  // [다시 찾기] in flight: held until main's search and App's read answered, and left held when App takes the screen away
  const [searching, setSearching] = useState(false)
  const { phase, log, logOpen, setLogOpen, logRef, install } = useCliInstall(onFound)

  const running = phase.state === 'running'
  const unseen = phase.state === 'unseen'
  const unseenName = unseen ? CLIS.find((c) => c.id === phase.cli)?.name : null

  // Finds programs only (main asks the OS where each one is): nothing is run, and nothing is installed
  const searchAgain = (): void => {
    setSearching(true)
    void window.api.agentAccounts
      .refresh()
      .catch(() => undefined)
      .then(() => onSearchAgain())
      .catch(() => false)
      .then((found) => {
        if (!found) setSearching(false)
      })
  }

  return (
    <div className="cli-missing">
      <h1>{t('setup.title')}</h1>
      {/* About the list below, which is not drawn while the app waits to be restarted */}
      {!unseen && <p>{t('setup.body')}</p>}

      {unseen ? (
        <>
          <p>{t('setup.notFoundYet', { name: unseenName ?? '' })}</p>
          <button
            type="button"
            className="cli-missing-primary"
            onClick={() => void window.api.system.relaunch()}
          >
            {t('setup.restart')}
          </button>
        </>
      ) : (
        <div className="cli-missing-actions">
          {CLIS.map(({ id, name, what }) => {
            const plan = installCommandFor(id, window.api.platform)
            const busy = running && phase.cli === id
            return (
              <div key={id} className="cli-missing-row">
                <div className="cli-missing-head">
                  <div>
                    <div className="cli-missing-name">{name}</div>
                    <div className="cli-missing-what">{t(what)}</div>
                  </div>
                  {plan && (
                    <button type="button" disabled={running} onClick={() => install(id)}>
                      {busy ? t('setup.installing') : t('setup.install')}
                    </button>
                  )}
                </div>
                {plan ? (
                  <>
                    <div className="cli-missing-source">
                      {t('setup.source', { host: plan.source })}
                      <button
                        type="button"
                        className="cli-missing-link"
                        onClick={() => setShown((prev) => (prev === id ? null : id))}
                      >
                        {shown === id ? t('setup.hideCommand') : t('setup.showCommand')}
                      </button>
                    </div>
                    {shown === id && <code>{plan.display}</code>}
                  </>
                ) : (
                  <div className="cli-missing-source">{t('setup.unsupported')}</div>
                )}
              </div>
            )
          })}
          <div className="cli-missing-agents">
            {AGENTS.map(({ id, preset, name, publisher, entry, models }) => {
              const guide = installGuideFor(entry, window.api.platform)
              return (
                <div key={id} className="cli-missing-row">
                  <div className="cli-missing-head">
                    <AgentBadge kind={preset} />
                    <div className="cli-missing-who">
                      <div className="cli-missing-name">{name}</div>
                      <div className="cli-missing-what">{models ? t('setup.manyModels') : publisher}</div>
                    </div>
                    {guide && (
                      // The design's name for this link (4.4): it opens a guide, a command and the docs, not a command alone
                      <button
                        type="button"
                        className="cli-missing-link"
                        onClick={() => setShown((prev) => (prev === id ? null : id))}
                      >
                        {shown === id ? t('setup.hideGuide') : t('setup.showGuide')}
                      </button>
                    )}
                  </div>
                  {guide && shown === id && (
                    <>
                      {guide.command !== undefined && <code>{guide.command}</code>}
                      <div className="cli-missing-source">
                        <button
                          type="button"
                          className="cli-missing-link"
                          onClick={() => void window.api.system.openExternal(guide.docs)}
                        >
                          {t('agentList.docs')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
          </div>
          {/* The agents may all be on another computer, and then nothing has to be installed on this one */}
          <div className="cli-missing-row">
            <div className="cli-missing-head">
              <div>
                <div className="cli-missing-name">{t('setup.remote.name')}</div>
                <div className="cli-missing-what">{t('setup.remote.what')}</div>
              </div>
              <button type="button" disabled={running} onClick={onRemote}>
                {t('settings.remote.connect.button')}
              </button>
            </div>
          </div>
        </div>
      )}

      {phase.state === 'done' && !phase.ok && (
        <p className="cli-missing-failed">
          {t('setup.failed')} {t('setup.failedHelp')}
        </p>
      )}

      {log !== '' && (
        <>
          <button
            type="button"
            className="cli-missing-link"
            onClick={() => setLogOpen((prev) => !prev)}
          >
            {logOpen ? t('setup.hideLog') : t('setup.showLog')}
          </button>
          {logOpen && (
            <pre ref={logRef} className="cli-missing-log">
              {log}
            </pre>
          )}
        </>
      )}

      {/* The door out of a language someone cannot read. The rail that normally holds this is not
          drawn on this screen, so without it the stored language would be final. */}
      <div className="cli-missing-lang">
        <span>{t('setup.language')}</span>
        {LANGS.map((l) => (
          <button
            key={l}
            type="button"
            className={`cli-missing-link${l === lang ? ' is-current' : ''}`}
            onClick={() => setLang(l)}
          >
            {CATALOGS[l].nativeName}
          </button>
        ))}
      </div>

      <button type="button" disabled={searching} onClick={searchAgain}>
        {t('agentList.searchAgain')}
      </button>
    </div>
  )
}
