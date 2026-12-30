// Which of the app's orchestration commands need the paired computers (several-remotes design §9): main's copy of the command
// layer has no links to them, and answered each with a 409.
import { describe, expect, it } from 'vitest'
import { mediaIsAway, needsHostComputers } from './hostComputers'
import { emptyState, type OrchState } from './state'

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

describe('mediaIsAway', () => {
  it('sends the videos and images of a Task that ran on another computer to the Host, and keeps the rest here', () => {
    const d = { id: 'd', taskId: 'here', sessionId: 's', cwd: '/p', startedAt: '2026-01-01T00:00:00Z' }
    const s = { ...emptyState(), tasks: [{ id: 'here' }, { id: 'away' }], dispatches: [d, { ...d, id: 'd2', taskId: 'away', remote: { key: 'k' } }] } as unknown as OrchState
    for (const cmd of ['tasks-media', 'tasks-media-chunk']) expect(['here', 'away', 'none'].map((id) => mediaIsAway(s, cmd, { id })), cmd).toEqual([false, true, false])
    expect(mediaIsAway(s, 'tasks-get', { id: 'away' })).toBe(false)
  })
})
