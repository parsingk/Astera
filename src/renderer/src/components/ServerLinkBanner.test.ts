// Remote workspace screens design §2.8: a dropped link says so over the workspace and offers one reconnect.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ServerLinkBanner } from './ServerLinkBanner'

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
  })
})
