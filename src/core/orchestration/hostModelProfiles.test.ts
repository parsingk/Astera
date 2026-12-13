// Which of the app's orchestration commands go to the Host for its agents and model profiles (model profiles design 3.7,
// fix round 1): main's copy of the command layer has neither, so a picked profile was always 404 there, and a Task for an
// external agent in a Job with a default profile could not tell whether the agent is OpenCode. Every other Task and Job
// stays here, as it always did.
import { describe, it, expect } from 'vitest'
import { needsHostModelProfiles } from './hostModelProfiles'

describe('needsHostModelProfiles', () => {
  it('a Task for an external agent goes to the Host, with or without a profile, by either name', () => {
    for (const cmd of ['task-create', 'tasks-add']) {
      expect(needsHostModelProfiles(cmd, { runId: 'run_1', spec: 's', externalAgent: 'ext_0a1b2c3d' }), cmd).toBe(true)
      expect(needsHostModelProfiles(cmd, { runId: 'run_1', spec: 's', externalAgent: 'ext_0a1b2c3d', modelProfile: 'mp_0123456789ab' }), cmd).toBe(true)
    }
  })

  it('a Task naming a model profile, its own or its reviewer’s, goes to the Host whatever its worker', () => {
    expect(needsHostModelProfiles('task-create', { runId: 'run_1', spec: 's', account: 'x1', modelProfile: 'GPT OSS' })).toBe(true)
    expect(needsHostModelProfiles('tasks-add', { run: 'run_1', spec: 's', account: 'x1', reviewerModelProfile: 'mp_0123456789ab' })).toBe(true)
  })

  it('a Job naming a model profile goes to the Host, by either name', () => {
    expect(needsHostModelProfiles('run-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'x1', modelProfile: 'mp_0123456789ab' })).toBe(true)
    expect(needsHostModelProfiles('jobs-create', { objective: 'o', modelProfile: 'GPT OSS' })).toBe(true)
  })

  it('an account Task and a Job without a profile stay here, as they always did', () => {
    expect(needsHostModelProfiles('task-create', { runId: 'run_1', spec: 's', account: 'x1' })).toBe(false)
    expect(needsHostModelProfiles('task-create', { runId: 'run_1', spec: 's', account: 'x1', agentProfileId: 'ap_1', review: true })).toBe(false)
    expect(needsHostModelProfiles('tasks-add', { job: 'job_1', spec: 's', account: 'x1' })).toBe(false)
    expect(needsHostModelProfiles('run-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'x1', auto: true })).toBe(false)
    expect(needsHostModelProfiles('jobs-create', { objective: 'o' })).toBe(false)
  })

  it('other commands stay here, whatever they carry', () => {
    expect(needsHostModelProfiles('task-update', { id: 't_1', modelProfile: 'mp_0123456789ab', externalAgent: 'ext_0a1b2c3d' })).toBe(false)
    expect(needsHostModelProfiles('run-start', { run: 'run_1', modelProfile: 'mp_0123456789ab' })).toBe(false)
  })
})
