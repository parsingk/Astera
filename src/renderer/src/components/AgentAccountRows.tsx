import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentUsageStore, AgentUsageView } from '../../../core/agentTerminals/usage'
import { DETECTED_NAME, type AgentDetection } from '../../../core/agents/detect'
import { MAX_EXTERNAL_REVIEWERS, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { AGENT_PROGRAM, agentAccountRows, agentLoadOutcome, agentSearchDisabled, withAgentAdded, withAgentHidden, withAgentPath, writeAgentSettings, type AgentAccountRowView } from '../lib/agentAccounts'
import { agentUsageView } from '../../../core/agentTerminals/usage'
import { PICK_KIND_LABEL, loadAgentPickData } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { AgentBadge } from './ProviderBadge'

interface RowProps {
  row: AgentAccountRowView
  usage: AgentUsageView | null
  onSavePath: (command: string) => Promise<string | null>
  onHide: () => void
  onShow: () => void
}

/** One Antigravity or OpenCode registration (or the place for one) in Settings > Accounts. */
export function AgentAccountRow({ row, usage, onSavePath, onHide, onShow }: RowProps): React.JSX.Element {
  const { t, lang } = useI18n()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const name = row.reg?.name ?? DETECTED_NAME[row.preset]
  const state = row.status === 'missing' ? t('settings.agentAccounts.missing') : t(row.source === 'detected' ? 'settings.agentAccounts.found' : 'settings.agentAccounts.manual')
  const open = (): void => {
    setText(row.path ?? '')
    setError(null)
    setEditing(true)
  }
  // Not while a save is under way: a failure would then have nowhere to be shown
  const cancel = (): void => {
    if (saving) return
    setEditing(false)
  }
  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    const err = await onSavePath(text)
    if (!alive.current) return
    setSaving(false)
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
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void save()
              } else if (e.key === 'Escape') {
                cancel()
              }
            }}
          />
          <span className="settings-reviewer-actions">
            <button disabled={saving} onClick={() => void save()}>{t('settings.reviewer.save')}</button>
            <button disabled={saving} onClick={cancel}>{t('settings.reviewer.cancel')}</button>
          </span>
        </div>
      )}
      {editing && error !== null && <span className="settings-hint is-warning">{error}</span>}
      {!row.hidden && row.preset === 'antigravity' && usage !== null && usage.buckets.length > 0 && (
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
  const [loadFailed, setLoadFailed] = useState(false)
  const alive = useRef(true)
  // The settings the rows show, for a load that failed to keep them
  const settingsRef = useRef<ReviewerSettings | null>(null)
  const putSettings = useCallback((s: ReviewerSettings | null): void => {
    settingsRef.current = s
    setSettings(s)
  }, [])

  // The settings a save writes back are read after the search under way, as loadAgentPickData reads them: read beside it,
  // they could be the list from before the start-up search, and a save would drop the registration it made
  const load = useCallback(async (): Promise<void> => {
    let data: Awaited<ReturnType<typeof loadAgentPickData>>
    try {
      data = await loadAgentPickData(window.api)
    } catch {
      if (alive.current) setLoadFailed(true)
      return
    }
    if (!alive.current) return
    setDet(data.detection)
    setUsage(data.usage)
    const out = agentLoadOutcome(data, settingsRef.current)
    setLoadFailed(out.failed)
    putSettings(out.settings)
  }, [putSettings])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  // The button waits with the small spinner while the search runs. The search logs its own failures and never rejects,
  // so only the call to main can fail: that says so with a toast
  const refresh = (): void => {
    setSearching(true)
    window.api.agentAccounts
      .refresh()
      .then(() => load())
      .catch(() => {
        if (alive.current) toast.error(t('settings.agentAccounts.refreshFailed'))
      })
      .finally(() => {
        if (alive.current) setSearching(false)
      })
  }

  /** A hide or show is optimistic and toasts a failure; a path save (`quiet`) waits for the write and leaves the failure to
   *  its row. Resolves true when it saved. */
  const save = async (next: ReviewerSettings, quiet = false): Promise<boolean> => {
    const ok = await writeAgentSettings(next, settings, (v) => window.api.settings.setReviewerSettings(v), (s) => alive.current && putSettings(s), !quiet)
    if (!alive.current) return ok
    // The saved command is checked again so each row's status describes it, not the one before the edit
    if (ok) void load()
    else if (!quiet) toast.error(t('settings.reviewer.saveFailed'))
    return ok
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
            onSavePath={async (command) => {
              if (!settings) return t('settings.agentAccounts.loadFailed')
              const next = row.reg === null ? withAgentAdded(settings, row.preset, command) : withAgentPath(settings, row.reg.id, command)
              if ('error' in next) {
                if (next.error === 'limit') return t('settings.reviewer.limit', { max: MAX_EXTERNAL_REVIEWERS })
                if (next.error === 'program') return t('settings.agentAccounts.otherProgram', { name: DETECTED_NAME[row.preset], program: AGENT_PROGRAM[row.preset] })
                return t('settings.agentAccounts.invalidPath')
              }
              return (await save(next, true)) ? null : t('settings.reviewer.saveFailed')
            }}
            onHide={() => settings && row.reg && void save(withAgentHidden(settings, row.reg.id, true))}
            onShow={() => settings && row.reg && void save(withAgentHidden(settings, row.reg.id, false))}
          />
        ))}
      </ul>
      {loadFailed && <span className="settings-hint is-warning">{t('settings.agentAccounts.loadFailed')}</span>}
      <div className="agent-acct-foot">
        <button disabled={agentSearchDisabled(settings, loadFailed, searching)} onClick={refresh}>
          {searching && <span className="loading-spinner small" aria-hidden="true" />}
          {t('settings.agentAccounts.refresh')}
        </button>
        <span className="settings-hint">{t('settings.agentAccounts.refreshHint')}</span>
      </div>
    </li>
  )
}
