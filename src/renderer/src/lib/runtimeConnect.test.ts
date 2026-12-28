// Settings › Remote's connect card (remote workspace screens design §1.3), as steps: what it sends for the form and each
// choice, and where each answer leads. Pure, so every path is a test.
import { describe, it, expect } from 'vitest'
import { checkRows, connectRequest, failureKind, nextStep, type ConnectForm, type ConnectStep } from './runtimeConnect'

const form: ConnectForm = { method: 'ssh', destination: ' dev@build-box ', name: '  ', fullControl: false, remoteCommand: '', pairing: '' }

describe('connectRequest', () => {
  it('an empty name sends the destination host; read-only sends no fullControl; an empty location sends none', () => {
    expect(connectRequest(form, {})).toEqual({ name: 'build-box', ssh: { destination: 'dev@build-box' } })
  })
  it('the extras ride the SSH request', () => {
    expect(connectRequest({ ...form, name: 'Box', fullControl: true, remoteCommand: ' /opt/a ' }, { hostKey: 'SHA256:k', newHostKey: true, start: true })).toEqual({
      name: 'Box',
      ssh: { destination: 'dev@build-box', fullControl: true, remoteCommand: '/opt/a', hostKey: 'SHA256:k', newHostKey: true, start: true }
    })
  })
  it('a pairing request takes the string and a typed name only', () => {
    expect(connectRequest({ ...form, method: 'pair', pairing: ' astera-pair:v1:x ', name: '' }, {})).toEqual({ pair: 'astera-pair:v1:x' })
    expect(connectRequest({ ...form, method: 'pair', pairing: 'astera-pair:v1:x', name: ' Office ' }, {})).toEqual({ pair: 'astera-pair:v1:x', name: 'Office' })
  })
})

const connecting = (sent = {}): ConnectStep => ({ kind: 'connecting', id: 3, startedAt: 1000, sent })
const fps = [{ type: 'ssh-ed25519', fingerprint: 'SHA256:a' }]

describe('nextStep', () => {
  it('an unknown key offers its fingerprints, none chosen', () => {
    expect(nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_AUTH_FAILED', message: '', reason: 'ssh-host-key-unknown', fingerprints: fps }, 2000)).toEqual({
      kind: 'hostKey',
      changed: false,
      fingerprints: fps,
      chosen: null
    })
  })
  // Final review M5, spec §1.3: ed25519 first, the rest as the server offers them; the command to check reads ed25519.
  it('the offered keys come ed25519 first, the rest in the order offered', () => {
    const offered = [
      { type: 'ecdsa-sha2-nistp256', fingerprint: 'SHA256:e' },
      { type: 'rsa-sha2-512', fingerprint: 'SHA256:r' },
      { type: 'ssh-ed25519', fingerprint: 'SHA256:d' }
    ]
    const next = nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_AUTH_FAILED', message: '', reason: 'ssh-host-key-unknown', fingerprints: offered }, 2000)
    expect(next).toMatchObject({ kind: 'hostKey', fingerprints: [offered[2], offered[0], offered[1]] })
  })
  it('a changed key first asks to review it, then lists the new keys', () => {
    expect(nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_IDENTITY_CHANGED', message: '', reason: 'ssh-host-key-changed' }, 2000)).toEqual({
      kind: 'hostKey',
      changed: true,
      fingerprints: null,
      chosen: null
    })
    expect(nextStep(connecting({ newHostKey: true }), 3, { ok: false, code: 'RUNTIME_IDENTITY_CHANGED', message: '', reason: 'ssh-host-key-changed', fingerprints: fps }, 2000)).toEqual({
      kind: 'hostKey',
      changed: true,
      fingerprints: fps,
      chosen: null
    })
  })
  it('a changed key without fingerprints after the review, and an unknown one without any, are general failures', () => {
    expect(nextStep(connecting({ newHostKey: true }), 3, { ok: false, code: 'RUNTIME_IDENTITY_CHANGED', message: 'm', reason: 'ssh-host-key-changed' }, 2000)).toMatchObject({
      kind: 'failed',
      failure: 'general'
    })
    expect(nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_AUTH_FAILED', message: 'm', reason: 'ssh-host-key-unknown' }, 2000)).toMatchObject({
      kind: 'failed',
      failure: 'general',
      message: 'm'
    })
  })
  it('Remote off asks to turn it on; off with another saved address is remote-elsewhere', () => {
    expect(nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_OFFLINE', message: '', reason: 'remote-off' }, 2000)).toEqual({ kind: 'remoteOff' })
    expect(nextStep(connecting(), 3, { ok: false, code: 'RUNTIME_OFFLINE', message: '', reason: 'remote-off', listen: '10.0.0.5' }, 2000)).toMatchObject({
      kind: 'failed',
      failure: 'remote-elsewhere',
      listen: '10.0.0.5'
    })
  })
  it('success is done with whole seconds since the request', () => {
    expect(nextStep(connecting(), 3, { ok: true, runtime: { name: 'build-box' } }, 8400)).toEqual({ kind: 'done', runtime: { name: 'build-box' }, seconds: 7 })
  })
  it('an answer to an earlier request, or one that lands when nothing is connecting, changes nothing', () => {
    expect(nextStep(connecting(), 2, { ok: true, runtime: {} }, 2000)).toEqual(connecting())
    expect(nextStep({ kind: 'form' }, 3, { ok: true, runtime: {} }, 2000)).toEqual({ kind: 'form' })
  })
})

describe('failureKind', () => {
  it.each(['ssh-dns', 'ssh-network', 'ssh-auth', 'not-installed', 'ssh-forwarding-refused', 'cli-protocol', 'ssh-missing'])('%s has its own card', (reason) => {
    expect(failureKind({ reason })).toBe(reason)
  })
  it('any other reason, and none, is general', () => {
    expect(failureKind({ reason: 'gateway-closed' })).toBe('general')
    expect(failureKind({})).toBe('general')
  })
})

describe('checkRows', () => {
  it("reads the server's checks and next steps, dropping malformed ones", () => {
    expect(
      checkRows({
        server: { checks: [{ id: 'agents', status: 'ok', message: 'x' }, { id: 'service', status: 'warn', message: 'y', fix: 'systemctl --user enable --now astera-runtime' }, { id: 7 }] },
        nextSteps: ['astera host stop', 'loginctl enable-linger $USER', 'systemctl --user enable --now astera-runtime', 3]
      })
    ).toEqual({
      checks: [{ id: 'agents', status: 'ok' }, { id: 'service', status: 'warn', fix: 'systemctl --user enable --now astera-runtime' }],
      nextSteps: ['astera host stop', 'loginctl enable-linger $USER', 'systemctl --user enable --now astera-runtime']
    })
    expect(checkRows({})).toEqual({ checks: [], nextSteps: [] })
  })
})
