// Settings › Remote's connect card asks main to add a Runtime (remote workspace screens design §1.1): the request it
// sends becomes the arguments of the CLI's own `runtimes add`, and a refusal comes back with only the details the card
// reads. The renderer is not trusted with more than that, nor trusted to send well-formed requests.
import { describe, it, expect } from 'vitest'
import { addAnswer, addArgs } from './addRequest'

describe('addArgs', () => {
  it('an SSH request becomes the CLI arguments, newHostKey as replaceHostKey, never replace', () => {
    expect(
      addArgs({
        name: 'Box',
        ssh: { destination: ' dev@box ', hostKey: 'SHA256:x', newHostKey: true, start: true, remoteCommand: '/opt/astera/bin/astera', fullControl: true, replace: true }
      })
    ).toEqual({ ssh: 'dev@box', name: 'Box', hostKey: 'SHA256:x', replaceHostKey: true, start: true, remoteCommand: '/opt/astera/bin/astera', fullControl: true })
  })
  it('an SSH request with only its destination sends nothing else', () => {
    expect(addArgs({ ssh: { destination: 'box', start: false, fullControl: false, remoteCommand: '  ' } })).toEqual({ ssh: 'box' })
  })
  it('a pairing request keeps its two arguments', () => {
    expect(addArgs({ pair: 'astera-pair:v1:abc', name: 'Office' })).toEqual({ pair: 'astera-pair:v1:abc', name: 'Office' })
  })
  it.each([
    [{}],
    [{ pair: 'p', ssh: { destination: 'd' } }],
    [{ ssh: { destination: 7 } }],
    [{ ssh: { destination: '  ' } }],
    [{ ssh: { destination: 'd', start: 'yes' } }],
    [{ pair: 'p', name: 3 }],
    [{ replace: true, pair: 'p' }],
    [null],
    ['astera-pair:v1:abc']
  ])('refuses %j', (req) => expect(addArgs(req)).toMatchObject({ code: 'INVALID_ARGUMENTS' }))
})

describe('addAnswer', () => {
  it('a failure answers its reason, fingerprints and listen, and nothing else of its details', () => {
    expect(
      addAnswer({
        ok: false,
        error: { code: 'RUNTIME_AUTH_FAILED', message: 'm', details: { reason: 'ssh-host-key-unknown', fingerprints: [{ type: 'ssh-ed25519', fingerprint: 'SHA256:a' }], listen: '0.0.0.0', other: 'x' } }
      })
    ).toEqual({ ok: false, code: 'RUNTIME_AUTH_FAILED', message: 'm', reason: 'ssh-host-key-unknown', fingerprints: [{ type: 'ssh-ed25519', fingerprint: 'SHA256:a' }], listen: '0.0.0.0' })
  })
  it('malformed details are dropped', () => {
    expect(addAnswer({ ok: false, error: { code: 'FAILED', message: 'm', details: { reason: 7, fingerprints: [{ type: 1 }], listen: {} } } })).toEqual({ ok: false, code: 'FAILED', message: 'm' })
    expect(addAnswer({ ok: false, error: { code: 'FAILED', message: 'm', details: { fingerprints: 'SHA256:a' } } })).toEqual({ ok: false, code: 'FAILED', message: 'm' })
  })
  it('a success answers the body as the runtime', () => {
    expect(addAnswer({ ok: true, body: { runtimeId: 'rt_a', started: true } })).toEqual({ ok: true, runtime: { runtimeId: 'rt_a', started: true } })
  })
})
