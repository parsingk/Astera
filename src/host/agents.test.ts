// The Host's agents with their own defaults (universal agents Task 6): the program lookup that runs nothing, and the
// probe's folder, made empty and removed. The command layer's cases are in command.test.ts with every part replaced.
import { describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { createHostAgents } from './agents'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import type { ProcFactory } from '../core/sessions/proc'
import type { probeReviewer } from '../core/acp/probe'

const spawn: ProcFactory = () => {
  throw new Error('nothing is spawned here')
}
const version = vi.fn(async () => ({ version: '1.0.0', min: null, refusal: null }))

const hostAgents = (registrations: ExternalReviewer[], probe?: typeof probeReviewer) =>
  createHostAgents({
    registrations: async () => registrations,
    platform: process.platform,
    env: () => ({ ...process.env }),
    spawn,
    clientVersion: 'test',
    version,
    ...(probe ? { probe } : {})
  })

const doctor = (a: ReturnType<typeof hostAgents>, args: Record<string, unknown>) =>
  a.command({ cmd: 'agents-doctor', args, accounts: async () => [] })

describe('createHostAgents, with its own lookup and folder', () => {
  it('finds a program that is there and not one that is not, without running either', async () => {
    version.mockClear()
    const here: ExternalReviewer = { id: 'ext_0000000a', name: 'Here', command: process.execPath, args: ['--acp'] }
    const gone: ExternalReviewer = { id: 'ext_0000000b', name: 'Gone', command: 'astera-no-such-program-3f9c', args: ['--acp'] }
    const a = hostAgents([here, gone])
    const found = await doctor(a, { agent: 'ext_0000000a' })
    expect(found.body).toMatchObject({ agentId: 'custom.ext_0000000a', checks: [{ registrationId: 'ext_0000000a', installed: true }] })
    const missing = await doctor(a, { agent: 'ext_0000000b' })
    expect(missing.body).toMatchObject({ agentId: 'custom.ext_0000000b', checks: [{ registrationId: 'ext_0000000b', installed: false }] })
    expect((missing.body as { checks: { refusal: string }[] }).checks[0].refusal).toMatch(/NOT_INSTALLED/)
    // Only the one that is there is asked
    expect(version).toHaveBeenCalledTimes(1)
  })

  it('probes in an empty folder of its own and removes it after', async () => {
    const seen: string[] = []
    const probe = vi.fn(async (p: Parameters<typeof probeReviewer>[0]) => {
      seen.push(p.cwd)
      expect(existsSync(p.cwd)).toBe(true)
      expect(readdirSync(p.cwd)).toEqual([])
      return { ok: false as const, kind: 'protocol' as const, message: 'no session' }
    })
    const a = hostAgents([{ id: 'ext_0000000a', name: 'Here', command: process.execPath, args: ['--acp'] }], probe as unknown as typeof probeReviewer)
    const r = await doctor(a, { agent: 'ext_0000000a', probe: true })
    expect(r.status).toBe(200)
    expect((r.body as { checks: { probe: { ok: boolean; code?: string } }[] }).checks[0].probe).toMatchObject({ ok: false, message: 'no session' })
    expect((r.body as { checks: { probe: { code?: string } }[] }).checks[0].probe.code).toEqual(expect.any(String))
    expect(seen).toHaveLength(1)
    expect(existsSync(seen[0])).toBe(false)
  })
})
