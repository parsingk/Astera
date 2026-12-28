import { describe, it, expect } from 'vitest'
import { compareVersions } from './versions'
import { compareVersions as fromCatalog } from './plugins/catalog'

describe('compareVersions', () => {
  it('orders releases, and a prerelease before its release', () => {
    expect(compareVersions('1.5.12', '1.6.0')).toBe(-1)
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1)
    expect(compareVersions('1.6.0-beta.2', '1.6.0')).toBe(-1)
    expect(compareVersions('1.6.0', '1.6.0')).toBe(0)
  })

  it('is one function: the plugin catalog hands on the same', () => {
    expect(fromCatalog).toBe(compareVersions)
  })
})
