// Which of the app's orchestration commands need the paired computers (several-remotes design §9): main's copy of the command
// layer has no links to them, and answered each with a 409.
import { describe, expect, it } from 'vitest'
import { needsHostComputers } from './hostComputers'

describe('needsHostComputers', () => {
  it('sends what reads or chooses computers to the Host, and a Task started over on one', () => {
    for (const cmd of ['computers-list', 'jobs-computers', 'tasks-move']) expect(needsHostComputers(cmd, {}), cmd).toBe(true)
  })

  it('sends a Job made with computers and a Task placed on one there, and keeps the rest here', () => {
    for (const cmd of ['run-create', 'jobs-create']) {
      expect(needsHostComputers(cmd, { computers: 'here,build-box' }), cmd).toBe(true)
      expect(needsHostComputers(cmd, { objective: 'o' }), cmd).toBe(false)
    }
    expect(needsHostComputers('task-create', { on: 'build-box' })).toBe(true)
    expect(needsHostComputers('task-create', { runId: 'run_1' })).toBe(false)
    expect(needsHostComputers('run-start', { run: 'run_1' })).toBe(false)
  })
})
