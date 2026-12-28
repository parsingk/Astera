// Remote workspace screens design §2.8: the status bar on a server project names the server, how it is reached, whether
// the link is up, and while it is down when the screen was last read.
import { describe, expect, it } from 'vitest'
import { serverDotClass, serverStatusParts } from './serverStatus'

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

// Remote verification (V4): another computer at its address is not a link that comes back by itself
describe('serverStatusParts: a Runtime that is refused', () => {
  it('is its own state, with when the screen was last read', () => {
    const at = new Date(2026, 11, 27, 19, 4).getTime()
    expect(serverStatusParts({ runtimeName: 'b', ssh: true, link: { down: true, lastReadAt: at, hostOff: false, disconnected: false, refused: { title: 'settings.remote.link.identityChanged' } }, permission: 'full-control', branch: null, now: new Date(at) })).toMatchObject({ state: 'refused', lastRead: '19:04' })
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

// Remote status design §7.12: a disk or a memory nearly gone is one more item after the link state, and a red dot
describe('serverStatusParts: a warning', () => {
  const up = { down: false, lastReadAt: null, hostOff: false, disconnected: false }
  const base = { runtimeName: 'build-box', ssh: true, permission: 'full-control' as const, branch: 'main', now: new Date() }
  const six = { name: 'build-box', method: 'ssh', state: 'up', lastRead: null, permission: 'full-control', branch: 'main' }
  it('with one, the parts end with it', () => {
    expect(serverStatusParts({ ...base, link: up, warning: { key: 'settings.remote.now.bar.disk', free: '3.0' } })).toEqual({
      ...six,
      warning: { key: 'settings.remote.now.bar.disk', free: '3.0' }
    })
  })
  it('without one, or with none found, the parts are as they were', () => {
    expect(serverStatusParts({ ...base, link: up })).toEqual(six)
    expect(serverStatusParts({ ...base, link: up, warning: null })).toEqual(six)
  })
  it('a link that is not up says nothing of what was read before it dropped', () => {
    const warning = { key: 'settings.remote.now.bar.memory' as const, free: '0.4' }
    expect(serverStatusParts({ ...base, link: { ...up, down: true }, warning })).not.toHaveProperty('warning')
    expect(serverStatusParts({ ...base, link: { ...up, down: true, hostOff: true }, warning })).not.toHaveProperty('warning')
    expect(serverStatusParts({ ...base, link: { ...up, down: true, disconnected: true }, warning })).not.toHaveProperty('warning')
  })
})

describe('serverDotClass', () => {
  const parts = (state: 'up' | 'down' | 'host-off' | 'disconnected') => ({ name: 'b', method: 'ssh' as const, state, lastRead: null, permission: 'full-control' as const, branch: null })
  it('green while up, red while down or off, grey when disconnected on purpose', () => {
    expect(serverDotClass(parts('up'))).toBe('server-dot is-up')
    expect(serverDotClass(parts('down'))).toBe('server-dot is-down')
    expect(serverDotClass(parts('host-off'))).toBe('server-dot is-down')
    expect(serverDotClass(parts('disconnected'))).toBe('server-dot')
  })
  it('the danger colour while a warning stands', () => {
    expect(serverDotClass({ ...parts('up'), warning: { key: 'settings.remote.now.bar.disk', free: '3.0' } })).toBe('server-dot is-danger')
  })
})
