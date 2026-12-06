// The Host's plugins that offer agent tools (plugin agent tools design §2): the running ones with their tools, read from
// the installed copy's manifest, the panel a change is approved in, and a call through the runtime.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hostPluginTools } from './pluginTools'
import { createPendingCalls } from '../core/orchestration/commandPluginTools'

const TOOL = { name: 'greet', title: 'Greet', description: 'Says hello', effect: 'read', input: { type: 'object', properties: {} } }

function installed(root: string, folder: string, astera: Record<string, unknown>): string {
  const dir = path.join(root, 'plugins', 'installed', folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: folder, version: '1.0.0', astera: { apiVersion: '2', entry: 'index.mjs', ...astera } }))
  return dir
}

describe('hostPluginTools', () => {
  it('lists the agent-tool plugins with their tools and panel, ready or with why not, and asks through the runtime', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'plugin-tools-'))
    try {
      const ui = { ui: 'ui/index.html', permissions: ['panels.register'], contributes: { panels: [{ id: 'main', title: 'Main' }] } }
      const a = installed(root, 'hello-tools', { capabilities: ['agent-tool'], agentTools: [TOOL], ...ui })
      const b = installed(root, 'down-tools', { capabilities: ['agent-tool'], agentTools: [TOOL] })
      const asked: unknown[] = []
      const t = hostPluginTools({
        manager: {
          listNow: async () => ({
            status: 200,
            body: {
              plugins: [
                { id: 'hello-tools', displayName: 'Hello tools', status: 'running', capabilities: ['agent-tool'], dir: a, contributes: ui.contributes },
                { id: 'down-tools', displayName: 'Down', status: 'failed', reason: 'boom', capabilities: ['agent-tool'], dir: b },
                { id: 'other', displayName: 'Other', status: 'running', capabilities: ['job-source'], dir: a }
              ]
            }
          })
        },
        runtime: {
          request: async (id, method, params, timeoutMs) => {
            asked.push([id, method, params, timeoutMs])
            return { summary: 'ok' }
          }
        },
        appConnected: () => true,
        mcpAccess: async () => 'control' as const,
        attention: () => {},
        log: { append: async () => {}, read: async () => [] },
        pending: createPendingCalls()
      })
      expect(await t.plugins()).toEqual([
        { id: 'hello-tools', displayName: 'Hello tools', folder: 'hello-tools', panel: 'main', ready: true, tools: [TOOL] },
        { id: 'down-tools', displayName: 'Down', folder: 'down-tools', panel: null, ready: false, reason: 'down-tools is failed: boom', tools: [TOOL] }
      ])
      // Final review I4: plugins dev installs again into the same folder at the same version
      writeFileSync(
        path.join(a, 'package.json'),
        JSON.stringify({ name: 'hello-tools', version: '1.0.0', astera: { apiVersion: '2', entry: 'index.mjs', capabilities: ['agent-tool'], agentTools: [TOOL, { ...TOOL, name: 'wave' }], ...ui } })
      )
      expect((await t.plugins())[0].tools.map((x) => x.name)).toEqual(['greet', 'wave'])
      expect(await t.ask('hello-tools', { id: 'r1' }, 30_000)).toEqual({ summary: 'ok' })
      expect(asked).toEqual([['hello-tools', 'agentTool.call', { id: 'r1' }, 30_000]])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
