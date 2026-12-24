// Remote preview design §7.5: the chip that says whose address a remote preview tab shows.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RemotePreviewChip } from './RemotePreviewNotice'
import type { RemoteTabPart } from './WorkbenchTabs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const part = (o: Partial<RemoteTabPart> = {}): RemoteTabPart => ({ runtimeId: 'rt_1', runtimeName: 'build-box', target: 'localhost', port: 5173, forwardId: 'f1', local: 5173, ipv6: true, ...o })
const chip = (o: Partial<RemoteTabPart> = {}): string => renderToStaticMarkup(React.createElement(RemotePreviewChip, { remote: part(o) }))

describe('RemotePreviewChip', () => {
  it('is the Runtime’s name in the look a remote file tab’s chip has, and its tooltip names the remote address', () => {
    const html = chip()
    expect(html).toMatch(/^<span class="tab-server bp-remote-chip"[^>]*>build-box<\/span>$/)
    expect(html).toContain('title="preview.remote.chip{&quot;name&quot;:&quot;build-box&quot;,&quot;address&quot;:&quot;localhost:5173&quot;}"')
  })
  it('names the target as the remote has it', () => {
    expect(chip({ target: '127.0.0.2', port: 8080, local: 8080 })).toContain('&quot;address&quot;:&quot;127.0.0.2:8080&quot;')
  })
  it('shows the remote port when this computer gave the page another one, and says the port moved', () => {
    const html = chip({ local: 5174 })
    expect(html).toContain('>build-box :5173</span>')
    expect(html).toContain('title="preview.remote.moved{&quot;port&quot;:5173,&quot;local&quot;:5174}"')
  })
  it('a tab held without a forward has not moved', () => {
    const html = chip({ forwardId: null, local: null })
    expect(html).toContain('>build-box</span>')
    expect(html).toContain('preview.remote.chip{')
  })
})
