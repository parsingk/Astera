import { afterEach, describe, expect, it } from 'vitest'
import { MANIFEST_PATTERNS } from '../plugins/manifest'
import { DECLARED_AGENT_KEY, declaredAgentOf, declaredAgents, declaredAgentsOf, declaredStartOf, setDeclaredAgents, subscribeDeclaredAgents } from './declared'

const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' } }
const echo = { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }

/** A `plugins-list` row as the Host answers it, enabled, ready and granted. */
const row = (id: string, agents: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  displayName: `${id} plugin`,
  enabled: true,
  status: 'ready',
  trust: 'trusted',
  dir: `C:\\Users\\홍 길동\\.astera\\plugins\\installed\\${id.replace('/', '+')}`,
  permissions: ['agents.register'],
  installedAt: 1_000,
  contributes: { commands: [], panels: [], agents },
  ...over
})
const listOf = (...rows: Record<string, unknown>[]): { plugins: Record<string, unknown>[] } => ({ plugins: rows })
const dormancy = (body: unknown): (string | null)[] => declaredAgentsOf(body).agents.map((a) => a.dormant?.code ?? null)

afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

describe('DECLARED_AGENT_KEY', () => {
  it('is a plugin name and a contribution id', () => {
    expect(DECLARED_AGENT_KEY.test('@acme/mock-agents:mock')).toBe(true)
    expect(DECLARED_AGENT_KEY.test('mock-agents:mock.v2')).toBe(true)
    expect(DECLARED_AGENT_KEY.test('@acme/mock-agents')).toBe(false)
    expect(DECLARED_AGENT_KEY.test('custom.ext:mock')).toBe(true)
    expect(DECLARED_AGENT_KEY.test('@acme/x:Mock')).toBe(false)
    // Held to the manifest's own patterns
    expect(DECLARED_AGENT_KEY.source).toBe(`^${MANIFEST_PATTERNS.name.source.slice(1, -1)}:${MANIFEST_PATTERNS.contributionId.source.slice(1, -1)}$`)
  })
})

describe('declaredAgentsOf', () => {
  it('keeps each plugin\u2019s version, which the agent list says beside its name', () => {
    expect(declaredAgentsOf(listOf(row('a', [mock], { version: '0.3.0' }), row('b', [], { version: 3 }))).plugins).toEqual([
      { id: 'a', displayName: 'a plugin', version: '0.3.0' },
      { id: 'b', displayName: 'b plugin' }
    ])
  })

  it('lists each declared agent with its key and plugin, awake when its plugin is on, ready and granted', () => {
    const list = declaredAgentsOf(listOf(row('@acme/mock-agents', [mock, echo])))
    expect(list.read).toBe(true)
    expect(list.agents.map((a) => a.key)).toEqual(['@acme/mock-agents:mock', '@acme/mock-agents:echo'])
    expect(list.agents[1]).toMatchObject({
      script: 'dist/echo.mjs',
      plugin: { id: '@acme/mock-agents', displayName: '@acme/mock-agents plugin', folder: '@acme+mock-agents', dir: 'C:\\Users\\홍 길동\\.astera\\plugins\\installed\\@acme+mock-agents', installedAt: 1_000 },
      dormant: null
    })
  })

  it('puts an agent to sleep, saying why, when its plugin is off, revoked, incompatible, not granted or in Safe Mode', () => {
    expect(dormancy(listOf(row('a', [mock], { enabled: false, status: 'disabled' })))).toEqual(['off'])
    expect(dormancy(listOf(row('a', [mock], { enabled: false, status: 'disabled', revoked: 'malware' })))).toEqual(['revoked'])
    expect(dormancy(listOf(row('a', [mock], { status: 'incompatible', reason: 'the plugin needs Astera >=1.5.12; this is 1.5.11' })))).toEqual(['incompatible'])
    expect(dormancy(listOf(row('a', [mock], { permissions: [] })))).toEqual(['not-granted'])
    expect(dormancy({ ...listOf(row('a', [mock], { status: 'stopped' })), safeMode: true })).toEqual(['safe-mode'])
    const off = declaredAgentsOf(listOf(row('a', [mock], { enabled: false, status: 'disabled' }))).agents[0]
    expect(off.dormant?.reason).toBe('a plugin is turned off')
  })

  it('puts to sleep an agent that runs a program Astera has built in since, and the later of two that run one program', () => {
    expect(dormancy(listOf(row('old', [{ ...mock, command: 'claude' }])))).toEqual(['built-in'])
    const both = declaredAgentsOf(listOf(row('later', [mock], { installedAt: 2_000 }), row('first', [{ ...mock, id: 'other' }], { installedAt: 1_000 })))
    expect(both.agents.map((a) => [a.key, a.dormant?.code ?? null])).toEqual([
      ['later:mock', 'conflict'],
      ['first:other', null]
    ])
    expect(both.agents[0].dormant?.reason).toBe('first plugin adds an agent that runs mock-agent already')
  })

  it('lets the later of two on one program run it while the first cannot: turned off, not granted, or incompatible', () => {
    for (const over of [{ enabled: false, status: 'disabled' }, { permissions: [] }, { status: 'incompatible' }]) {
      const both = declaredAgentsOf(listOf(row('later', [mock], { installedAt: 2_000 }), row('first', [{ ...mock, id: 'other' }], { installedAt: 1_000, ...over })))
      expect(both.agents.find((a) => a.key === 'later:mock')?.dormant, JSON.stringify(over)).toBeNull()
    }
  })

  it('leaves out a declaration that does not hold to its rules, and reads nothing from an answer that is no list', () => {
    expect(declaredAgentsOf(listOf(row('a', [{ ...mock, command: 'a;b' }, echo]))).agents.map((a) => a.id)).toEqual(['echo'])
    expect(declaredAgentsOf({ error: 'Host gone' })).toEqual({ agents: [], plugins: [], read: false })
    expect(declaredAgentsOf(listOf(row('a', [mock], { contributes: undefined })))).toEqual({ agents: [], plugins: [{ id: 'a', displayName: 'a plugin' }], read: true })
  })
})

describe('the list this process holds', () => {
  it('starts unread, and tells each listener of a new one', () => {
    expect(declaredAgents()).toEqual({ agents: [], plugins: [], read: false })
    let told = 0
    const off = subscribeDeclaredAgents(() => told++)
    setDeclaredAgents(declaredAgentsOf(listOf(row('p', [mock]))))
    expect(told).toBe(1)
    expect(declaredAgentOf('p:mock')?.name).toBe('Mock Agent')
    expect(declaredAgentOf('p:gone')).toBeUndefined()
    off()
    setDeclaredAgents({ agents: [], plugins: [], read: true })
    expect(told).toBe(1)
  })
})

describe('declaredStartOf', () => {
  const reg = (plugin?: string) => ({ name: 'Mock (work)', ...(plugin !== undefined ? { plugin } : {}) })
  it('gives the agent a registration starts, or says in its own words why it cannot', () => {
    const fail = (r: ReturnType<typeof declaredStartOf>): string => (r.ok ? 'started' : `${r.code}: ${r.error}`)
    expect(fail(declaredStartOf(reg('p:mock'), 'terminal'))).toBe(
      "PLUGIN_AGENT_UNAVAILABLE: Mock (work) comes from a plugin, and Astera has not read the plugins' list yet; try again in a moment"
    )
    setDeclaredAgents(declaredAgentsOf(listOf(row('p', [mock]), row('q', [mock], { enabled: false, status: 'disabled', installedAt: 2_000 }))))
    const ok = declaredStartOf(reg('p:mock'), 'terminal')
    expect(ok.ok && ok.agent.key).toBe('p:mock')
    expect(fail(declaredStartOf(reg('gone:mock'), 'terminal'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) comes from the plugin gone, which is not installed')
    // An update that no longer declares it (review focus 1), and one that declares none any more
    expect(fail(declaredStartOf(reg('p:echo'), 'terminal'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) comes from p plugin, which no longer adds an agent echo')
    setDeclaredAgents(declaredAgentsOf(listOf(row('p', []))))
    expect(fail(declaredStartOf(reg('p:mock'), 'terminal'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) comes from p plugin, which no longer adds an agent mock')
    setDeclaredAgents(declaredAgentsOf(listOf(row('p', [mock]), row('q', [mock], { enabled: false, status: 'disabled', installedAt: 2_000 }))))
    expect(fail(declaredStartOf(reg('q:mock'), 'terminal'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) cannot start: q plugin is turned off')
    expect(fail(declaredStartOf(reg('p:mock'), 'acp'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) has no chat side in p plugin')
    expect(fail(declaredStartOf(reg(), 'acp'))).toBe('PLUGIN_AGENT_UNAVAILABLE: Mock (work) does not come from a plugin')
  })
})
