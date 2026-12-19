import { describe, expect, it } from 'vitest'
import { BUILTIN_AGENT_IDS, BUILTIN_AGENT_NAMES, BUILTIN_IDENTITIES, declarationIdentities, nameIdentity, programIdentity } from './programIdentity'
import { BUILTIN_CATALOG } from './catalog'
import { SEARCH_PROGRAMS } from './agentSearch'
import { REVIEWER_PRESETS } from '../settings/externalReviewers'

describe('programIdentity', () => {
  it('is the program name, without its folder, extension or case', () => {
    expect(programIdentity('C:\\x\\Mock-Agent.CMD', [])).toBe('prog:mock-agent')
    expect(programIdentity('/usr/bin/mock-agent', ['acp'])).toBe('prog:mock-agent')
  })

  it('is the package or script a launcher runs, without its version', () => {
    expect(programIdentity('npx', ['-y', '@acme/a@2', 'acp'])).toBe('pkg:@acme/a')
    expect(programIdentity('uvx', ['mock==1.2'])).toBe('pkg:mock')
    expect(programIdentity('node', ['./bin/a.js'])).toBe('pkg:a.js')
    expect(programIdentity('pnpm', ['dlx', 'Mock-Agent@latest'])).toBe('pkg:mock-agent')
    expect(programIdentity('docker', ['run', '--rm', 'acme/agent:1.0'])).toBe('pkg:agent')
    expect(programIdentity('C:\\nodejs\\npx.cmd', ['@google/gemini-cli', '--acp'])).toBe('pkg:@google/gemini-cli')
  })

  it('is the launcher itself when it runs nothing', () => {
    expect(programIdentity('npx', ['--version'])).toBe('prog:npx')
  })
})

describe('declarationIdentities', () => {
  it('names each side once, and nothing for a script', () => {
    expect(declarationIdentities({ command: 'mock-agent', acp: { args: ['acp'] }, terminal: { args: [] } })).toEqual(['prog:mock-agent'])
    expect(declarationIdentities({ command: 'npx', acp: { args: ['a', 'acp'] }, terminal: { args: ['b'] } })).toEqual(['pkg:a', 'pkg:b'])
    expect(declarationIdentities({ script: 'dist/echo.mjs', acp: { args: [] } })).toEqual([])
  })
})

describe('the built-in lists', () => {
  it('hold every built-in program', () => {
    for (const p of REVIEWER_PRESETS) expect(BUILTIN_IDENTITIES.has(`prog:${p.command}`), p.command).toBe(true)
    for (const p of SEARCH_PROGRAMS) expect(BUILTIN_IDENTITIES.has(`prog:${p}`), p).toBe(true)
  })

  it('hold every package a built-in agent install guide names', () => {
    const packages = BUILTIN_CATALOG.flatMap((e) => Object.values(e.install?.commands ?? {}))
      .flatMap((c) => [...(c ?? '').matchAll(/(?:npm (?:install|i) -g|pip install|pipx install|uv tool install) (\S+)/g)].map((m) => m[1]))
    expect(packages.length).toBeGreaterThan(0)
    for (const p of packages) expect(BUILTIN_IDENTITIES.has(programIdentity('npx', [p])), p).toBe(true)
  })

  it('hold every catalog and preset name, as a person reads it', () => {
    for (const e of BUILTIN_CATALOG) expect(BUILTIN_AGENT_NAMES.has(nameIdentity(e.name)), e.name).toBe(true)
    for (const p of REVIEWER_PRESETS) expect(BUILTIN_AGENT_NAMES.has(nameIdentity(p.name)), p.name).toBe(true)
  })

  it('hold every catalog id and preset key', () => {
    for (const e of BUILTIN_CATALOG) expect(BUILTIN_AGENT_IDS.has(e.id), e.id).toBe(true)
    for (const p of REVIEWER_PRESETS) expect(BUILTIN_AGENT_IDS.has(p.key), p.key).toBe(true)
  })
})
