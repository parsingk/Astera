import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentUsageStore, AgentUsageView } from '../../../core/agentTerminals/usage'
import { DETECTED_NAME, type AgentDetection } from '../../../core/agents/detect'
import { MAX_EXTERNAL_REVIEWERS, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { agentAccountRows, withAgentAdded, withAgentHidden, withAgentPath, type AgentAccountRowView } from '../lib/agentAccounts'
import { agentUsageView } from '../../../core/agentTerminals/usage'
import { PICK_KIND_LABEL, loadAgentPickData } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { AgentBadge } from './ProviderBadge'

interface RowProps {
  row: AgentAccountRowView
  usage: AgentUsageView | null
  onSavePath: (command: string) => string | null
  onHide: () => void
  onShow: () => void
}

/** One Antigravity or OpenCode registration (or the place for one) in Settings > Accounts. */
export function AgentAccountRow({ row, usage, onSavePath, onHide, onShow }: RowProps): React.JSX.Element {
  const { t, lang } = useI18n()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const name = row.reg?.name ?? DETECTED_NAME[row.preset]
  const state = row.status === 'missing' ? t('settings.agentAccounts.missing') : t(row.source === 'detected' ? 'settings.agentAccounts.found' : 'settings.agentAccounts.manual')
  const open = (): void => {
    setText(row.path ?? '')
    setError(null)
    setEditing(true)
  }
  const save = (): void => {
    const err = onSavePath(text)
    setError(err)
    if (err === null) setEditing(false)
  }
  return (
    <li className={`agent-acct-row${row.hidden ? ' is-hidden' : ''}`}>
      <div className="agent-acct-main">
        <AgentBadge kind={row.preset} />
        <span className="account-label">{t('session.pick.agentAccount', { name })}</span>
        <span className="settings-hint">{`${PICK_KIND_LABEL[row.preset]} · ${state}`}</span>
        <span className="settings-reviewer-actions">
          {row.hidden ? (
            <button onClick={onShow}>{t('settings.agentAccounts.show')}</button>
          ) : (
            <>
              {!editing && (
                <button onClick={open}>{t(row.status === 'found' ? 'settings.agentAccounts.changePath' : 'settings.agentAccounts.setPath')}</button>
              )}
              {row.reg !== null && <button className="ghost" onClick={onHide}>{t('settings.agentAccounts.hide')}</button>}
            </>
          )}
        </span>
      </div>
      {row.path !== null && <span className="agent-acct-path">{row.path}</span>}
      {editing && (
        <div className="settings-reviewer-row">
          <input
            className="settings-gen-input settings-reviewer-line"
            aria-label={t('settings.agentAccounts.pathLabel')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <span className="settings-reviewer-actions">
            <button onClick={save}>{t('settings.reviewer.save')}</button>
            <button onClick={() => setEditing(false)}>{t('settings.reviewer.cancel')}</button>
          </span>
        </div>
      )}
      {editing && error !== null && <span className="settings-hint is-warning">{error}</span>}
      {row.preset === 'antigravity' && usage !== null && usage.buckets.length > 0 && (
        <>
          {usage.buckets.map((b) => (
            <span key={b.name} className="settings-hint">
              {b.reset
                ? t('session.pick.usageReset', { bucket: b.name })
                : t('session.pick.usage', { bucket: b.name, percent: b.remainingPercent, date: new Date(b.resetTime).toLocaleString(lang) })}
            </span>
          ))}
          <span className="settings-hint">{t('settings.agentAccounts.checkedAt', { time: new Date(usage.checkedAt).toLocaleString(lang) })}</span>
        </>
      )}
    </li>
  )
}

/** The agent rows of Settings > Accounts: loads the registrations, the detection and the usage, and saves the edits. */
export function AgentAccountRows(): React.JSX.Element {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ReviewerSettings | null>(null)
  const [det, setDet] = useState<AgentDetection | null>(null)
  const [usage, setUsage] = useState<AgentUsageStore>({})
  const [searching, setSearching] = useState(false)
  const alive = useRef(true)

  // The settings a save writes back are read after the search under way, as loadAgentPickData reads them: read beside it,
  // they could be the list from before the start-up search, and a save would drop the registration it made
  const load = useCallback(async (): Promise<void> => {
    const data = await loadAgentPickData(window.api)
    if (!alive.current) return
    setDet(data.detection)
    setUsage(data.usage)
    setSettings(data.settings)
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  // The button waits with the small spinner while the search runs. A failed one says nothing: the search logs its own
  // failures and never rejects, so only the call to main can fail, and the app has no generic failure words for it
  const refresh = (): void => {
    setSearching(true)
    window.api.agentAccounts
      .refresh()
      .then(() => load())
      .catch(() => {})
      .finally(() => {
        if (alive.current) setSearching(false)
      })
  }

  /** Optimistic: shown at once, put back with a toast when the save fails */
  const save = (next: ReviewerSettings): void => {
    const prev = settings
    setSettings(next)
    window.api.settings
      .setReviewerSettings(next)
      .then((saved) => {
        if (!alive.current) return
        setSettings(saved)
        // The saved command is checked again so each row's status describes it, not the one before the edit
        void load()
      })
      .catch(() => {
        if (!alive.current) return
        setSettings(prev)
        toast.error(t('settings.reviewer.saveFailed'))
      })
  }

  const rows = agentAccountRows(settings?.reviewers ?? [], det)
  const now = Date.now()
  // One block of the account list: the agent rows, then the search that fills them
  return (
    <li className="agent-acct-block">
      <ul>
        {rows.map((row) => (
          <AgentAccountRow
            key={row.key}
            row={row}
            usage={row.reg === null ? null : agentUsageView(usage[row.reg.id], now)}
            onSavePath={(command) => {
              if (!settings) return t('settings.agentAccounts.invalidPath')
              const next = row.reg === null ? withAgentAdded(settings, row.preset, command) : withAgentPath(settings, row.reg.id, command)
              if ('error' in next) return next.error === 'limit' ? t('settings.reviewer.limit', { max: MAX_EXTERNAL_REVIEWERS }) : t('settings.agentAccounts.invalidPath')
              save(next)
              return null
            }}
            onHide={() => settings && row.reg && save(withAgentHidden(settings, row.reg.id, true))}
            onShow={() => settings && row.reg && save(withAgentHidden(settings, row.reg.id, false))}
          />
        ))}
      </ul>
      <div className="agent-acct-foot">
        <button disabled={settings === null || searching} onClick={refresh}>
          {searching && <span className="loading-spinner small" aria-hidden="true" />}
          {t('settings.agentAccounts.refresh')}
        </button>
      </div>
    </li>
  )
}
