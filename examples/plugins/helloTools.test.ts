// The Hello tools sample (plugin agent tools design §1, §3): an agent tool plugin. `greet` reads the greeting it keeps;
// `set_greeting` changes it and waits for the person's Approve or Decline in its own panel, which a panel opened later
// can still give. Run against a fake context, as the plugin's Host code is called.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hello-tools')
const plugin = (await import('./hello-tools/index.mjs')).default

function fakeCtx() {
  const kept = new Map<string, unknown>()
  const posts: unknown[] = []
  return {
    posts,
    ctx: {
      storage: {
        get: async (k: string) => kept.get(k),
        set: async (k: string, v: unknown) => void kept.set(k, v),
        delete: async (k: string) => void kept.delete(k),
        keys: async () => [...kept.keys()]
      },
      panels: { post: async (m: unknown) => void posts.push(m) },
      signal: new AbortController().signal
    }
  }
}
const call = (id: string, effect: 'read' | 'change', approveBy: string | null = effect === 'change' ? new Date(Date.now() + 600_000).toISOString() : null) => ({
  id,
  effect,
  approveBy,
  project: { root: '/work/shop', name: 'shop' },
  agent: { session: 's1', name: 'fix-orders', vendor: 'claude' }
})

describe('the Hello tools sample', () => {
  it('declares a read tool and a change tool behind its panel', () => {
    const parsed = parseManifest(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    expect(parsed.manifest.capabilities).toEqual(['agent-tool'])
    expect(parsed.manifest.agentTools?.map((t) => [t.name, t.effect])).toEqual([
      ['greet', 'read'],
      ['set_greeting', 'change']
    ])
    expect(parsed.manifest.contributes.panels).toEqual([{ id: 'main', title: 'Hello tools' }])
  })

  it('greets from the calling project with the greeting it keeps', async () => {
    const { ctx } = fakeCtx()
    expect(await plugin.callTool('greet', {}, call('r1', 'read'), ctx)).toEqual({ summary: 'greeted shop', data: { greeting: 'Hello from shop' } })
  })

  it('changes the greeting only once the person approves it in the panel, and says a decline', async () => {
    const { ctx, posts } = fakeCtx()
    const asked = plugin.callTool('set_greeting', { greeting: 'Hi' }, call('r2', 'change'), ctx)
    await new Promise((r) => setImmediate(r))
    expect(posts.at(-1)).toEqual({ type: 'pending', requests: [{ id: 'r2', greeting: 'Hi', by: 'fix-orders · claude' }] })
    expect(await plugin.onPanelMessage({ type: 'pending' }, { panel: 'main' }, ctx)).toEqual({ requests: [{ id: 'r2', greeting: 'Hi', by: 'fix-orders · claude' }] })
    expect(await ctx.storage.get('greeting')).toBeUndefined()
    await plugin.onPanelMessage({ type: 'decide', id: 'r2', approve: true }, { panel: 'main' }, ctx)
    expect(await asked).toEqual({ summary: 'greeting set to Hi', data: { greeting: 'Hi' } })
    expect(await plugin.callTool('greet', {}, call('r3', 'read'), ctx)).toMatchObject({ data: { greeting: 'Hi from shop' } })
    const declined = plugin.callTool('set_greeting', { greeting: 'Yo' }, call('r4', 'change'), ctx)
    await new Promise((r) => setImmediate(r))
    await plugin.onPanelMessage({ type: 'decide', id: 'r4', approve: false }, { panel: 'main' }, ctx)
    expect(await declined).toEqual({ refused: { problem: 'declined', detail: 'the person declined it in the Hello tools panel' } })
  })

  // Final review I5: the approval ends when Astera says, on its clock
  it('refuses a request nobody answered by the time Astera gave', async () => {
    const { ctx } = fakeCtx()
    const late = plugin.callTool('set_greeting', { greeting: 'Late' }, call('r5', 'change', new Date(Date.now() + 30).toISOString()), ctx)
    expect(await late).toEqual({ refused: { problem: 'not-approved', detail: 'nobody approved it in time' } })
    expect(await plugin.onPanelMessage({ type: 'pending' }, { panel: 'main' }, ctx)).toEqual({ requests: [] })
  })
})
