import { describe, it, expect } from 'vitest'
import { sanitizeForController } from './sanitize'
import { emptyState } from '../orchestration/state'

describe('sanitizeForController (remote runtime design §3.6, D10.2)', () => {
  it('drops every check output body and keeps its length, leaving the rest of the state as it was', () => {
    const s = { ...emptyState(), tasks: [{ id: 't1', checks: [{ configId: 'c', name: 'test', status: 'failed', outputTail: 'boom'.repeat(10), diagnostics: [{ message: 'a > b', detail: 'expected 1', severity: 'error' }] }] }] } as never
    const out = sanitizeForController(s) as unknown as { tasks: Array<{ checks: Array<Record<string, unknown>> }> }
    expect(out.tasks[0].checks[0]).toEqual({ configId: 'c', name: 'test', status: 'failed', outputTailLength: 40, diagnostics: [{ message: 'a > b', severity: 'error' }] })
    expect((s as { tasks: Array<{ checks: Array<{ outputTail?: string }> }> }).tasks[0].checks[0].outputTail).toBe('boom'.repeat(10))
  })
  // Remote governance ruling R7-3: one controller is not shown another's pairing
  it("drops a Job's createdBy and pausedBy, and leaves the Host's own state as it was", () => {
    const job = {
      id: 'job_1',
      paused: true,
      createdBy: { kind: 'controller', clientId: 'cli_1', name: 'laptop' },
      pausedBy: { reason: 'controller-revoked', clientId: 'cli_1', name: 'laptop', at: 'T' }
    }
    // Ruling R18-1: a Job made here records { here: true }, which is not shown either
    const s = { ...emptyState(), jobs: [job, { id: 'job_2' }, { id: 'job_3', createdBy: { here: true } }] } as never
    const out = sanitizeForController(s) as unknown as { jobs: Array<Record<string, unknown>> }
    expect(out.jobs).toEqual([{ id: 'job_1', paused: true }, { id: 'job_2' }, { id: 'job_3' }])
    expect((s as { jobs: Array<Record<string, unknown>> }).jobs[0].createdBy).toEqual(job.createdBy)
  })
  // Several-remotes design §7: nor whose work it carries out, nor what it still owes other remotes
  it('says that a Job was handed over and not by whom, and neither list of orders', () => {
    const placed = { key: 'plc_1', from: 'laptop', base: 'b1' }
    const s = { ...emptyState(), jobs: [{ id: 'job_1', placed }], placements: [{ key: 'plc_1', at: 'T' }], owedStops: [{ runtimeId: 'rt_2', key: 'plc_2', at: 'T' }] } as never
    const out = sanitizeForController(s) as unknown as Record<string, unknown>
    expect(out.jobs).toEqual([{ id: 'job_1', placed: { key: '', from: '', base: 'b1' } }])
    expect(out).not.toHaveProperty('placements')
    expect(out).not.toHaveProperty('owedStops')
  })
  it('drops the check output another remote sent, as it does its own', () => {
    const remote = { key: 'plc_1', computer: 'build-box', result: { head: 'h', checks: [{ name: 'test', status: 'failed', outputTail: 'boom', diagnostics: [{ message: 'a > b', detail: 'expected 1' }] }] } }
    const s = { ...emptyState(), dispatches: [{ id: 'd1', remote }, { id: 'd2' }] } as never
    const out = sanitizeForController(s) as unknown as { dispatches: unknown[] }
    expect(out.dispatches).toEqual([{ id: 'd1', remote: { ...remote, key: '', result: { head: 'h', checks: [{ name: 'test', status: 'failed', diagnostics: [{ message: 'a > b' }] }] } } }, { id: 'd2' }])
  })
  // Whoever has the key may stop and answer that work there: it is between the two computers (several-remotes design §7)
  it('does not say by which key this computer’s work goes on another', () => {
    const s = { ...emptyState(), dispatches: [{ id: 'd1', remote: { key: 'plc_1', computer: 'build-box', phase: 'placed' } }] } as never
    expect((sanitizeForController(s) as unknown as { dispatches: unknown[] }).dispatches).toEqual([{ id: 'd1', remote: { key: '', computer: 'build-box', phase: 'placed' } }])
    expect((s as { dispatches: { remote: { key: string } }[] }).dispatches[0].remote.key).toBe('plc_1')
  })
  it('leaves a task with no checks untouched', () => {
    const s = { ...emptyState(), tasks: [{ id: 't1' }] } as never
    expect(sanitizeForController(s)).toEqual(s)
  })
  it("a controller's state carries no report", () => {
    const run = { id: 'run_1', jobId: 'job_1', report: { version: 1 } }
    const s = { ...emptyState(), runs: [run, { id: 'run_2', jobId: 'job_1' }] } as never
    const out = sanitizeForController(s) as unknown as { runs: Array<Record<string, unknown>> }
    expect(out.runs).toEqual([{ id: 'run_1', jobId: 'job_1' }, { id: 'run_2', jobId: 'job_1' }])
    expect((s as { runs: Array<Record<string, unknown>> }).runs[0].report).toEqual({ version: 1 })
  })
})
