// Remote preview design §7.5, §7.6: the chip that says whose address a remote preview tab shows, and what the tab says
// over or in place of its page.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RemotePreviewChip, RemotePreviewNotice, RemotePreviewPending } from './RemotePreviewNotice'
import type { RemoteView } from '../lib/remotePreview'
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

describe('RemotePreviewNotice (§7.6)', () => {
  const noop = (): void => {}
  const notice = (view: RemoteView): string => renderToStaticMarkup(React.createElement(RemotePreviewNotice, { view, port: 5173, onReload: noop, onRetryForward: noop }))
  const buttons = (html: string): number => html.split('<button').length - 1

  it('says nothing over a page that loaded', () => {
    expect(notice(null)).toBe('')
  })
  it('connecting: the spinner and the sentence, no button', () => {
    const html = notice({ kind: 'connecting' })
    expect(html).toContain('class="bp-overlay"')
    expect(html).toContain('class="bp-spinner"')
    expect(html).toContain('preview.remote.connecting')
    expect(buttons(html)).toBe(0)
  })
  it('waiting for the port: the spinner and the port, no button', () => {
    const html = notice({ kind: 'waiting' })
    expect(html).toContain('class="bp-spinner"')
    expect(html).toContain('preview.remote.waiting{&quot;port&quot;:5173}')
    expect(buttons(html)).toBe(0)
  })
  it('nothing answers: the port and Retry, no spinner', () => {
    const html = notice({ kind: 'empty' })
    expect(html).toContain('preview.remote.empty{&quot;port&quot;:5173}')
    expect(html).not.toContain('bp-spinner')
    expect(html).toContain('>preview.error.retry</button>')
    expect(buttons(html)).toBe(1)
  })
  // Remote short resources design §5.8: the dropped notice has Retry too, which main already takes there
  it('dropped over a page: a band with the sentence as its status and Retry, never the overlay that would hide the page', () => {
    const html = notice({ kind: 'dropped', overPage: true })
    expect(html).toBe('<div class="bp-remote-band"><span role="status">preview.remote.dropped</span><button type="button">preview.error.retry</button></div>')
    expect(html).not.toContain('bp-overlay')
  })
  it('dropped with no page: the same sentence with the spinner, and Retry', () => {
    const html = notice({ kind: 'dropped', overPage: false })
    expect(html).toContain('class="bp-overlay"')
    expect(html).toContain('class="bp-spinner"')
    expect(html).toContain('preview.remote.dropped')
    expect(html).toContain('>preview.error.retry</button>')
    expect(buttons(html)).toBe(1)
  })
  it('a forward that stopped reconnecting says so, with no spinner, and has Retry', () => {
    const html = notice({ kind: 'failed', titleKey: 'preview.remote.gaveUp', retry: true })
    expect(html).toContain('<div>preview.remote.gaveUp</div>')
    expect(html).not.toContain('bp-spinner')
    expect(buttons(html)).toBe(1)
  })
  it('blocked by sshd: the title the connect screen has, the hint, and Retry', () => {
    const html = notice({ kind: 'blocked' })
    expect(html).toContain('settings.remote.connect.fail.ssh-forwarding-refused.title')
    expect(html).toContain('<div class="bp-remote-hint">preview.remote.blockedHint</div>')
    expect(buttons(html)).toBe(1)
  })
  it('a failure Retry can change has its title and the button', () => {
    const html = notice({ kind: 'failed', titleKey: 'settings.remote.connect.fail.ssh-auth.title', retry: true })
    expect(html).toContain('settings.remote.connect.fail.ssh-auth.title')
    expect(buttons(html)).toBe(1)
  })
  it('a Runtime that may not be previewed has its sentence and no button', () => {
    const html = notice({ kind: 'failed', titleKey: 'preview.remote.readOnly', retry: false })
    expect(html).toContain('preview.remote.readOnly')
    expect(buttons(html)).toBe(0)
  })

  it('Retry reloads the page for an empty port, and asks for the forward again for a blocked or failed one', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RemotePreviewNotice.tsx'), 'utf8')
    const body = src.slice(src.indexOf('export function RemotePreviewNotice'))
    const part = (from: string, to: string): string => body.slice(body.indexOf(from), body.indexOf(to, body.indexOf(from) + from.length))
    expect(part("view.kind === 'empty'", "view.kind === 'blocked'")).toContain('onClick={onReload}')
    // A dropped forward is asked for again, over a page or not: a reload would meet the same closed tunnel
    expect(part("view.kind === 'dropped' && view.overPage", 'className="bp-overlay"')).toContain('onClick={onRetryForward}')
    expect(part("{view.kind === 'dropped' && (", "view.kind === 'empty'")).toContain('onClick={onRetryForward}')
    expect(part("view.kind === 'blocked'", '{/* failed')).toContain('onClick={onRetryForward}')
    expect(body.slice(body.indexOf('{/* failed'))).toContain('onClick={onRetryForward}')
  })
})

describe('RemotePreviewPending: a remote tab that has no forward yet', () => {
  const pending = (failure?: 'read-only' | 'gone' | 'ssh-network'): string =>
    renderToStaticMarkup(React.createElement(RemotePreviewPending, { remote: part({ forwardId: null, local: null }), url: 'http://localhost:5173/admin', failure, onRetry: () => {} }))

  it('names its Runtime and its address, and has no page: no webview is drawn', () => {
    const html = pending()
    expect(html).toContain('class="tab-server bp-remote-chip"')
    expect(html).toMatch(/<input[^>]*class="bp-address"[^>]*readOnly=""[^>]*value="http:\/\/localhost:5173\/admin"/)
    expect(html).not.toContain('<webview')
    expect(html).toContain('preview.remote.connecting')
  })
  it('says why main refused it: no button when the Runtime may not be previewed, Retry when the ask itself failed', () => {
    expect(pending('read-only')).toContain('preview.remote.readOnly')
    expect(pending('read-only')).not.toContain('<button')
    expect(pending('gone')).toContain('preview.remote.gone')
    expect(pending('ssh-network')).toContain('settings.remote.connect.fail.ssh-network.title')
    expect(pending('ssh-network')).toContain('<button')
  })
})
