// A declared agent's accounts (provider plugin SDK design §4, D2): a folder of its own under Astera's root of declared
// accounts, named to the agent by the variable its plugin declares; the PC's own sign-in where none is set.
import { afterEach, describe, expect, it } from 'vitest'
import { declaredAgentsOf, setDeclaredAgents, type DeclaredAgent } from './declared'
import { declaredAccountDirOf, declaredAccountFields, declaredAccountRoot, declaredSignedIn } from './declaredAccount'
import { declaredAccountRefusal, declaredStartOf } from './declared'
import { accountDirOf, isPcLogin, signInStep } from './agentAccount'
import { applyRegistrationEnv } from './registrationEnv'

const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: ['auth.json'], secretDirs: [], clearEnv: ['MOCK_API_KEY'], signIn: { in: 'terminal', args: ['login'] }, signedIn: { files: ['auth.json'] } }
const listOf = (agent: Record<string, unknown>) =>
  declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' }, ...agent }] } }] })
const KEY = '@acme/mock-agents:mock'
const DIR = '/home/u/.astera-agent-accounts/@acme+mock-agents+mock/work'

afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

describe('declared accounts', () => {
  it('keeps each agent’s accounts under a root of its own, named by its plugin folder and id', () => {
    const a = listOf({ account: ACCOUNT }).agents[0]
    expect(declaredAccountRoot(a)).toBe('.astera-agent-accounts/@acme+mock-agents+mock')
    expect(declaredAccountFields(a, DIR)).toEqual({ args: [], env: [{ name: 'MOCK_HOME', secret: false, value: DIR }] })
  })

  it('reads an account’s folder from the variable its plugin declares; none is the PC’s own sign-in', () => {
    setDeclaredAgents(listOf({ account: ACCOUNT }))
    const own = { command: '', args: [], plugin: KEY, env: [{ name: 'MOCK_HOME', secret: false as const, value: DIR }] }
    const pc = { command: '', args: [], plugin: KEY }
    expect([declaredAccountDirOf(own), accountDirOf(own), isPcLogin(own)]).toEqual([DIR, DIR, false])
    expect([declaredAccountDirOf(pc), accountDirOf(pc), isPcLogin(pc)]).toEqual([null, null, true])
    // An agent that declares no accounts has no PC login row either: it simply runs on this PC's sign-in
    setDeclaredAgents(listOf({}))
    expect(isPcLogin(pc)).toBe(false)
  })

  it('says how to sign in as the plugin declares', () => {
    const r = { command: '', args: [], plugin: KEY, name: 'Mock' }
    setDeclaredAgents(listOf({ account: ACCOUNT }))
    expect(signInStep(r)).toBe('Run `mock-agent login` in a terminal with that account in Astera and sign in there first.')
    setDeclaredAgents(listOf({ account: { ...ACCOUNT, signIn: { in: 'session', hint: 'Type /login' } } }))
    expect(signInStep(r)).toBe('Open a terminal session with it in Astera and sign in there first.')
    setDeclaredAgents(listOf({}))
    expect(signInStep(r)).toBe("Sign in with that agent's own CLI in a terminal first.")
  })

  it('is signed in when a declared file is there and not empty, and cannot tell without one', () => {
    const a = listOf({ account: ACCOUNT }).agents[0]
    expect(declaredSignedIn(a, () => 0)).toBe(false)
    expect(declaredSignedIn(a, () => null)).toBe(false)
    expect(declaredSignedIn(a, (f) => (f === 'auth.json' ? 12 : null))).toBe(true)
    const { signedIn: _gone, ...unsure } = ACCOUNT
    expect(declaredSignedIn(listOf({ account: unsure }).agents[0] as DeclaredAgent, () => 12)).toBeNull()
  })

  it('refuses an account whose plugin no longer gives the agent accounts, never running it on the PC’s sign-in', () => {
    const own = { command: '', args: [], plugin: KEY, name: 'Mock (work)', env: [{ name: 'MOCK_HOME', secret: false as const, value: DIR }] }
    const pc = { command: '', args: [], plugin: KEY, name: 'Mock' }
    const withAccounts = listOf({ account: ACCOUNT }).agents[0]
    expect(declaredAccountRefusal(own, withAccounts)).toBeNull()
    expect(declaredAccountRefusal(pc, withAccounts)).toBeNull()
    const dropped = listOf({}).agents[0]
    expect(declaredAccountRefusal(own, dropped)).toBe('Mock (work) is an account of Mock Agent, and Mock Agents no longer gives it accounts')
    expect(declaredAccountRefusal(pc, dropped)).toBeNull()
    // Its variable renamed: the old one would name a folder the agent no longer reads
    const renamed = listOf({ account: { ...ACCOUNT, homeEnv: 'MOCK_DIR' } }).agents[0]
    expect(declaredAccountRefusal(own, renamed)).toBe('Mock (work) is an account of Mock Agent, and Mock Agents no longer gives it accounts')
    // Every start reads it through declaredStartOf, so neither side runs it
    setDeclaredAgents(listOf({}))
    expect(declaredStartOf(own, 'terminal')).toEqual({ ok: false, error: 'Mock (work) is an account of Mock Agent, and Mock Agents no longer gives it accounts', code: 'PLUGIN_AGENT_UNAVAILABLE' })
    expect(declaredStartOf(pc, 'terminal')).toMatchObject({ ok: true })
  })

  it('an account that sets the declared folder starts without what the agent reads before it; the PC login keeps it', () => {
    setDeclaredAgents(listOf({ account: ACCOUNT }))
    const host = { PATH: '/usr/bin', MOCK_API_KEY: 'k' }
    expect(applyRegistrationEnv({ ...host }, { MOCK_HOME: DIR }, 'linux')).toEqual({ PATH: '/usr/bin', MOCK_HOME: DIR })
    expect(applyRegistrationEnv({ ...host, mock_api_key: 'k2' }, { MOCK_HOME: DIR }, 'win32')).toEqual({ PATH: '/usr/bin', MOCK_HOME: DIR })
    expect(applyRegistrationEnv({ ...host }, {}, 'linux')).toEqual(host)
  })
})
