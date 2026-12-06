// PE-D part 2b: what an update changes, judged from what each version's manifest asks for, never from the grant.
import { describe, it, expect } from 'vitest'
import type { PluginManifest } from '../../core/plugins/manifest'
import type { OriginGrant } from '../../core/plugins/broker'
import { deltaReasons, trustRank, updateChange } from './updateChange'

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'jira',
  name: 'jira',
  displayName: 'Jira',
  version: '1.0.0',
  apiVersion: '2',
  capabilities: [],
  permissions: [],
  contributes: { commands: [], panels: [] } as unknown as PluginManifest['contributes'],
  trust: 'restricted-ui',
  settings: [],
  ...over
})
const grant = (origin: string, by: OriginGrant['by'] = 'install'): OriginGrant => ({ origin, access: 'read', private: false, at: 1, by })

const tool = (name: string, effect: 'read' | 'change' = 'read', title = name) => ({ name, title, description: 'd', effect, input: { type: 'object' as const, properties: {} } })

describe('updateChange', () => {
  // Plugin agent tools design §1: what an agent may now do through the plugin is a change a person approves
  it('a tool added, or a read tool turned into a change tool, needs approval again', () => {
    const before = manifest({ agentTools: [tool('query'), tool('write', 'change'), tool('schema')] })
    const after = manifest({ version: '1.1.0', agentTools: [tool('query', 'change'), tool('write', 'change'), tool('schema'), tool('logs')] })
    const c = updateChange(before, after, { version: '1.0.0', granted: [] })
    expect(c).toMatchObject({ newTools: ['logs'], toolsNowChange: ['query'] })
    expect(deltaReasons(c)).toEqual(['new agent tool logs', 'agent tool query now changes things'])
  })

  it('a tool removed or reworded does not', () => {
    const before = manifest({ agentTools: [tool('query'), tool('write', 'change')] })
    const after = manifest({ version: '1.1.0', agentTools: [tool('query', 'read', 'Run a read'), tool('schema', 'read')].slice(0, 1) })
    const c = updateChange(before, after, { version: '1.0.0', granted: [] })
    expect(c.newTools).toBeUndefined()
    expect(c.toolsNowChange).toBeUndefined()
    expect(deltaReasons(c)).toEqual([])
    expect(updateChange(manifest({ agentTools: [tool('write', 'change')] }), manifest({ agentTools: [tool('write', 'read')] }), { version: '1.0.0', granted: [] }).toolsNowChange).toBeUndefined()
  })

  it('a permission asked for only now is new, one dropped is removed', () => {
    const before = manifest({ permissions: ['jobs.read'] })
    const after = manifest({ version: '1.1.0', permissions: ['jobs.read', 'jobs.create'] })
    expect(updateChange(before, after, { version: '1.0.0', granted: ['jobs.read'] })).toMatchObject({ newPermissions: ['jobs.create'], removedPermissions: [] })
    expect(updateChange(after, before, { version: '1.1.0', granted: ['jobs.read'] })).toMatchObject({ newPermissions: [], removedPermissions: ['jobs.create'] })
  })

  it('a permission asked before and withheld is not new, and is not carried', () => {
    const m = manifest({ permissions: ['jobs.read', 'jobs.create'] })
    const c = updateChange(m, { ...m, version: '1.1.0' }, { version: '1.0.0', granted: ['jobs.read'] })
    expect(c.newPermissions).toEqual([])
    expect(c.carried).toEqual(['jobs.read'])
  })

  it('an origin declared only now is new, and read to send is new and widened', () => {
    const before = manifest({ permissions: ['network.request'], network: { origins: [{ origin: 'https://a.example', access: 'read' }] } })
    const after = manifest({
      version: '1.1.0',
      permissions: ['network.request'],
      network: {
        origins: [
          { origin: 'https://a.example', access: 'send' },
          { origin: 'https://b.example', access: 'read' }
        ]
      }
    })
    const c = updateChange(before, after, { version: '1.0.0', granted: ['network.request'] })
    expect(c.newOrigins).toEqual([
      { origin: 'https://a.example', access: 'send', widened: true },
      { origin: 'https://b.example', access: 'read' }
    ])
    expect(c.removedOrigins).toEqual([])
    expect(deltaReasons(c)).toEqual(['send access to https://a.example', 'new origin https://b.example (read)'])
    // An origin no longer declared is removed
    expect(updateChange(after, before, { version: '1.1.0', granted: [] }).removedOrigins).toEqual([{ origin: 'https://b.example', access: 'read' }])
  })

  it('carried grants what was granted and is still asked for, origins still declared', () => {
    const after = manifest({ version: '1.1.0', permissions: ['jobs.read'], network: { origins: [{ origin: 'https://a.example', access: 'read' }] } })
    const c = updateChange(manifest({ permissions: ['jobs.read', 'jobs.create'] }), after, {
      version: '1.0.0',
      granted: ['jobs.read', 'jobs.create'],
      origins: [grant('https://a.example'), grant('https://gone.example', 'prompt')]
    })
    expect(c.carried).toEqual(['jobs.read', 'origin:https://a.example'])
  })

  it('trust and publisher changes', () => {
    const ui = manifest()
    const code = manifest({ version: '1.1.0', trust: 'trusted' })
    expect(updateChange(ui, code, { version: '1.0.0', granted: [] }).trust).toEqual({ from: 'restricted-ui', to: 'trusted', raised: true })
    expect(updateChange(code, ui, { version: '1.1.0', granted: [] }).trust).toEqual({ from: 'trusted', to: 'restricted-ui', raised: false })
    expect(updateChange(ui, { ...ui, version: '1.1.0' }, { version: '1.0.0', granted: [] }).trust).toBeUndefined()
    expect(updateChange(ui, ui, { version: '1.0.0', granted: [], publisher: 'example' }, 'other').publisher).toEqual({ from: 'example', to: 'other' })
    expect(updateChange(ui, ui, { version: '1.0.0', granted: [], publisher: 'example' }, 'example').publisher).toBeUndefined()
    expect(updateChange(ui, ui, { version: '1.0.0', granted: [] }, 'other').publisher).toBeUndefined()
    expect(updateChange(ui, ui, { version: '1.0.0', granted: [], publisher: 'example' }).publisher).toBeUndefined()
    expect(deltaReasons(updateChange(ui, code, { version: '1.0.0', granted: [], publisher: 'example' }, 'other'))).toEqual([
      'trust level restricted-ui to trusted',
      'publisher example to other'
    ])
    expect(trustRank('declarative')).toBeLessThan(trustRank('restricted-ui'))
    expect(trustRank('restricted-ui')).toBeLessThan(trustRank('trusted'))
  })

  it('a lower version is a downgrade', () => {
    expect(updateChange(manifest({ version: '0.2.0' }), manifest({ version: '0.1.0' }), { version: '0.2.0', granted: [] }).downgrade).toBe(true)
    expect(updateChange(manifest({ version: '0.2.0' }), manifest({ version: '0.2.0' }), { version: '0.2.0', granted: [] }).downgrade).toBeUndefined()
  })

  it('an installed copy that cannot be read makes everything new', () => {
    const after = manifest({ version: '1.1.0', permissions: ['jobs.read', 'network.request'], network: { origins: [{ origin: 'https://a.example', access: 'read' }] } })
    const c = updateChange(null, after, { version: '1.0.0', granted: ['jobs.read', 'tasks.read'], origins: [grant('https://a.example')] })
    expect(c.newPermissions).toEqual(['jobs.read', 'network.request'])
    expect(c.newOrigins).toEqual([{ origin: 'https://a.example', access: 'read' }])
    expect(c.carried).toEqual(['jobs.read'])
    expect(deltaReasons(c)).toEqual([
      'the installed copy cannot be read',
      'new permission jobs.read',
      'new permission network.request',
      'new origin https://a.example (read)'
    ])
  })

  // Final review I3: with nothing to compare, a new trust level could otherwise pass unseen
  it('an installed copy that cannot be read always needs a person, even for a version that asks for nothing', () => {
    const c = updateChange(null, manifest({ version: '1.1.0', trust: 'trusted' }), { version: '1.0.0', granted: [] })
    expect(c.unreadable).toBe(true)
    expect(deltaReasons(c)).toEqual(['the installed copy cannot be read'])
  })
})
