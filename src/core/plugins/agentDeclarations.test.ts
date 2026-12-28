import { describe, expect, it } from 'vitest'
import { agentDeclarationsOf, agentsEnginesProblem, AGENTS_MIN_ASTERA } from './agentDeclarations'
import { parseManifest } from './manifest'

/** The design's example (§4), with the sign-in phrases the plan settled on. */
const mock = (): Record<string, unknown> => ({
  id: 'mock',
  name: 'Mock Agent',
  publisher: 'Acme',
  icon: { viewBox: '0 0 24 24', d: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z' },
  command: 'mock-agent',
  version: { args: ['--version'], min: '1.2.0' },
  install: { docs: 'https://example.com/mock', command: { win32: 'npm i -g mock-agent' } },
  roles: ['interactive', 'worker', 'reviewer'],
  acp: { args: ['acp'], openMs: 120000, cancelMs: 10000, closeGraceMs: 2000, signIn: ['not signed in', 'run mock login'] },
  terminal: {
    args: [],
    prompt: { args: ['--prompt', '{prompt}'] },
    sessionId: { args: ['--session-id', '{id}'] },
    resume: { args: ['--resume', '{id}'] },
    ask: { args: [] },
    skip: { args: ['--yes'] },
    status: 'osc7501',
    ready: 'Type a message'
  },
  account: {
    homeEnv: 'MOCK_HOME',
    pcDir: '.mock',
    secretFiles: ['auth.json'],
    secretDirs: [],
    clearEnv: ['MOCK_API_KEY'],
    signIn: { in: 'terminal', args: ['login'] },
    signedIn: { files: ['auth.json'] }
  }
})
const echo = (): Record<string, unknown> => ({ id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } })

const of = (...agents: unknown[]): { agents: ReturnType<typeof agentDeclarationsOf>; problems: string[] } => {
  const problems: string[] = []
  return { agents: agentDeclarationsOf(agents, problems), problems }
}
/** The one problem a change to the example makes. */
const problemOf = (change: (a: Record<string, unknown>) => void, base = mock): string => {
  const a = base()
  change(a)
  const r = of(a)
  expect(r.agents).toEqual([])
  expect(r.problems, JSON.stringify(r.problems)).toHaveLength(1)
  return r.problems[0]
}
const field = (a: Record<string, unknown>, key: string): Record<string, unknown> => a[key] as Record<string, unknown>

describe('agentDeclarationsOf', () => {
  it("reads the design's example whole", () => {
    const r = of(mock(), echo())
    expect(r.problems).toEqual([])
    expect(r.agents).toHaveLength(2)
    expect(r.agents[0]).toMatchObject({ id: 'mock', name: 'Mock Agent', command: 'mock-agent', acp: { args: ['acp'], signIn: ['not signed in', 'run mock login'] } })
    expect(r.agents[0].account).toMatchObject({ homeEnv: 'MOCK_HOME', clearEnv: ['MOCK_API_KEY'], signIn: { in: 'terminal', args: ['login'] } })
    expect(r.agents[1]).toMatchObject({ id: 'echo', script: 'dist/echo.mjs', roles: ['interactive'] })
  })

  it('takes a missing account sign-in as one in a session', () => {
    const a = mock()
    delete field(a, 'account').signIn
    expect(of(a).agents[0].account?.signIn).toEqual({ in: 'session' })
  })

  it('refuses a fifth agent', () => {
    const r = of(...[1, 2, 3, 4, 5].map((n) => ({ ...echo(), id: `e${n}`, script: `dist/e${n}.mjs` })))
    expect(r.problems).toEqual(['astera.contributes.agents lists 5; at most 4'])
  })

  it('names the field of each problem', () => {
    expect(problemOf((a) => (a.script = 'dist/x.mjs'))).toMatch(/^astera\.contributes\.agents: mock: .*command or a script/)
    expect(problemOf((a) => delete a.command)).toMatch(/command or a script/)
    expect(problemOf((a) => (delete a.acp, delete a.terminal))).toMatch(/acp, terminal or both/)
    expect(problemOf((a) => (a.name = 'Mock\u202eAgent'))).toMatch(/name/)
    expect(problemOf((a) => (a.publisher = ''))).toMatch(/publisher/)
    expect(problemOf((a) => (field(a, 'icon').d = 'M0 0<script>'))).toMatch(/icon/)
    expect(problemOf((a) => (field(a, 'icon').viewBox = '0 0 24'))).toMatch(/icon/)
    expect(problemOf((a) => (field(a, 'install').docs = 'http://example.com'))).toMatch(/install\.docs/)
    expect(problemOf((a) => (field(a, 'acp').openMs = 5000))).toMatch(/acp\.openMs/)
    expect(problemOf((a) => (field(a, 'acp').closeGraceMs = 5000))).toMatch(/acp\.closeGraceMs/)
    expect(problemOf((a) => (field(a, 'acp').signIn = '(a+)+$'))).toMatch(/acp\.signIn/)
    expect(problemOf((a) => (a.script = '../x.mjs'), echo)).toMatch(/leaves the plugin/)
    expect(problemOf((a) => (a.script = 'dist/echo.exe'), echo)).toMatch(/script/)
    // A backslash is a folder on Windows and a letter elsewhere: the same declaration would name another file on macOS
    expect(problemOf((a) => (a.script = 'dist\\echo.mjs'), echo)).toMatch(/script dist\\echo\.mjs holds a backslash: use \/ between folders/)
    expect(problemOf((a) => (field(a, 'account').secretFiles = ['config\\auth.json']))).toMatch(/secretFiles config\\auth\.json holds a backslash/)
    expect(problemOf((a) => (a.version = { args: ['--version'] }), echo)).toMatch(/version/)
    expect(problemOf((a) => (a.command = 'mock-agent&calc'))).toMatch(/command/)
    expect(problemOf((a) => (a.command = './bin/mock'))).toMatch(/command/)
    expect(problemOf((a) => (a.roles = ['interactive', 'boss']))).toMatch(/roles/)
    expect(problemOf((a) => (field(a, 'version').min = '1.2'))).toMatch(/version/)
  })

  it('holds the terminal side to one way of passing each slot', () => {
    expect(problemOf((a) => (field(a, 'terminal').prompt = { args: ['--prompt'] }))).toMatch(/\{prompt\}/)
    expect(problemOf((a) => (field(a, 'terminal').resume = { args: ['--resume'] }))).toMatch(/\{id\}/)
    expect(problemOf((a) => (field(a, 'terminal').prompt = { typed: { after: '>' } }, (field(a, 'terminal').status = 'none')))).toMatch(/typed/)
    expect(problemOf((a) => delete field(a, 'terminal').prompt)).toMatch(/prompt/)
    expect(problemOf((a) => (field(a, 'terminal').status = 'plugin'))).toMatch(/status/)
    const typed = mock()
    field(typed, 'terminal').prompt = { typed: { after: 'Type a message' } }
    expect(of(typed).problems).toEqual([])
  })

  it('refuses an account variable Astera, the system or a built-in agent goes by', () => {
    for (const homeEnv of ['PATH', 'CODEX_HOME', 'HERMES_HOME', 'ASTERA_X', 'XDG_CONFIG_HOME', 'NODE_OPTIONS', 'mock_home', 'M'])
      expect(problemOf((a) => (field(a, 'account').homeEnv = homeEnv)), homeEnv).toMatch(/homeEnv/)
    expect(problemOf((a) => (field(a, 'account').clearEnv = ['PATH']))).toMatch(/clearEnv/)
    expect(problemOf((a) => (field(a, 'account').pcDir = '../x'))).toMatch(/pcDir/)
    expect(problemOf((a) => (field(a, 'account').signIn = { in: 'terminal', args: ['login;rm'] }))).toMatch(/signIn/)
    expect(problemOf((a) => (field(a, 'account').signIn = { in: 'session', hint: 'x\u200by' }))).toMatch(/hint/)
  })

  it("refuses a built-in agent's id or program, and two agents of one plugin on one program", () => {
    expect(problemOf((a) => (a.id = 'opencode'))).toMatch(/built in/)
    expect(problemOf((a) => (a.command = 'opencode'))).toMatch(/built in/)
    expect(problemOf((a) => ((a.command = 'npx'), (field(a, 'acp').args = ['-y', '@google/gemini-cli@1.2.3', '--acp'])))).toMatch(/built in/)
    const r = of(mock(), { ...mock(), id: 'mock2' })
    expect(r.agents.map((a) => a.id)).toEqual(['mock'])
    expect(r.problems).toEqual([expect.stringMatching(/^astera\.contributes\.agents: mock2: runs mock-agent, which mock runs as well/)])
  })
})

// Spec §3 anti-goal: a plugin's text never passes for Astera's own, and New Session groups accounts by the agent's name
describe('a declared agent\u2019s name', () => {
  it('may not be the name of a built-in agent or of Astera, however it is spaced or cased', () => {
    for (const name of ['Claude', 'claude code', 'Codex', 'GitHub  Copilot', 'Gemini-CLI', '\uff23\uff2c\uff21\uff35\uff24\uff25', 'Hermes', 'Astera'])
      expect(problemOf((a) => (a.name = name)), name).toMatch(/is the name of an agent Astera has built in/)
    expect(of({ ...mock(), name: 'Claude Helper' }).problems).toEqual([])
  })
})

describe('agentsEnginesProblem', () => {
  it(`needs a range that leaves out every Astera before ${AGENTS_MIN_ASTERA}`, () => {
    expect(agentsEnginesProblem('>=1.5.12')).toBeNull()
    expect(agentsEnginesProblem('>=1.6.0 <2.0.0')).toBeNull()
    expect(agentsEnginesProblem('>1.5.11')).toBeNull()
    expect(agentsEnginesProblem(undefined)).toMatch(/engines\.astera/)
    expect(agentsEnginesProblem('>=1.5.0')).toMatch(/1\.5\.12/)
    expect(agentsEnginesProblem('<2.0.0')).toMatch(/1\.5\.12/)
  })
})

describe('a manifest that declares agents', () => {
  const pkg = (o: { agents?: unknown[]; permissions?: string[]; engines?: string | null; apiVersion?: string; entry?: string } = {}): Record<string, unknown> => ({
    name: '@acme/mock-agents',
    version: '1.0.0',
    ...(o.engines === null ? {} : { engines: { astera: o.engines ?? '>=1.5.12' } }),
    astera: {
      apiVersion: o.apiVersion ?? '2',
      ...(o.entry !== undefined ? { entry: o.entry } : {}),
      permissions: o.permissions ?? ['agents.register'],
      contributes: { agents: o.agents ?? [mock(), echo()] }
    }
  })

  it('is trusted code with no entry, and needs nothing else', () => {
    const r = parseManifest(pkg())
    expect(r.ok && r.manifest.trust).toBe('trusted')
    expect(r.ok && r.manifest.contributes.agents?.map((a) => a.id)).toEqual(['mock', 'echo'])
  })

  it('needs agents.register, its engines floor and Plugin API 2', () => {
    const problems = (m: Record<string, unknown>): string[] => {
      const r = parseManifest(m)
      return r.ok ? [] : r.problems
    }
    expect(problems(pkg({ permissions: [] }))).toContain('contributing agents needs the agents.register permission')
    expect(problems(pkg({ engines: null }))).toEqual([expect.stringMatching(/engines\.astera/)])
    expect(problems(pkg({ engines: '>=1.5.0' }))).toEqual([expect.stringMatching(/1\.5\.12/)])
    expect(problems(pkg({ apiVersion: '1', entry: 'index.js', permissions: [] }))).toContain('astera.contributes.agents needs Plugin API 2')
  })
})
