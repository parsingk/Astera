// Agent sessions in the Git panel's folder (git panel design §11.2): a bar under the toolbar names them, and the
// questions that rewrite working files (discard, checkout, pull) name them again. Staging, unstaging and committing do
// not ask.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { Account, SessionInfo } from '../../../core/types'
import { foldPathCase } from '../../../core/files/paths'
import { metaOf } from '../../../core/providers/meta'
import { confirmModal } from './confirm'

type T = (key: MessageKey, params?: MessageParams) => string

export interface GitAgent {
  /** The session's id: its tab is sessionTab(id). */
  id: string
  name: string
  /** Its working signal is trusted and on (Claude). Otherwise it is only open in the folder. */
  working: boolean
}

const comparable = (p: string, platform?: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''), platform)

/** Whether `p` is the folder or inside it; a sibling sharing its prefix is not. Case folded where the platform does. */
export function inFolder(folder: string, p: string, platform?: string): boolean {
  const top = comparable(folder, platform)
  const q = comparable(p, platform)
  return q === top || q.startsWith(`${top}/`)
}

/** Running sessions whose folder is the work tree or inside it. working: the session's busy signal is trusted
 *  (PROVIDER_META busyTitleReliable) and on. name: the session's title, or the provider's displayName when blank. */
export function agentsInFolder(root: string, sessions: readonly SessionInfo[], accounts: readonly Account[], busy: Readonly<Record<string, boolean>>, platform?: string): GitAgent[] {
  return sessions.flatMap((s) => {
    if (s.status !== 'running' || !inFolder(root, s.cwd, platform)) return []
    const meta = metaOf(accounts.find((a) => a.id === s.accountId) ?? {})
    return [{ id: s.id, name: s.title.trim() || meta.displayName, working: meta.busyTitleReliable && busy[s.id] === true }]
  })
}

/** One line per agent session for a discard question's footer; undefined when there is none. */
export function discardFooter(agents: GitAgent[], t: T): string | undefined {
  if (agents.length === 0) return undefined
  return agents.map((a) => t('git.agent.inQuestion', { name: a.name })).join('\n')
}

/** Asks once before a write that rewrites working files while agent sessions are in the folder (§11.2): true at once
 *  when there is none. `body`: git.agent.askCheckout or git.agent.askPull. Enter keeps the files as they are. */
export function askPastAgents(agents: GitAgent[], t: T, body: MessageKey): Promise<boolean> {
  const footer = discardFooter(agents, t)
  if (footer === undefined) return Promise.resolve(true)
  return confirmModal({ title: t('git.agent.askTitle'), body: t(body), footer, confirmLabel: t('git.agent.askConfirm'), cancelFocus: true })
}
