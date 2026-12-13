import { describe, it, expect } from 'vitest'
import { agentSecretEntries } from './agentEntries'
import { agentEntryId } from './types'

describe('agentSecretEntries', () => {
  it('lists one entry per registration that holds a secret, never a value', () => {
    expect(
      agentSecretEntries([
        { id: 'ext_0000000a', name: 'My Agent', command: 'C:\\a.exe', args: [], env: [{ name: 'K', secret: true }, { name: 'P', secret: false, value: 'v' }] },
        { id: 'ext_0000000b', name: 'B', command: 'C:\\b.exe', args: [] }
      ])
    ).toEqual([{ kind: 'agent-secret', id: 'agent:ext_0000000a', registrationId: 'ext_0000000a', agentName: 'My Agent', envNames: ['K'] }])
  })
  it('names an entry agent:<ext id>', () => {
    expect(agentEntryId('ext_0000000a')).toBe('agent:ext_0000000a')
  })
})
