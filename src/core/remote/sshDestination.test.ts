// The SSH destination rules the CLI and the app's connect card share (managed SSH design §1, remote workspace screens
// design §1.3): what ssh would refuse or read as an option, and the host a destination names.
import { describe, it, expect } from 'vitest'
import { destinationError, destinationHost } from './sshDestination'

describe('destinationHost', () => {
  it.each([
    ['build-box', 'build-box'],
    ['dev@build-box', 'build-box'],
    ['ssh://dev@build-box:2222', 'build-box'],
    ['ssh://build-box', 'build-box'],
    ['ssh://dev@[::1]:2222', '::1'],
    ['  dev@box.lan  ', 'box.lan'],
    ['a@b@c', 'c']
  ])('%s → %s', (d, host) => expect(destinationHost(d)).toBe(host))
})

describe('destinationError', () => {
  it('is the rule ssh routes use', () => {
    expect(destinationError('')).toMatch(/empty/)
    expect(destinationError('-oProxyCommand=x')).toMatch(/starts with "-"/)
    expect(destinationError('a b')).toMatch(/space or a control character/)
    expect(destinationError('dev@box')).toBeNull()
  })
})
