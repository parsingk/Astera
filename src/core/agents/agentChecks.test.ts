import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CHECK_MESSAGE_MAX, checkOf, contentHashOf, currentCheck, type AgentCheck } from './agentChecks'
import { createAgentChecksStore } from './agentChecksFile'
import { rememberSecretValues } from '../remote/redact'
import type { ExternalReviewer } from '../settings/externalReviewers'

const reg: ExternalReviewer = { id: 'ext_0000000a', name: 'A', command: 'agent', args: ['--acp'], env: [{ name: 'MODE', secret: false, value: 'fast' }] }
const HASH = 'a'.repeat(64)
const rec = (over: Partial<AgentCheck> = {}): AgentCheck => ({ at: '2026-12-14T03:30:00.000Z', ok: true, kind: 'ok', contentHash: HASH, ...over })
const fileIn = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'astera-agent-checks-')), 'agent-checks.json')

describe('checkOf', () => {
  it('is null for a refusal', () => {
    expect(checkOf({ ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'no' }, HASH, 'now')).toBeNull()
  })
  it('keeps the version of an ok probe, the program own first', () => {
    expect(checkOf({ ok: true, agent: { version: '1.2' }, cliVersion: '2.0' }, HASH, 'now')).toEqual({ at: 'now', ok: true, kind: 'ok', version: '2.0', contentHash: HASH })
    expect(checkOf({ ok: true, agent: { version: '1.2' } }, HASH, 'now')?.version).toBe('1.2')
    expect(checkOf({ ok: true, agent: {} }, HASH, 'now')).not.toHaveProperty('version')
  })
  it('redacts a remembered secret in a failure and cuts it to 300', () => {
    rememberSecretValues(['sk-test-123456'])
    const c = checkOf({ ok: false, kind: 'protocol', message: `bad key sk-test-123456 ${'x'.repeat(500)}` }, HASH, 'now')!
    expect(c.ok).toBe(false)
    expect(c.kind).toBe('protocol')
    expect(c.message).not.toContain('sk-test-123456')
    expect(c.message!.length).toBeLessThanOrEqual(CHECK_MESSAGE_MAX)
  })
  it('keeps the version of a too-old failure', () => {
    expect(checkOf({ ok: false, kind: 'too-old', message: 'old', version: '0.1', min: '1.0' }, HASH, 'now')).toMatchObject({ kind: 'too-old', version: '0.1' })
  })
})

describe('currentCheck', () => {
  it("ignores a record made for another registration's content", () => {
    const checks = { [reg.id]: rec({ contentHash: contentHashOf(reg) }) }
    expect(currentCheck(checks, reg)).toBeDefined()
    expect(currentCheck(checks, { ...reg, args: ['--other'] })).toBeUndefined()
    expect(currentCheck(checks, { ...reg, env: [{ name: 'MODE', secret: false, value: 'slow' }] })).toBeUndefined()
    expect(currentCheck(checks, { ...reg, name: 'Renamed' })).toBeDefined()
  })
})

describe('createAgentChecksStore', () => {
  it('reads {} for a missing or damaged file', async () => {
    const f = fileIn()
    const s = createAgentChecksStore(f)
    expect(await s.read()).toEqual({})
    writeFileSync(f, '{ nope')
    expect(await s.read()).toEqual({})
  })
  it('drops ids that are not kept on a record, and clears one id', async () => {
    const f = fileIn()
    const s = createAgentChecksStore(f)
    await s.record('ext_00000001', rec(), ['ext_00000001'])
    await s.record('ext_00000002', rec(), ['ext_00000001', 'ext_00000002'])
    expect(Object.keys(await s.read()).sort()).toEqual(['ext_00000001', 'ext_00000002'])
    await s.record('ext_00000003', rec(), ['ext_00000002', 'ext_00000003'])
    expect(Object.keys(await s.read()).sort()).toEqual(['ext_00000002', 'ext_00000003'])
    await s.clear('ext_00000002')
    expect(Object.keys(await s.read())).toEqual(['ext_00000003'])
    expect(JSON.parse(readFileSync(f, 'utf8')).version).toBe(1)
  })
  it('keeps both of two records made at once', async () => {
    const s = createAgentChecksStore(fileIn())
    const keep = ['ext_00000001', 'ext_00000002']
    await Promise.all([s.record('ext_00000001', rec(), keep), s.record('ext_00000002', rec(), keep)])
    expect(Object.keys(await s.read()).sort()).toEqual(keep)
  })
  // Final fix F13: a list read right after a secret save must not show the record that save cleared
  it('reads after the changes asked for before the read, so a read right after a clear does not see the cleared record', async () => {
    const s = createAgentChecksStore(fileIn())
    await s.record('ext_00000001', rec(), ['ext_00000001'])
    const cleared = s.clear('ext_00000001')
    expect(await s.read()).toEqual({})
    await cleared
    const recorded = s.record('ext_00000002', rec(), ['ext_00000002'])
    expect(Object.keys(await s.read())).toEqual(['ext_00000002'])
    await recorded
  })
  // Final fix F16: what reaches the details view is a string or nothing
  it('drops a record whose code, version or message is there but not a string', async () => {
    const f = fileIn()
    const good = rec({ code: 'AUTH_REQUIRED', version: '1.2', message: 'sign in' })
    writeFileSync(f, JSON.stringify({ version: 1, checks: { ext_00000001: good, ext_00000002: { ...rec(), version: 2 }, ext_00000003: { ...rec(), message: { text: 'x' } }, ext_00000004: { ...rec(), code: null } } }))
    expect(await createAgentChecksStore(f).read()).toEqual({ ext_00000001: good })
  })
})
