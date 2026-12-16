import { describe, it, expect } from 'vitest'
import { sessionOfOwner } from './owners'

const rig = (acp: Parameters<typeof sessionOfOwner>[1]['acp'] = () => null) => ({
  registry: { metaOf: (id: string) => (id === 'p1' ? ({ kind: 'session', id: 'ses_1' } as never) : null) },
  procs: { list: () => [{ id: 'c1', meta: { kind: 'chat', id: 'chat_1' } }] as never },
  acp
})

describe('sessionOfOwner', () => {
  it('names a pty or proc owner by its meta, as before', () => {
    expect(sessionOfOwner('p1', rig())).toBe('ses_1')
    expect(sessionOfOwner('c1', rig())).toBe('chat_1')
    expect(sessionOfOwner('nope', rig())).toBeUndefined()
  })

  it('names an acp_ owner by itself while the manager holds it', () => {
    const live = rig(() => ({ has: (id: string) => id === 'acp_000000000001' }))
    expect(sessionOfOwner('acp_000000000001', live)).toBe('acp_000000000001')
    expect(sessionOfOwner('acp_000000000002', live)).toBeUndefined()
    expect(sessionOfOwner('acp_000000000001', rig(() => null))).toBeUndefined()
  })
})
