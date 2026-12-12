import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentUsageFile, readAgentUsage, recordAgentUsage } from './usageFile'
import type { AgentUsageRecord } from './usage'

const REC: AgentUsageRecord = { buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' } }, checkedAt: '2026-12-11T03:00:00.000Z' }
const dirs: string[] = []
const profile = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('agent usage file', () => {
  it('records two registrations at once and reads both back', async () => {
    const p = profile()
    await Promise.all([recordAgentUsage(p, 'ext_0a1b2c3d', REC), recordAgentUsage(p, 'ext_0a1b2c3e', { ...REC, checkedAt: '2026-12-11T03:01:00.000Z' })])
    expect(await readAgentUsage(p)).toEqual({ ext_0a1b2c3d: REC, ext_0a1b2c3e: { ...REC, checkedAt: '2026-12-11T03:01:00.000Z' } })
  })
  it('a damaged file reads as empty and the next record replaces it', async () => {
    const p = profile()
    fs.mkdirSync(path.dirname(agentUsageFile(p)), { recursive: true })
    fs.writeFileSync(agentUsageFile(p), '{ not json')
    expect(await readAgentUsage(p)).toEqual({})
    await recordAgentUsage(p, 'ext_0a1b2c3d', REC)
    expect(await readAgentUsage(p)).toEqual({ ext_0a1b2c3d: REC })
  })
  it('a missing file reads as empty', async () => {
    expect(await readAgentUsage(profile())).toEqual({})
  })
})
