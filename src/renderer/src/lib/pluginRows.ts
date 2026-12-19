import { useEffect, useState, useSyncExternalStore } from 'react'
import { pluginRowsOf, type PluginRow } from '../../../core/plugins/pluginRows'
import { declaredAgents, declaredAgentsOf, setDeclaredAgents, subscribeDeclaredAgents, type DeclaredAgentList } from '../../../core/agents/declared'

/** The Host's plugin list, kept current (Phase 2 remaining): read at start and each time main says it changed. Null until
 *  one is read; a list that cannot be read keeps the last one, so a Host restarting does not take a plugin's theme, rail
 *  button or status item away for a moment. */
export function usePluginRows(): readonly PluginRow[] | null {
  const [rows, setRows] = useState<readonly PluginRow[] | null>(null)
  useEffect(() => {
    let alive = true
    let asked = 0
    const again = (): void => {
      const ticket = ++asked
      void window.api.plugins
        .list()
        .then((r) => {
          // Only the newest answer: an older one that arrives late would put back a list since changed
          if (alive && ticket === asked && r.ok) {
            setRows(pluginRowsOf(r.body))
            // The same answer gives this window its list of declared agents (provider plugin SDK design §5)
            setDeclaredAgents(declaredAgentsOf(r.body))
          }
        })
        .catch(() => {})
    }
    again()
    const off = window.api.on('plugins:changed', again)
    return () => {
      alive = false
      off()
    }
  }, [])
  return rows
}

/** The agents the plugins declare, as this window last read them: draws again each time the list is set. The same list
 *  for a draw outside the window (a test's renderToStaticMarkup). */
export function useDeclaredAgentList(): DeclaredAgentList {
  return useSyncExternalStore(subscribeDeclaredAgents, declaredAgents, declaredAgents)
}
