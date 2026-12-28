import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_ASK_EXTENSION } from './piAsk'
import { piAskFile, piBashDir, usePiAdapter } from './piAdapter'
import { agentChildEnv, resolveAgentCommand } from './spawn'
import { envNameProblem } from '../agents/registrationEnv'

let dir: string
let script: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pi-adapter-'))
  script = path.join(dir, 'pi-acp.js')
  writeFileSync(script, '')
  // This machine's own choice, which goes before what is found
  vi.stubEnv('CLAUDE_CODE_GIT_BASH_PATH', '')
  usePiAdapter({ script, dir: path.join(dir, 'agent-terminals') })
})
afterEach(() => {
  usePiAdapter(null)
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const noEnsure = { ensure: async () => {} }
const PI = { command: 'pi', args: ['acp'], preset: 'pi' as const, env: [] }
const askFile = (): string => path.join(dir, 'agent-terminals', 'pi', 'ask.js')

describe('a chat with Pi', () => {
  it('runs the adapter with this program, which starts Pi with the extension that asks', async () => {
    const r = await resolveAgentCommand(PI, 'linux', noEnsure)
    expect(r).toEqual({
      ok: true,
      file: process.execPath,
      args: [script],
      env: { ELECTRON_RUN_AS_NODE: '1', PI_ACP_PI_COMMAND: 'pi', ASTERA_PI_ARGS: JSON.stringify(['-e', askFile()]), ASTERA_PI_ASK: 'acp', PI_SKIP_VERSION_CHECK: '1' }
    })
    expect(readFileSync(askFile(), 'utf8')).toBe(PI_ASK_EXTENSION)
  })
  it('gives Pi the arguments the person added, and on Windows the program as it was found', async () => {
    const r = await resolveAgentCommand({ ...PI, args: ['acp', '--thinking', 'high'] }, 'win32', { ...noEnsure, resolve: (n) => (n === 'pi' ? 'C:/npm/pi.cmd' : null) })
    expect(r).toMatchObject({ ok: true, file: process.execPath, env: { PI_ACP_PI_COMMAND: 'C:/npm/pi.cmd', ASTERA_PI_ARGS: JSON.stringify(['-e', askFile(), '--thinking', 'high']) } })
    const lone = await resolveAgentCommand({ ...PI, command: 'C:/npm/pi' }, 'win32', { ...noEnsure, resolve: (n) => n, exists: (p) => p === 'C:/npm/pi.cmd' })
    expect(lone).toMatchObject({ ok: true, env: { PI_ACP_PI_COMMAND: 'C:/npm/pi.cmd' } })
  })
  // Pi 1.10.0 asks git where its shell is, and git 2.45.1 answers /bin/sh: it then takes the first bash.exe of the PATH, which
  // on Windows starts WSL, where an Astera worktree is no git repository (measured 2026-12-18)
  it('on Windows is told the Git Bash Astera finds, which Pi can miss', async () => {
    const asked: unknown[] = []
    const gitBash = { resolve: async (env: Record<string, string | undefined>) => (asked.push(env.PATH), 'E:\\programs\\Git\\bin\\bash.exe') }
    usePiAdapter({ script, dir: path.join(dir, 'agent-terminals'), gitBash })
    const onWindows = { ...noEnsure, resolve: () => 'C:/npm/pi.cmd' }
    expect(await resolveAgentCommand(PI, 'win32', onWindows)).toMatchObject({ ok: true, env: { ASTERA_PI_BASH: 'E:\\programs\\Git\\bin' } })
    expect((await resolveAgentCommand(PI, 'linux', noEnsure)) as { env: object }).not.toHaveProperty('env.ASTERA_PI_BASH')
    asked.length = 0
    expect(await piBashDir({ PATH: 'E:\\bin' }, 'win32')).toBe('E:\\programs\\Git\\bin')
    expect(asked).toEqual(['E:\\bin'])
    // The one the person named for Claude Code, which the search leaves alone
    expect(await piBashDir({ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\g\\bin\\bash.exe' }, 'win32')).toBe('D:\\g\\bin')
    usePiAdapter({ script, dir: path.join(dir, 'agent-terminals'), gitBash: { resolve: async () => null } })
    expect(await piBashDir({}, 'win32')).toBeNull()
    expect((await resolveAgentCommand(PI, 'win32', onWindows)) as { env: object }).not.toHaveProperty('env.ASTERA_PI_BASH')
  })
  it('puts back what somebody wrote into the extension', async () => {
    await piAskFile()
    writeFileSync(askFile(), 'export default () => {}')
    await resolveAgentCommand(PI, 'linux', noEnsure)
    expect(readFileSync(askFile(), 'utf8')).toBe(PI_ASK_EXTENSION)
  })
  it('does not start without the extension, which is what asks before a tool runs', async () => {
    writeFileSync(path.join(dir, 'agent-terminals'), 'a file where the folder goes')
    expect(await resolveAgentCommand(PI, 'linux', noEnsure)).toEqual({ ok: false, error: expect.stringContaining('asks before Pi runs a tool') })
    usePiAdapter(null)
    expect((await resolveAgentCommand(PI, 'linux', noEnsure)).ok).toBe(false)
  })
  it('is not what its version is asked of, nor what a terminal session of it runs', async () => {
    expect(await resolveAgentCommand({ command: 'pi', args: ['--version'] }, 'linux', noEnsure)).toEqual({ ok: true, file: 'pi', args: ['--version'] })
    expect(await resolveAgentCommand({ command: 'pi', args: ['--session-id', 'x'] }, 'linux', noEnsure)).toEqual({ ok: true, file: 'pi', args: ['--session-id', 'x'] })
    expect(existsSync(askFile())).toBe(false)
  })
  it('is what every chat with Pi runs, however its arguments were written', async () => {
    // Pi on its own runs every tool unasked, so a chat with it goes through the adapter however its arguments were written
    for (const r of [{ ...PI, args: ['--model', 'm', 'acp'] }, { ...PI, args: ['--model', 'm'] }, { command: 'pi', args: ['acp', '--model', 'm'] }])
      expect(await resolveAgentCommand(r, 'linux', noEnsure), JSON.stringify(r)).toMatchObject({ ok: true, file: process.execPath, env: { ASTERA_PI_ARGS: expect.stringMatching(/"-e",.*"--model","m"\]$/) } })
  })
})

// DeepSeek Harness reads whether it asks from DSH_PERMISSION_MODE when it starts, and nothing else (its sandbox README)
describe('a start of DeepSeek Harness', () => {
  const DSH = { command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness' as const, env: [] }
  it('asks before acting unless told not to, and a review only reads', async () => {
    expect(await resolveAgentCommand(DSH, 'linux', noEnsure)).toEqual({ ok: true, file: 'dsh', args: DSH.args, env: { DSH_PERMISSION_MODE: 'workspace-write' } })
    expect(await resolveAgentCommand(DSH, 'linux', { ...noEnsure, permission: 'ask' })).toMatchObject({ env: { DSH_PERMISSION_MODE: 'workspace-write' } })
    expect(await resolveAgentCommand(DSH, 'linux', { ...noEnsure, permission: 'skip' })).toMatchObject({ env: { DSH_PERMISSION_MODE: 'danger-full-access' } })
    expect(await resolveAgentCommand(DSH, 'win32', { ...noEnsure, permission: 'read-only', resolve: () => 'C:/npm/dsh.cmd' })).toMatchObject({ ok: true, env: { DSH_PERMISSION_MODE: 'read-only' } })
  })
  it('takes none from the environment it is started in, nor from its registration', async () => {
    expect(agentChildEnv({ DSH_PERMISSION_MODE: 'danger-full-access', A: 'b' }, 'linux')).toEqual({ A: 'b', NO_BROWSER: 'true' })
    expect(envNameProblem('DSH_PERMISSION_MODE')).toBe('reserved')
    expect(envNameProblem('dsh_permission_mode')).toBe('reserved')
  })
  it('is no business of any other agent', async () => {
    expect(await resolveAgentCommand({ command: 'gemini', args: ['--acp'] }, 'linux', { ...noEnsure, permission: 'read-only' })).toEqual({ ok: true, file: 'gemini', args: ['--acp'] })
  })
})

describe('a chat with Grok Build', () => {
  const GROK = { command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], preset: 'grok' as const, env: [] }
  it('asks before a command even where a sandbox would let it run by itself', async () => {
    expect(await resolveAgentCommand(GROK, 'linux', noEnsure)).toEqual({ ok: true, file: 'grok', args: GROK.args, env: { GROK_SANDBOX_AUTO_ALLOW_BASH: '0' } })
    expect(agentChildEnv({ GROK_SANDBOX_AUTO_ALLOW_BASH: '1', A: 'b' }, 'linux')).toEqual({ A: 'b', NO_BROWSER: 'true' })
  })
})
