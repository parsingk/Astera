// Settings › Remote's connect card (remote workspace screens design §1.3, artboards 1 to 4), rendered as markup with the
// catalog keys standing in for the words.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RuntimeConnectView } from './RuntimeConnectCard'
import type { ConnectForm, ConnectStep, FailureKind } from '../lib/runtimeConnect'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'en',
    t: (key: string, params?: unknown) => (params === undefined ? key : `${key}${JSON.stringify(params)}`),
    tm: (m: { key: string } | null) => (m === null ? null : m.key)
  })
}))

const FORM: ConnectForm = { method: 'ssh', destination: '', name: '', fullControl: false, remoteCommand: '', pairing: '' }
const FPS = [
  { type: 'ssh-ed25519', fingerprint: 'SHA256:a' },
  { type: 'ecdsa-sha2-nistp256', fingerprint: 'SHA256:b' }
]
const NOOPS = {
  onForm: () => {},
  onConnect: () => {},
  onChoose: () => {},
  onUseKey: () => {},
  onReviewKey: () => {},
  onStart: () => {},
  onCancel: () => {},
  onRetry: () => {},
  onClose: () => {},
  onCopy: () => {},
  onOpenDocs: () => {}
}
const html = (step: ConnectStep, form: ConnectForm = FORM): string => renderToStaticMarkup(React.createElement(RuntimeConnectView, { form, step, ...NOOPS }))

describe('RuntimeConnectView', () => {
  it('the form offers SSH first, read-only chosen, the location under 고급 and the no-port line', () => {
    const h = html({ kind: 'form' })
    expect(h.indexOf('settings.remote.connect.method.ssh')).toBeLessThan(h.indexOf('settings.remote.connect.method.pair'))
    expect(h).toMatch(/value="read-only"[^>]*checked|checked[^>]*value="read-only"/)
    expect(h).toContain('settings.remote.connect.noPort')
    expect(h).toContain('<details')
  })
  it('the name field shows the destination host as its placeholder', () => {
    expect(html({ kind: 'form' }, { ...FORM, destination: 'dev@build-box' })).toContain('placeholder="build-box"')
  })
  it('a destination ssh would not take is said as typed, and 연결 is off', () => {
    const h = html({ kind: 'form' }, { ...FORM, destination: '-oProxyCommand=x' })
    expect(h).toContain('settings.remote.connect.serverInvalid')
    expect(h).toMatch(/<button[^>]*disabled[^>]*>settings\.remote\.connect\.button/)
  })
  it('an empty destination keeps 연결 off without a warning', () => {
    const h = html({ kind: 'form' })
    expect(h).not.toContain('settings.remote.connect.serverInvalid')
    expect(h).toMatch(/<button[^>]*disabled[^>]*>settings\.remote\.connect\.button/)
  })
  // Final review I1: a field changed while the request is out would be what the next step (a key, 켜고 연결) sends.
  it('connecting locks every field of the form, on both sides', () => {
    for (const method of ['ssh', 'pair'] as const) {
      const h = html({ kind: 'connecting', id: 1, startedAt: 0, sent: {} }, { ...FORM, method, destination: 'box', pairing: 'astera-pair:v1:x' })
      const inputs = h.match(/<input[^>]*>/g) ?? []
      expect(inputs.length).toBeGreaterThan(1)
      for (const i of inputs) expect(i).toContain('disabled=""')
    }
  })
  it('connecting disables the button and says so', () => {
    const h = html({ kind: 'connecting', id: 1, startedAt: 0, sent: {} }, { ...FORM, destination: 'box' })
    expect(h).toMatch(/<button[^>]*disabled[^>]*>settings\.remote\.connect\.connecting/)
  })
  it('the pairing side keeps the string field and its own button', () => {
    const h = html({ kind: 'form' }, { ...FORM, method: 'pair' })
    expect(h).toContain('astera-pair:v1:')
    expect(h).toContain('settings.remote.pair.button')
    expect(h).not.toContain('settings.remote.connect.noPort')
  })
  it('an unknown key lists the offered keys as radios with the check command, 이 키로 연결 off until one is chosen', () => {
    const h = html({ kind: 'hostKey', changed: false, fingerprints: FPS, chosen: null }, { ...FORM, destination: 'build-box' })
    expect(h).toContain('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
    expect(h.match(/type="radio"/g)).toHaveLength(FPS.length)
    expect(h).toMatch(/<button[^>]*disabled[^>]*>settings\.remote\.connect\.hostKey\.use/)
    expect(html({ kind: 'hostKey', changed: false, fingerprints: FPS, chosen: 'SHA256:a' })).not.toMatch(/<button[^>]*disabled[^>]*>settings\.remote\.connect\.hostKey\.use/)
  })
  it('a changed key without the new keys shows the warning card and 새 키 확인', () => {
    const h = html({ kind: 'hostKey', changed: true, fingerprints: null, chosen: null })
    expect(h).toContain('settings.remote.connect.hostKey.changedTitle')
    expect(h).toContain('settings.remote.connect.hostKey.review')
    expect(h).not.toContain('type="radio"')
  })
  it('Remote off asks to turn it on', () => {
    expect(html({ kind: 'remoteOff' })).toContain('settings.remote.connect.off.start')
  })
  it('done shows each check with its fix as code, and the next steps', () => {
    const h = html({
      kind: 'done',
      seconds: 7,
      runtime: {
        name: 'build-box',
        permission: 'read-only',
        ssh: { destination: 'build-box' },
        server: { checks: [{ id: 'agents', status: 'ok' }, { id: 'service', status: 'warn', fix: 'sudo loginctl enable-linger $USER' }] },
        nextSteps: ['astera host stop', 'systemctl --user enable --now astera-runtime']
      }
    })
    expect(h).toContain('settings.remote.connect.check.service.warn')
    expect(h).toContain('<code>sudo loginctl enable-linger $USER</code>')
    // In the order they are to be run
    expect(h.indexOf('<code>astera host stop</code>')).toBeGreaterThan(0)
    expect(h.indexOf('<code>systemctl --user enable --now astera-runtime</code>')).toBeGreaterThan(h.indexOf('<code>astera host stop</code>'))
    expect(h).not.toContain('settings.remote.connect.done.open')
  })
  // Remote workspace screens design §1.3, §2.3: 프로젝트 열기 opens the explorer's picker at that Runtime
  it('done offers 프로젝트 열기 when the card can open projects, for the Runtime it connected', () => {
    const onOpenProjects = vi.fn()
    const step: ConnectStep = { kind: 'done', seconds: 1, runtime: { runtimeId: 'rt_box', name: 'build-box', permission: 'read-only' } }
    const h = renderToStaticMarkup(React.createElement(RuntimeConnectView, { form: FORM, step, ...NOOPS, onOpenProjects }))
    expect(h).toContain('settings.remote.connect.done.open')
    const view = RuntimeConnectView({ form: FORM, step, ...NOOPS, onOpenProjects }) as unknown as { props: { children: unknown } }
    const found: Array<{ props: Record<string, unknown> }> = []
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(walk)
      else if (n && typeof n === 'object' && 'props' in n) {
        const e = n as { props: Record<string, unknown> }
        if (e.props.children === 'settings.remote.connect.done.open') found.push(e)
        walk(e.props.children)
      }
    }
    walk(view)
    ;(found[0].props.onClick as () => void)()
    expect(onOpenProjects).toHaveBeenCalledWith('rt_box')
  })
  it.each([
    ['ssh-network', 'settings.remote.connect.fail.retry'],
    ['not-installed', 'settings.remote.connect.fail.install'],
    ['ssh-auth', null]
  ])('the %s card has its one action', (failure, action) => {
    const h = html({ kind: 'failed', failure: failure as FailureKind, code: 'X', message: 'm' })
    expect(h).toContain(`settings.remote.connect.fail.${failure}.title`)
    if (action) expect(h).toContain(action)
    expect(h).toContain('settings.remote.connect.button')
  })
  // Final review I3: the name that could not be found is the server's, whatever the person called it.
  it('the ssh-dns card names the server typed, not the name given', () => {
    const h = html({ kind: 'failed', failure: 'ssh-dns', code: 'RUNTIME_OFFLINE', message: 'm' }, { ...FORM, destination: 'dev@nohost.invalid', name: 'Office' })
    expect(h).toContain('settings.remote.connect.fail.ssh-dns.body{&quot;name&quot;:&quot;nohost.invalid&quot;}')
  })
})
