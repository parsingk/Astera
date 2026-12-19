import { afterEach, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentVersion, belowMinimum, checkAgentVersion, findOnPosixPath, runVersionCommand, VERSION_KEPT_MS, type VersionCache } from './version'
import { OPENCODE_MIN_VERSION } from '../settings/externalReviewers'
import { declaredAgentsOf, setDeclaredAgents } from '../agents/declared'

/** A resolver, a version run and a file identity that count what they are asked. */
function rig(answers: (string | null)[], o: { identity?: () => string } = {}) {
  const runs: { file: string; args: string[] }[] = []
  const envs: Record<string, string | undefined>[] = []
  const cache: VersionCache = new Map()
  let clock = 1_000_000
  const deps = {
    now: () => clock,
    platform: 'linux' as NodeJS.Platform,
    cache,
    resolve: async (r: { command: string; args: string[] }) => ({ ok: true as const, file: r.command, args: r.args }),
    which: async (name: string) => `/usr/bin/${name}`,
    identity: async (file: string) => `${file}|${o.identity?.() ?? '1'}`,
    exec: async (cmd: { file: string; args: string[] }, env: Record<string, string | undefined>) => {
      runs.push(cmd)
      envs.push(env)
      return answers.length > 1 ? (answers.shift() ?? null) : (answers[0] ?? null)
    }
  }
  return { runs, envs, cache, deps, tick: (ms: number) => void (clock += ms) }
}

describe('agentVersion', () => {
  it('reads the first x.y.z of what the agent prints', async () => {
    expect(await agentVersion('opencode', ['--version'], rig(['opencode 1.2.3\n']).deps)).toBe('1.2.3')
    expect(await agentVersion('opencode', ['--version'], rig(['v1.2.3']).deps)).toBe('1.2.3')
    expect(await agentVersion('opencode', ['--version'], rig(['no number here']).deps)).toBeNull()
  })
  it('runs the version arguments on the resolved file', async () => {
    const r = rig(['1.0.0'])
    await agentVersion('opencode', ['--version'], r.deps)
    expect(r.runs).toEqual([{ file: 'opencode', args: ['--version'] }])
  })
  it('gives the run the timeout asked for, 5 s when none is', async () => {
    const seen: number[] = []
    const exec = async (_c: unknown, _e: unknown, timeoutMs: number): Promise<string | null> => (seen.push(timeoutMs), '1.0.0')
    await agentVersion('opencode', ['--version'], { ...rig(['1.0.0']).deps, exec, fresh: true })
    await agentVersion('opencode', ['--version'], { ...rig(['1.0.0']).deps, exec, fresh: true, timeoutMs: 15_000 })
    expect(seen).toEqual([5_000, 15_000])
  })
  it('asks once for the same file at the same modified time', async () => {
    const r = rig(['1.2.3'])
    await agentVersion('opencode', ['--version'], r.deps)
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('1.2.3')
    expect(r.runs).toHaveLength(1)
  })
  it('asks again once the file changed', async () => {
    let stamp = 'a'
    const r = rig(['1.2.3', '0.9.0'], { identity: () => stamp })
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('1.2.3')
    stamp = 'b'
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('0.9.0')
    expect(r.runs).toHaveLength(2)
  })
  it('asks again once the answer is VERSION_KEPT_MS old, though the file looks the same', async () => {
    const r = rig(['0.0.1', '1.19.6'])
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('0.0.1')
    r.tick(VERSION_KEPT_MS - 1)
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('0.0.1')
    r.tick(1)
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('1.19.6')
    expect(VERSION_KEPT_MS).toBe(10 * 60_000)
  })
  it('asks afresh when told to, and later starts take that answer', async () => {
    // An update the launcher's file does not show (a copied shim): Test is how the person sees it at once
    const r = rig(['0.0.1', '1.19.6'])
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('0.0.1')
    expect(await agentVersion('opencode', ['--version'], { ...r.deps, fresh: true })).toBe('1.19.6')
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('1.19.6')
    expect(r.runs).toHaveLength(2)
  })
  it('runs with the environment the agent gets: the given one without what Astera plants', async () => {
    const r = rig(['1.0.0'])
    await agentVersion('opencode', ['--version'], { ...r.deps, env: { PATH: '/p', ASTERA_HOST_PIPE: 'pipe' } })
    expect(r.envs[0]).toMatchObject({ PATH: '/p', NO_BROWSER: 'true' })
    expect(r.envs[0]).not.toHaveProperty('ASTERA_HOST_PIPE')
  })
  it('keeps no failed run: the next start asks again', async () => {
    const r = rig([null, '1.2.3'])
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBeNull()
    expect(await agentVersion('opencode', ['--version'], r.deps)).toBe('1.2.3')
    expect(r.runs).toHaveLength(2)
  })
  it('keys a Windows shim by the shim cmd.exe calls, not by cmd.exe', async () => {
    const r = rig(['1.2.3'])
    const seen: string[] = []
    const deps = {
      ...r.deps,
      platform: 'win32' as NodeJS.Platform,
      resolve: async () => ({ ok: true as const, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:\\npm\\opencode.cmd', '--version'] }),
      identity: async (file: string) => (seen.push(file), `${file}|1`)
    }
    await agentVersion('opencode', ['--version'], deps)
    expect(seen).toEqual(['C:\\npm\\opencode.cmd'])
  })
  it('is null and runs nothing for a command that cannot be resolved', async () => {
    const r = rig(['1.2.3'])
    const deps = { ...r.deps, resolve: async () => ({ ok: false as const, error: 'relative' }) }
    expect(await agentVersion('./opencode', ['--version'], deps)).toBeNull()
    expect(r.runs).toHaveLength(0)
  })
})

describe('findOnPosixPath', () => {
  it('takes the first executable file of that name, passing over a folder and a file that cannot run', () => {
    const kinds: Record<string, 'dir' | 'plain' | 'exec'> = { '/a/opencode': 'dir', '/b/opencode': 'plain', '/c/opencode': 'exec', '/d/opencode': 'exec' }
    expect(findOnPosixPath('opencode', '/a::/b:/c:/d', (f) => kinds[f] === 'exec')).toBe('/c/opencode')
    expect(findOnPosixPath('opencode', '/a:/b', (f) => kinds[f] === 'exec')).toBeNull()
  })
})

describe('runVersionCommand', () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  it('answers what the command printed', async () => {
    expect(await runVersionCommand({ file: process.execPath, args: ['-e', 'console.log("opencode 1.2.3")'] }, process.env, 5000)).toContain('1.2.3')
  })
  it('ends the whole tree when the command outlives its time, and answers null', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-version-'))
    try {
      const pidFile = path.join(dir, 'pid')
      // A launcher that starts the real program and waits for it, as cmd.exe runs a shim
      const child = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`
      const launcher = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); setInterval(() => {}, 1000)`
      const t0 = Date.now()
      expect(await runVersionCommand({ file: process.execPath, args: ['-e', launcher] }, process.env, 1500)).toBeNull()
      expect(Date.now() - t0).toBeLessThan(8000)
      const pid = Number(fs.readFileSync(pidFile, 'utf8'))
      const t1 = Date.now()
      while (alive(pid) && Date.now() - t1 < 8000) await new Promise((r) => setTimeout(r, 100))
      expect(alive(pid)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 20_000)
})

describe('belowMinimum', () => {
  it('is true only for a version known to be older', () => {
    expect(belowMinimum('0.9.0', '1.0.0')).toBe(true)
    expect(belowMinimum('1.0.0', '1.0.0')).toBe(false)
    expect(belowMinimum('1.10.0', '1.9.9')).toBe(false)
    expect(belowMinimum(null, '1.0.0')).toBe(false)
  })
})

describe('checkAgentVersion', () => {
  const opencode = { command: 'opencode', args: ['acp'], preset: 'opencode' as const }
  it('refuses an OpenCode older than its minimum, naming both versions', async () => {
    const r = await checkAgentVersion(opencode, { platform: 'linux', ask: async () => '0.0.1' })
    expect(r).toEqual({ version: '0.0.1', min: OPENCODE_MIN_VERSION, refusal: expect.stringContaining('0.0.1') })
    expect(r?.refusal).toContain(OPENCODE_MIN_VERSION)
    expect(r?.refusal).toContain('OpenCode')
    // The minimum is the version it was checked with, not a known floor of what works
    expect(r?.refusal).toContain('checked with')
  })
  it('lets the minimum and later start, and says the version', async () => {
    expect(await checkAgentVersion(opencode, { platform: 'linux', ask: async () => OPENCODE_MIN_VERSION })).toEqual({ version: OPENCODE_MIN_VERSION, min: OPENCODE_MIN_VERSION, refusal: null })
  })
  it('lets an agent whose version cannot be read start', async () => {
    expect(await checkAgentVersion(opencode, { platform: 'linux', ask: async () => null })).toEqual({ version: null, min: OPENCODE_MIN_VERSION, refusal: null })
  })
  it('recognises an OpenCode saved before presets were kept, and asks it with the preset’s version arguments', async () => {
    const asked: [string, string[]][] = []
    await checkAgentVersion({ command: '/opt/bin/opencode', args: ['acp'] }, { platform: 'linux', ask: async (c, a) => (asked.push([c, a]), '9.0.0') })
    expect(asked).toEqual([['/opt/bin/opencode', ['--version']]])
  })
  it('asks nothing of an agent whose preset knows no version', async () => {
    let asked = 0
    expect(await checkAgentVersion({ command: 'gemini', args: ['--acp'], preset: 'gemini' }, { platform: 'linux', ask: async () => (asked++, '1.0.0') })).toBeNull()
    expect(await checkAgentVersion({ command: 'my-agent', args: [] }, { platform: 'linux', ask: async () => (asked++, '1.0.0') })).toBeNull()
    expect(asked).toBe(0)
  })
  it('never throws when asking fails', async () => {
    expect(await checkAgentVersion(opencode, { platform: 'linux', ask: async () => { throw new Error('boom') } })).toEqual({ version: null, min: OPENCODE_MIN_VERSION, refusal: null })
  })
})

const DECLARED_ROW = (agents: unknown[], over: Record<string, unknown> = {}) => ({
  id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: 'C:\\Users\\\ud64d \uae38\ub3d9\\p\\installed\\@acme+mock-agents',
  permissions: ['agents.register'], contributes: { agents }, ...over
})
const MOCK_DECL = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker', 'reviewer'], acp: { args: ['acp'] }, version: { args: ['--version'], min: '1.2.0' } }
const ECHO_DECL = { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: ['--x'] } }

// Provider plugin SDK §7: a declared agent's version rule is the plugin's, asked at Test and at every start
describe('checkAgentVersion, a declared agent', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  it('asks its command with the declared arguments and refuses one below the declared minimum, by its name', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [DECLARED_ROW([MOCK_DECL, ECHO_DECL])] }))
    const asked: [string, string[]][] = []
    const r = await checkAgentVersion({ command: '', args: [], plugin: '@acme/mock-agents:mock' }, { platform: 'linux', ask: async (c, a) => (asked.push([c, a]), '1.1.9') })
    expect(asked).toEqual([['mock-agent', ['--version']]])
    expect(r).toEqual({ version: '1.1.9', min: '1.2.0', refusal: expect.stringContaining('Mock Agent 1.1.9 is older than 1.2.0') })
    expect(await checkAgentVersion({ command: '', args: [], plugin: '@acme/mock-agents:mock' }, { platform: 'linux', ask: async () => '1.2.0' })).toEqual({ version: '1.2.0', min: '1.2.0', refusal: null })
    // A script's version is the plugin's own: nothing to ask; nor of a key the list does not hold
    expect(await checkAgentVersion({ command: '', args: [], plugin: '@acme/mock-agents:echo' }, { platform: 'linux', ask: async () => '0.0.1' })).toBeNull()
    expect(await checkAgentVersion({ command: '', args: [], plugin: '@acme/gone:mock' }, { platform: 'linux', ask: async () => '0.0.1' })).toBeNull()
  })
})
