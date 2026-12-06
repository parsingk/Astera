// The Host's plugins that offer agent tools (plugin agent tools design §2), as the plugin tool commands reach them: the
// plugins whose installed manifest names `agent-tool`, ready when the runtime runs them and otherwise with their status
// and reason, each with the tools its installed copy's manifest declares (read again when its copy or version changes)
// and the panel a change is approved in (its first contributed panel); a call through the runtime's request. The list is
// read beside the plugin manager's changes, never behind them, as the job sources' is.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseManifest, type AgentToolDecl } from '../core/plugins/manifest'
import type { PluginToolsDeps, PluginToolsPlugin } from '../core/orchestration/commandPluginTools'
import type { PluginManager } from './plugins/manager'
import type { PluginRuntime } from './plugins/runtime'

export function hostPluginTools(d: {
  manager: Pick<PluginManager, 'listNow'>
  runtime: Pick<PluginRuntime, 'request'>
  appConnected: PluginToolsDeps['appConnected']
  mcpAccess: PluginToolsDeps['mcpAccess']
  attention: PluginToolsDeps['attention']
  log: PluginToolsDeps['log']
  audit?: PluginToolsDeps['audit']
  pending: PluginToolsDeps['pending']
}): PluginToolsDeps {
  /** The tools an installed copy declares, by its folder and version. */
  const declared = new Map<string, AgentToolDecl[]>()
  const toolsOf = async (dir: string, version: string): Promise<AgentToolDecl[]> => {
    const key = `${dir}\u0000${version}`
    const kept = declared.get(key)
    if (kept !== undefined) return kept
    let tools: AgentToolDecl[] = []
    try {
      const r = parseManifest(JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')))
      if (r.ok) tools = r.manifest.agentTools ?? []
    } catch {
      // A copy that does not read offers no tools
    }
    declared.set(key, tools)
    return tools
  }
  return {
    plugins: async () => {
      const r = await d.manager.listNow()
      if (r.status !== 200) return []
      const views = ((r.body as { plugins?: unknown }).plugins ?? []) as Array<Record<string, unknown>>
      const out: PluginToolsPlugin[] = []
      for (const v of views) {
        if (!Array.isArray(v.capabilities) || !v.capabilities.includes('agent-tool') || typeof v.dir !== 'string') continue
        const id = String(v.id)
        const ready = v.status === 'running'
        const panels = (v.contributes as { panels?: Array<{ id?: unknown }> } | undefined)?.panels
        out.push({
          id,
          displayName: typeof v.displayName === 'string' ? v.displayName : id,
          folder: path.basename(v.dir),
          panel: typeof panels?.[0]?.id === 'string' ? panels[0].id : null,
          ready,
          ...(ready ? {} : { reason: `${id} is ${String(v.status)}${typeof v.reason === 'string' ? `: ${v.reason}` : ''}` }),
          tools: await toolsOf(v.dir, String(v.version ?? ''))
        })
      }
      return out
    },
    ask: (id, params, timeoutMs) => d.runtime.request(id, 'agentTool.call', params, timeoutMs),
    mcpAccess: d.mcpAccess,
    appConnected: d.appConnected,
    attention: d.attention,
    log: d.log,
    ...(d.audit ? { audit: d.audit } : {}),
    pending: d.pending
  }
}
