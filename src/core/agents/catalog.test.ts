import { describe, expect, it } from 'vitest'
import { BUILTIN_CATALOG, catalogEntry } from './catalog'
import { statusFrom } from './evidence'
import { ROLES, type Capability } from './types'

describe('built-in agent catalog', () => {
  it('ids are unique and match /^[a-z][a-z0-9-]*$/', () => {
    const ids = BUILTIN_CATALOG.map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]*$/)
    for (const id of ['claude', 'codex', 'google-antigravity', 'deepseek-harness', 'opencode', 'gemini-cli', 'github-copilot-cli']) {
      expect(catalogEntry(id)).toBeDefined()
    }
  })

  it('claude and codex carry their Provider and every role supported', () => {
    for (const id of ['claude', 'codex'] as const) {
      const e = catalogEntry(id)!
      expect(e.provider).toBe(id)
      for (const r of ROLES) expect(e.capabilities.roles[r].status).toBe('supported')
    }
  })

  it('no ACP entry claims a supported role or capability without a real-account record', () => {
    for (const e of BUILTIN_CATALOG.filter(x => x.kind !== 'native')) {
      const { roles, ...rest } = e.capabilities
      for (const c of [...Object.values(roles), ...Object.values(rest)] as Capability<unknown>[]) {
        if (c.status === 'supported') expect(c.evidence?.some(ev => ev.kind === 'real-account')).toBe(true)
      }
      expect(roles.worker.status).toBe('unverified')
      expect(roles.coordinator.status).toBe('unsupported')
    }
  })

  it('launch commands are argument arrays from the spec', () => {
    expect(catalogEntry('google-antigravity')!.launch).toMatchObject({ command: 'agy', args: ['acp'] })
    expect(catalogEntry('deepseek-harness')!.launch).toMatchObject({ command: 'dsh', args: ['--profile', 'acp'] })
    expect(catalogEntry('opencode')!.launch).toMatchObject({ command: 'opencode', args: ['acp'] })
    expect(catalogEntry('gemini-cli')!.launch).toMatchObject({ command: 'gemini', args: ['--acp'] })
    expect(catalogEntry('github-copilot-cli')!.launch).toMatchObject({ command: 'copilot', args: ['--acp'] })
  })

  it('gemini-cli is legacy and its notice names Antigravity; deepseek-harness and github-copilot-cli are preview', () => {
    const g = catalogEntry('gemini-cli')!
    expect(g.stage).toBe('legacy')
    expect(g.notice).toContain('Antigravity')
    expect(catalogEntry('deepseek-harness')!.stage).toBe('preview')
    expect(catalogEntry('github-copilot-cli')!.stage).toBe('preview')
  })

  it('preset keys are set only where they exist today', () => {
    expect(catalogEntry('gemini-cli')!.presetKey).toBe('gemini')
    expect(catalogEntry('github-copilot-cli')!.presetKey).toBe('copilot')
    expect(catalogEntry('opencode')!.presetKey).toBe('opencode')
    expect(catalogEntry('google-antigravity')!.presetKey).toBeUndefined()
    expect(catalogEntry('deepseek-harness')!.presetKey).toBeUndefined()
  })
})

describe('statusFrom', () => {
  const contract = { kind: 'contract' as const, ref: 't', date: '2026-12-09' }
  const realRec = { kind: 'real-account' as const, ref: 'r', date: '2026-12-09' }
  it('derives the status from implementation and evidence only', () => {
    expect(statusFrom(false, [])).toEqual({ status: 'unsupported' })
    expect(statusFrom(true, [])).toEqual({ status: 'unverified', reason: 'not run' })
    expect(statusFrom(true, [contract])).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    expect(statusFrom(true, [contract, realRec]).status).toBe('supported')
  })
})
