import { describe, expect, it } from 'vitest'
import { grantOf, savedGrant } from './phoneGrant'

describe('what a phone was allowed (Mobile M1 design §8)', () => {
  it('is the actions switched on, at least one project, and names only', () => {
    expect(grantOf({ actions: ['reply', 'control', 'reply'], projects: ['p1', 'p2', 'p1'], namesOnly: false })).toEqual({ actions: ['reply', 'control'], projects: ['p1', 'p2'], namesOnly: false })
    expect(grantOf({ projects: ['p1'] })).toEqual({ actions: [], projects: ['p1'], namesOnly: false })
  })
  it.each([
    ['nothing', undefined],
    ['no project', { actions: [], projects: [] }],
    ['projects that are no list', { projects: 'p1' }],
    ['a project that is no name', { projects: ['p1', 7] }],
    ['an empty project', { projects: [''] }],
    ['an action nobody knows', { actions: ['shell'], projects: ['p1'] }],
    ['names only that is no yes or no', { projects: ['p1'], namesOnly: 'yes' }]
  ])('refuses %s', (_what, v) => {
    expect(grantOf(v)).toEqual({ error: expect.any(String) })
  })
  it('read back from the file, leaves out an action this version does not know, and is null when it is no grant', () => {
    expect(savedGrant({ actions: ['reply', 'print'], projects: ['p1'], namesOnly: true })).toEqual({ actions: ['reply'], projects: ['p1'], namesOnly: true })
    expect(savedGrant({ actions: ['reply'] })).toBeNull()
  })
})
