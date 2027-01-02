import { describe, expect, it } from 'vitest'
import { CATALOGS } from '../../../core/i18n'
import type { JobTask } from '../../../core/types'
import { noListText, workingOn } from './changesView'

const t = ((key: string, p?: object) => (p ? `${key} ${JSON.stringify(p)}` : key)) as never
const task = (o: Partial<JobTask>): JobTask => ({ id: 't', title: 't', status: 'dispatched', openGates: 0, ...o })

describe('why there is no git list', () => {
  it('of work still under way on another computer: it can be seen when that ends', () => {
    expect(noListText('not-recorded', 'build-box', t)).toBe('jobs.changes.away {"computer":"build-box"}')
    expect(CATALOGS.ko.messages['jobs.changes.away']).toBe('{computer}에서 작업이 끝나면 볼 수 있습니다.')
  })
  it('of anything else: never recorded, or git could not say', () => {
    expect(noListText('not-recorded', undefined, t)).toBe('jobs.changes.notRecorded')
    expect(noListText('git-failed', 'build-box', t)).toBe('jobs.changes.gitFailed')
    expect(noListText(undefined, undefined, t)).toBe('jobs.changes.gitFailed')
  })
})

describe('workingOn', () => {
  const there = { computer: { name: 'build-box', runtimeId: 'rt' } }
  it('the computer the chosen Task is under way on', () => {
    expect(workingOn([task(there)], 't')).toBe('build-box')
    expect(workingOn([task({ ...there, status: 'completed' })], 't')).toBeUndefined()
    // This one, in a Job that has others
    expect(workingOn([task({ computer: {} })], 't')).toBeUndefined()
    expect(workingOn([task({})], 't')).toBeUndefined()
  })
  it('with none chosen, of a Run where every Task that began is there', () => {
    expect(workingOn([task({ status: 'pending' }), task({ ...there, id: 'u' })], null)).toBe('build-box')
    expect(workingOn([task({ status: 'completed' }), task({ ...there, id: 'u' })], null)).toBeUndefined()
  })
})
