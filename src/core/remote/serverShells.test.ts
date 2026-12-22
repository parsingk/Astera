import { describe, expect, it } from 'vitest'
import { shellOwnerOf } from './serverShells'

describe('shellOwnerOf', () => {
  it('names the opener of a shell only', () => {
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: 'c1' } })).toBe('c1')
    expect(shellOwnerOf({ kind: 'session', restore: { owner: 'c1' } })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: {} })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: 7 } })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: '' } })).toBeNull()
    expect(shellOwnerOf(null)).toBeNull()
    expect(shellOwnerOf(undefined)).toBeNull()
  })
})
