// Remote workspace screens design §2.8: the status bar on a server project names the server, how it is reached, whether
// the link is up, and while it is down when the screen was last read.
import { describe, expect, it } from 'vitest'
import { serverStatusParts } from './serverStatus'

describe('serverStatusParts', () => {
  it('down, the status says when the screen was last read', () => {
    const at = new Date(2026, 11, 21, 15, 7).getTime()
    expect(serverStatusParts({ runtimeName: 'build-box', ssh: true, link: { down: true, lastReadAt: at, hostOff: false, disconnected: false }, permission: 'full-control', branch: 'main', now: new Date(at + 60_000) })).toEqual({
      name: 'build-box',
      method: 'ssh',
      state: 'down',
      lastRead: '15:07',
      permission: 'full-control',
      branch: 'main'
    })
    expect(serverStatusParts({ runtimeName: 'b', ssh: false, link: { down: false, lastReadAt: at, hostOff: false, disconnected: false }, permission: 'read-only', branch: null, now: new Date(at) }).lastRead).toBeNull()
  })
  it('down with nothing read yet has no time to give', () => {
    expect(serverStatusParts({ runtimeName: 'b', ssh: false, link: { down: true, lastReadAt: null, hostOff: false, disconnected: false }, permission: 'read-only', branch: null, now: new Date() })).toMatchObject({ state: 'down', lastRead: null, method: 'direct' })
  })
})

// R3 gap 2: the status bar says the server's Astera is off rather than that it reconnects
describe('serverStatusParts: the server Astera off', () => {
  it('is its own state', () => {
    expect(serverStatusParts({ runtimeName: 'b', ssh: true, link: { down: true, lastReadAt: null, hostOff: true, disconnected: false }, permission: 'full-control', branch: null, now: new Date() }).state).toBe('host-off')
  })
})

// Remote status design §7.8: disconnected on purpose is neither reconnecting nor off, and gives no "last read"
describe('serverStatusParts: a disconnected Runtime', () => {
  it('is its own state, with no time', () => {
    const at = new Date(2026, 11, 25, 9, 0).getTime()
    expect(serverStatusParts({ runtimeName: 'b', ssh: true, link: { down: true, lastReadAt: at, hostOff: false, disconnected: true }, permission: 'full-control', branch: 'main', now: new Date(at) })).toMatchObject({
      state: 'disconnected',
      lastRead: null,
      branch: 'main'
    })
  })
})
