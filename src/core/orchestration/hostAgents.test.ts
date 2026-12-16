// Which of the app's orchestration commands need the Host's agents (universal agents Task 18): main's copy of the command
// layer has none, so the New Task form's reviewer list and a Task made with its own reviewer answered 409 from the app
// while the same commands through the Host work.
import { describe, it, expect } from 'vitest'
import { needsHostAgents } from './hostAgents'

describe('needsHostAgents', () => {
  it('who may review goes to the Host', () => {
    expect(needsHostAgents('agents-eligible', { run: 'run_1', role: 'reviewer' })).toBe(true)
  })

  it('a Task made with its own reviewer goes to the Host; one without stays here, as it always did', () => {
    expect(needsHostAgents('task-create', { runId: 'run_1', spec: 's', reviewer: 'ext_0a1b2c3d' })).toBe(true)
    expect(needsHostAgents('task-create', { runId: 'run_1', spec: 's' })).toBe(false)
    expect(needsHostAgents('task-update', { id: 't_1', reviewer: 'x' })).toBe(false)
  })
})
