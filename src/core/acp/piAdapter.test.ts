import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PI_ASK_EXTENSION } from './piAsk'
import { piAskFile, usePiAdapter } from './piAdapter'
import { agentChildEnv, resolveAgentCommand } from './spawn'

let dir: string
let script: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pi-adapter-'))
  script = path.join(dir, 'pi-acp.js')
  writeFileSync(script, '')
  usePiAdapter({ script, dir: path.join(dir, 'agent-terminals') })
})
afterEach(() => {
  usePiAdapter(null)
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

describe('a chat with Grok Build', () => {
  const GROK = { command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], preset: 'grok' as const, env: [] }
  it('asks before a command even where a sandbox would let it run by itself', async () => {
    expect(await resolveAgentCommand(GROK, 'linux', noEnsure)).toEqual({ ok: true, file: 'grok', args: GROK.args, env: { GROK_SANDBOX_AUTO_ALLOW_BASH: '0' } })
    expect(agentChildEnv({ GROK_SANDBOX_AUTO_ALLOW_BASH: '1', A: 'b' }, 'linux')).toEqual({ A: 'b', NO_BROWSER: 'true' })
  })
})
