// PE-D part 1: which installed copy may be kept as the previous version (spec §5.2 "the previous verified, compatible,
// non-revoked version"), and (Task 5) the watch that passes a copy after its steady run.
import { describe, it, expect } from 'vitest'
import { isVerifiedCopy } from './activation'
import type { PluginRecord } from './registry'

const record = (over: Partial<PluginRecord> = {}): PluginRecord => ({
  id: 'p',
  version: '1.0.0',
  folder: 'p',
  enabled: true,
  granted: [],
  installedAt: 1,
  source: { kind: 'folder', path: '/p' },
  ...over
})
const ok = { failed: false, incompatible: null, revoked: null }

describe('isVerifiedCopy', () => {
  it('a copy is verified when it is not checking, not failed, runs here and is not revoked', () => {
    expect(isVerifiedCopy(record(), ok)).toBe(true)
  })

  it('a copy under its check is not', () => {
    expect(isVerifiedCopy(record({ activation: { state: 'checking', since: 1, operationId: 'o' } }), ok)).toBe(false)
  })

  it('a failed copy is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, failed: true })).toBe(false)
  })

  it('a copy this Astera does not run is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, incompatible: 'the plugin needs Astera >=9.0.0' })).toBe(false)
  })

  it('a revoked copy is not', () => {
    expect(isVerifiedCopy(record(), { ...ok, revoked: 'compromised' })).toBe(false)
  })
})
