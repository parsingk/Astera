import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { registerAgentScheduleAfterStart } from './agentSchedule'
import type { ScheduleConfig } from '../../../core/types'

const schedule = { rule: { kind: 'interval', minutes: 30 }, command: 'go on' } as unknown as ScheduleConfig
const run = (over: object) => {
  const register = vi.fn(async () => true)
  const warn = vi.fn()
  const done = registerAgentScheduleAfterStart({ id: 'agt_1', kind: 'terminal', schedOn: true, schedule, register, warn, ...over } as never)
  return { register, warn, done }
}

describe('registerAgentScheduleAfterStart', () => {
  it('does nothing when the box is not ticked or no valid schedule is held', async () => {
    for (const over of [{ schedOn: false }, { schedule: null }]) {
      const r = run(over)
      await r.done
      expect(r.register).not.toHaveBeenCalled()
      expect(r.warn).not.toHaveBeenCalled()
    }
  })
  it('ticked: one call with the id, the schedule and the kind, no warning on true', async () => {
    const r = run({ kind: 'chat', id: 'acp_1' })
    await r.done
    expect(r.register).toHaveBeenCalledTimes(1)
    expect(r.register).toHaveBeenCalledWith('acp_1', schedule, 'chat')
    expect(r.warn).not.toHaveBeenCalled()
  })
  it('false and a throw each warn once with the key', async () => {
    for (const register of [vi.fn(async () => false), vi.fn(async () => { throw new Error('x') })]) {
      const warn = vi.fn()
      await registerAgentScheduleAfterStart({ id: 'agt_1', kind: 'terminal', schedOn: true, schedule, register, warn })
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith('session.new.schedRegisterFailed')
    }
  })
})

// The forms call it with the dialog's toast; App seeds the banner of every restored agent tab
describe('wiring', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const dialog = readFileSync(path.join(here, '../components/NewSessionDialog.tsx'), 'utf8')
  const app = readFileSync(path.join(here, '../App.tsx'), 'utf8')
  it('both agent forms use the helper with an error toast', () => {
    expect(dialog.match(/await registerAgentScheduleAfterStart\(/g)).toHaveLength(2)
    expect(dialog.match(/warn: \(k\) => toast\.error\(t\(k\)\)/g)).toHaveLength(2)
    expect(dialog).not.toContain('registerAgent(row.id, sched')
  })
  it('after a reload App seeds the schedule banner of the restored agent terminal and chat tabs', () => {
    expect(app).toContain('for (const a of acp) seedSchedState(a.id)')
    // Task 3 (release step 9): the same loop asks for the terminal's limit banner too
    expect(app).toMatch(/for \(const a of agents\) \{\s*seedSchedState\(a\.sessionId\)\s*seedRollState\(a\.sessionId\)/)
  })
})
