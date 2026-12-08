// Agent sessions in the Git panel's folder (git panel design §11.2): the questions that ask anyway name them.
import type { MessageKey, MessageParams } from '../../../core/i18n'

type T = (key: MessageKey, params?: MessageParams) => string

export interface GitAgent {
  /** The session's id: its tab is sessionTab(id). */
  id: string
  name: string
  /** Its working signal is trusted and on (Claude). Otherwise it is only open in the folder. */
  working: boolean
}

/** One line per agent session for a discard question's footer; undefined when there is none. */
export function discardFooter(agents: GitAgent[], t: T): string | undefined {
  if (agents.length === 0) return undefined
  return agents.map((a) => t('git.agent.inQuestion', { name: a.name })).join('\n')
}
