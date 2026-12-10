// The agent sessions in the Git panel's folder, under the toolbar (git panel design §11.2): one row each, saying whether
// it is working (a trusted busy signal) or only open, with a button to its tab. Nothing when there is none.
import type { GitAgent } from '../../lib/gitAgents'
import { useI18n } from '../../i18n/I18nProvider'

export function GitAgentBar({ agents, onOpen }: { agents: GitAgent[]; onOpen: (id: string) => void }): React.JSX.Element | null {
  const { t } = useI18n()
  if (agents.length === 0) return null
  return (
    <div className="git-agent-bar">
      {agents.map((a) => (
        <div key={a.id} className={a.working ? 'git-agent-row working' : 'git-agent-row'}>
          <span className="git-agent-text">{t(a.working ? 'git.agent.working' : 'git.agent.open', { name: a.name })}</span>
          <button type="button" onClick={() => onOpen(a.id)}>
            {t('git.agent.openSession')}
          </button>
        </div>
      ))}
    </div>
  )
}
