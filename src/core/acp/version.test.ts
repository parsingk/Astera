import { describe, it, expect } from 'vitest'
import { agentVersion, belowMinimum, checkAgentVersion, type VersionCache } from './version'
import { OPENCODE_MIN_VERSION } from '../settings/externalReviewers'

/** A resolver, a version run and a file identity that count what they are asked. */
function rig(answers: (string | null)[], o: { identity?: () => string } = {}) {
  const runs: { file: string; args: string[] }[] = []
  const cache: VersionCache = new Map()
  const deps = {
    platform: 'linux' as NodeJS.Platform,
    cache,
    resolve: async (r: { command: string; args: string[] }) => ({ ok: true as const, file: r.command, args: r.args }),
    which: async (name: string) => `/usr/bin/${name}`,
    identity: async (file: string) => `${file}|${o.identity?.() ?? '1'}`,
    exec: async (cmd: { file: string; args: string[] }) => {
      runs.push(cmd)
      return answers.length > 1 ? (answers.shift() ?? null) : (answers[0] ?? null)
    }
  }
  return { runs, cache, deps }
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
