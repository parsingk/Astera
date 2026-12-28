// Remote workspace screens design §2.8: a dropped link says so over the workspace and offers one reconnect.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ServerLinkBanner } from './ServerLinkBanner'
import { linkFailureOf } from '../../../core/remote/linkFailures'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

describe('ServerLinkBanner', () => {
  it('names the server, says the screen is the last read and edits wait, and offers to reconnect now', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'build-box', onReconnect: () => {} }))
    expect(html).toContain('role="status"')
    expect(html).toContain('workspace.server.link.lost{&quot;name&quot;:&quot;build-box&quot;}')
    expect(html).toContain('workspace.server.link.stale')
    expect(html).toMatch(/<button[^>]*>workspace\.server\.link\.reconnect<\/button>/)
    expect(html).not.toContain('turnOn')
  })
  // Remote verification (V4): what to do about it, in the words Settings › Remote has for it, and no "reconnecting"
  it('says that another computer answered rather than that it reconnects', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'build-box', onReconnect: () => {}, refused: { title: 'settings.remote.link.identityChanged' } }))
    expect(html).toContain('settings.remote.link.identityChanged')
    expect(html).not.toContain('workspace.server.link.lost')
    expect(html).not.toContain('workspace.server.link.stale')
    expect(html).toMatch(/<button[^>]*>workspace\.server\.link\.reconnect<\/button>/)
  })
  it('says what to do about a login that ssh refused on the second line', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'build-box', onReconnect: () => {}, refused: linkFailureOf('RUNTIME_AUTH_FAILED', 'ssh-auth')! }))
    expect(html).toContain('settings.remote.connect.fail.ssh-auth.title')
    expect(html).toMatch(/server-link-stale">settings\.remote\.connect\.fail\.ssh-auth\.body</)
  })
  // R3 gap 2: the server's Astera is off; a person with full control over SSH can turn it on, anyone else is told how
  it('says the server Astera is off and offers to turn it on', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'build-box', onReconnect: () => {}, hostOff: true, canTurnOn: true, onTurnOn: () => {} }))
    expect(html).toContain('workspace.server.link.hostOff{&quot;name&quot;:&quot;build-box&quot;}')
    expect(html).not.toContain('workspace.server.link.lost')
    expect(html).toMatch(/<button[^>]*>workspace\.server\.link\.turnOn<\/button>/)
    expect(html).not.toContain('workspace.server.link.hostOffHelp')
  })
  it('while it turns on, says so and cannot be pressed again', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'b', onReconnect: () => {}, hostOff: true, canTurnOn: true, turningOn: true, onTurnOn: () => {} }))
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>workspace\.server\.link\.turningOn<\/button>/)
  })
  it('without the right to turn it on, says what to run there', () => {
    const html = renderToStaticMarkup(React.createElement(ServerLinkBanner, { name: 'b', onReconnect: () => {}, hostOff: true, canTurnOn: false }))
    expect(html).toContain('workspace.server.link.hostOffHelp')
    expect(html).not.toContain('workspace.server.link.turnOn')
  })
})

// Remote status design §7.8: the workspace's band for a Runtime this computer disconnected from
describe('ServerLinkBanner: a disconnected Runtime', () => {
  it('says so by name with one button, 다시 연결, and offers neither a ping nor a turn-on', () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerLinkBanner, { name: 'build-box', onReconnect: () => {}, disconnected: true, hostOff: true, canTurnOn: true, onTurnOn: () => {} })
    )
    expect(html).toContain('settings.remote.now.disconnected.band{&quot;name&quot;:&quot;build-box&quot;}')
    expect([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])).toEqual(['settings.remote.now.reconnect'])
    expect(html).not.toContain('workspace.server.link.')
  })
})
