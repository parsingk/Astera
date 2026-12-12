import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AccountUsage } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { agentAccountUsage, agentLoadOutcome, foundAgentRows, withAgentHidden, writeAgentSettings, type AgentAccountRowView } from '../lib/agentAccounts'
import { loadAgentPickData } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { AccountUsageDetail, AccountUsageMeter, hasUsage } from './AccountUsageMeter'
import { AgentBadge } from './ProviderBadge'

interface RowProps {
  row: AgentAccountRowView
  usage: AccountUsage | undefined
  expanded: boolean
  onToggle: () => void
  onRemove: () => void
}

/** A found Antigravity or OpenCode in Settings > Accounts, drawn as AccountRow draws a Claude/Codex account, with only what
 *  applies to it (R9): no colour of its own and no sign-in, so those two dots keep their place with nothing drawn; its
 *  path is the row's tooltip, as an account's folder is; Antigravity's usage is the row's meter and its detail; and the
 *  remove button asks, as an account's does, before it takes it out of the list. */
export function AgentAccountRow({ row, usage, expanded, onToggle, onRemove }: RowProps): React.JSX.Element {
  const { t } = useI18n()
  const name = row.reg?.name ?? ''
  const openable = hasUsage(usage)
  const toggle = openable ? onToggle : undefined
  return (
    <li
      className={expanded && openable ? 'account-row expanded' : 'account-row'}
      title={row.path ?? undefined}
      onClick={toggle}
      tabIndex={toggle ? 0 : undefined}
      aria-expanded={toggle ? expanded : undefined}
      onKeyDown={
        toggle
          ? (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              toggle()
            }
          : undefined
      }
    >
      <span className="color-dot" style={{ visibility: 'hidden' }} />
      <AgentBadge kind={row.preset} />
      <span className="account-label">{t('session.pick.agentAccount', { name })}</span>
      <AccountUsageMeter usage={usage} />
      <span className="login-dot" style={{ visibility: 'hidden' }} />
      <span className="account-row-actions" onClick={(e) => e.stopPropagation()}>
        <button className="ghost danger" aria-label={t('settings.agentAccounts.hide')} title={t('settings.agentAccounts.hide')} onClick={onRemove}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <line x1="4" y1="4" x2="12" y2="12" />
            <line x1="12" y1="4" x2="4" y2="12" />
          </svg>
        </button>
      </span>
      {expanded && openable && <AccountUsageDetail usage={usage} />}
    </li>
  )
}

interface ListProps {
  settings: ReviewerSettings | null
  det: AgentDetection | null
  usage: AgentUsageStore
  now: number
  /** The row of the account list whose usage detail is open: one at a time, across the Claude/Codex rows and these */
  expandedId: string | null
  onToggle: (id: string) => void
  onRemove: (id: string) => void
}

/** The rows of the registrations found on this PC; nothing at all when none is, so the list is as it was before the
 *  agents came. */
export function AgentAccountRowList({ settings, det, usage, now, expandedId, onToggle, onRemove }: ListProps): React.JSX.Element {
  return (
    <>
      {foundAgentRows(settings?.reviewers ?? [], det).map((row) => (
        <AgentAccountRow
          key={row.key}
          row={row}
          usage={row.preset === 'antigravity' ? agentAccountUsage(usage[row.reg.id], now) : undefined}
          expanded={expandedId === row.reg.id}
          onToggle={() => onToggle(row.reg.id)}
          onRemove={() => onRemove(row.reg.id)}
        />
      ))}
    </>
  )
}

/** A row whose × was pressed: its name, for the 등록 해제 window, and the hide its confirm runs. */
export interface AgentRemoveTarget {
  label: string
  hide: () => void
}

/** The agent rows of Settings > Accounts: loads the registrations, the detection and the usage, and saves a removal once
 *  the 등록 해제 window AccountSettings draws for `onRemove` is confirmed. */
export function AgentAccountRows({
  expandedId,
  onToggle,
  onRemove
}: {
  expandedId: string | null
  onToggle: (id: string) => void
  onRemove: (target: AgentRemoveTarget) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ReviewerSettings | null>(null)
  const [det, setDet] = useState<AgentDetection | null>(null)
  const [usage, setUsage] = useState<AgentUsageStore>({})
  const alive = useRef(true)
  // The settings the rows show, for a load that failed to keep them
  const settingsRef = useRef<ReviewerSettings | null>(null)
  const putSettings = useCallback((s: ReviewerSettings | null): void => {
    settingsRef.current = s
    setSettings(s)
  }, [])

  // The settings a save writes back are read after the search under way, as loadAgentPickData reads them: read beside it,
  // they could be the list from before the start-up search, and a save would drop the registration it made. A failed
  // read keeps the rows as they were.
  const load = useCallback(async (): Promise<void> => {
    let data: Awaited<ReturnType<typeof loadAgentPickData>>
    try {
      data = await loadAgentPickData(window.api)
    } catch {
      return
    }
    if (!alive.current) return
    setDet(data.detection)
    setUsage(data.usage)
    putSettings(agentLoadOutcome(data, settingsRef.current).settings)
  }, [putSettings])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  /** Optimistic: the row goes at once, and comes back with a toast when the write fails. The registration is kept,
   *  hidden, so the next search does not add it again. The list as it is when the window is confirmed. */
  const hide = (id: string): void => {
    const settings = settingsRef.current
    if (!settings) return
    void writeAgentSettings(withAgentHidden(settings, id, true), settings, (v) => window.api.settings.setReviewerSettings(v), (s) => alive.current && putSettings(s)).then((ok) => {
      if (!ok && alive.current) toast.error(t('settings.reviewer.saveFailed'))
    })
  }

  return (
    <AgentAccountRowList
      settings={settings}
      det={det}
      usage={usage}
      now={Date.now()}
      expandedId={expandedId}
      onToggle={onToggle}
      onRemove={(id) => {
        const reg = settingsRef.current?.reviewers.find((r) => r.id === id)
        if (reg) onRemove({ label: reg.name, hide: () => hide(id) })
      }}
    />
  )
}
