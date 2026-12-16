import { describe, it, expect } from 'vitest'
import { agentUsageStoreOf, agentUsageView, agyQuotaOf, usageWriteDue, type AgentUsageRecord } from './usage'

const REC: AgentUsageRecord = { buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' } }, checkedAt: '2026-12-11T03:00:00.000Z' }

describe('agent usage', () => {
  it('agyQuotaOf keeps every bucket with its fraction and reset time', () => {
    expect(agyQuotaOf({ quota: { 'gemini-weekly': { remaining_fraction: 0.86, reset_time: '2026-12-17T01:34:40Z' }, 'gemini-daily': { remaining_fraction: 1, reset_time: '2026-12-12T00:00:00Z' } } }))
      .toEqual({ 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' }, 'gemini-daily': { remainingFraction: 1, resetTime: '2026-12-12T00:00:00Z' } })
  })
  it('a status with no quota, or buckets without both values, gives null and never 0', () => {
    for (const j of [{}, { quota: {} }, { quota: { w: { remaining_fraction: 0.5 } } }, { quota: { w: { reset_time: '2026-12-17T01:34:40Z' } } }, { quota: { w: { remaining_fraction: 1.5, reset_time: 'x' } } }, null])
      expect(agyQuotaOf(j)).toBeNull()
  })
  it('long names are dropped and at most 8 buckets are kept', () => {
    const quota: Record<string, unknown> = { ['n'.repeat(65)]: { remaining_fraction: 1, reset_time: '2026-12-17T01:34:40Z' } }
    for (let i = 0; i < 10; i++) quota[`b${i}`] = { remaining_fraction: 0.5, reset_time: '2026-12-17T01:34:40Z' }
    const got = agyQuotaOf({ quota })
    expect(Object.keys(got ?? {})).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'])
  })
  it('a bucket whose reset time has passed shows as reset with no fraction', () => {
    expect(agentUsageView(REC, Date.parse('2026-12-11T03:05:00Z'))).toEqual({ checkedAt: REC.checkedAt, buckets: [{ name: 'gemini-weekly', reset: false, remainingPercent: 86, resetTime: '2026-12-17T01:34:40Z' }] })
    expect(agentUsageView(REC, Date.parse('2026-12-17T01:34:40Z'))).toEqual({ checkedAt: REC.checkedAt, buckets: [{ name: 'gemini-weekly', reset: true }] })
    expect(agentUsageView(undefined, 0)).toBeNull()
  })
  it('agentUsageStoreOf keeps valid records of ext ids only', () => {
    expect(agentUsageStoreOf({ ext_0a1b2c3d: REC, nope: REC, ext_0a1b2c3e: { buckets: {}, checkedAt: 'x' } })).toEqual({ ext_0a1b2c3d: REC })
    expect(agentUsageStoreOf(null)).toEqual({})
  })
  it('usageWriteDue on a change or a minute after the last write', () => {
    const t = Date.parse(REC.checkedAt)
    expect(usageWriteDue(undefined, REC.buckets, t)).toBe(true)
    expect(usageWriteDue(REC, REC.buckets, t + 59_999)).toBe(false)
    expect(usageWriteDue(REC, REC.buckets, t + 60_000)).toBe(true)
    expect(usageWriteDue(REC, { 'gemini-weekly': { remainingFraction: 0.85, resetTime: '2026-12-17T01:34:40Z' } }, t + 1)).toBe(true)
  })
})
