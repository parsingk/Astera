// PE-D part 2a: one desktop notification when a revocation turns a plugin off, as main reads the plugin list.
import { describe, it, expect } from 'vitest'
import { createRevokedWatch } from './revokedWatch'

const list = (...plugins: Record<string, unknown>[]) => ({ plugins })
const jira = (o: Record<string, unknown> = {}) => ({ id: '@acme/jira', displayName: 'Jira', version: '1.2.0', enabled: true, ...o })

describe('createRevokedWatch', () => {
  it('notifies a plugin turned off by a revocation once, and nothing at the first read', () => {
    const told: { id: string; name: string; version: string }[] = []
    const w = createRevokedWatch({ notify: (p) => void told.push(p) })
    w.seen(list(jira()))
    expect(told).toEqual([])
    w.seen(list(jira({ enabled: false, revoked: 'leaks a token' })))
    expect(told).toEqual([{ id: '@acme/jira', name: 'Jira', version: '1.2.0' }])
    w.seen(list(jira({ enabled: false, revoked: 'leaks a token' })))
    expect(told).toHaveLength(1)
  })

  it('stays quiet for a plugin already off and revoked at the first read, and for one turned off by hand', () => {
    const told: unknown[] = []
    const w = createRevokedWatch({ notify: (p) => void told.push(p) })
    w.seen(list(jira({ enabled: false, revoked: 'old' }), { id: 'b', version: '1.0.0', enabled: true }))
    w.seen(list(jira({ enabled: false, revoked: 'old' }), { id: 'b', version: '1.0.0', enabled: false }))
    expect(told).toEqual([])
  })

  it('names a plugin by its id when it has no display name, and reads a malformed answer as nothing', () => {
    const told: { name: string }[] = []
    const w = createRevokedWatch({ notify: (p) => void told.push(p) })
    w.seen(null)
    w.seen(list({ id: 'b', version: '1.0.0', enabled: true }))
    w.seen(list({ id: 'b', version: '1.0.0', enabled: false, revoked: 'bad' }))
    expect(told).toEqual([{ id: 'b', name: 'b', version: '1.0.0' }])
  })
})
