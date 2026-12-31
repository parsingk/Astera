import { describe, it, expect } from 'vitest'
import { parseControllerFrame, parseLinkFrame } from './frames'

describe('parseControllerFrame (remote runtime design §3.1, §3.2, §3.3)', () => {
  it('reads auth, redeem, call, ping and pong', () => {
    expect(parseControllerFrame({ t: 'auth', token: 'x', client: { name: 'laptop', surface: 'cli' } })).toEqual({ t: 'auth', token: 'x', client: { name: 'laptop', surface: 'cli' } })
    expect(parseControllerFrame({ t: 'redeem', code: 'ABC', name: 'laptop', client: {} })).toMatchObject({ t: 'redeem', code: 'ABC', name: 'laptop' })
    expect(parseControllerFrame({ t: 'call', id: '1', cmd: 'jobs-list', args: { status: 'running' }, request: 'r-1', retry: true })).toEqual({
      t: 'call',
      id: '1',
      cmd: 'jobs-list',
      args: { status: 'running' },
      request: 'r-1',
      retry: true
    })
    expect(parseControllerFrame({ t: 'ping' })).toEqual({ t: 'ping' })
    expect(parseControllerFrame({ t: 'pong' })).toEqual({ t: 'pong' })
  })
  it('never carries an authority field a controller put on the frame (Review Focus 1)', () => {
    const f = parseControllerFrame({ t: 'call', id: '1', cmd: 'runs-stop', args: {}, role: 'app', permission: 'full-control', session: 's', principal: { clientId: 'x' } })
    expect(f).toEqual({ t: 'call', id: '1', cmd: 'runs-stop', args: {} })
  })
  it('refuses an unknown type, a bad command name, args that are not an object, and an over-long string', () => {
    expect(parseControllerFrame({ t: 'state-put' })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'call', id: '1', cmd: 'Runs Stop', args: {} })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'call', id: '1', cmd: 'runs-stop', args: [] })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'auth', token: 'x'.repeat(65 * 1024), client: {} })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'call', id: 'x'.repeat(200), cmd: 'jobs-list', args: {} })).toHaveProperty('error')
    expect(parseControllerFrame(null)).toHaveProperty('error')
  })
  // Remote governance design §7.1: whether the controller runs in an agent session is a boolean or nothing.
  it('auth keeps a boolean agent and refuses another type', () => {
    expect(parseControllerFrame({ t: 'auth', token: 'x', client: { surface: 'cli', version: '1.5.0', agent: false } })).toEqual({
      t: 'auth',
      token: 'x',
      client: { surface: 'cli', version: '1.5.0', agent: false }
    })
    expect(parseControllerFrame({ t: 'auth', token: 'x', client: { surface: 'cli', agent: true } })).toEqual({ t: 'auth', token: 'x', client: { surface: 'cli', agent: true } })
    expect(parseControllerFrame({ t: 'auth', token: 'x', client: { surface: 'cli' } })).toEqual({ t: 'auth', token: 'x', client: { surface: 'cli' } })
    for (const agent of ['false', 0, 1, null, {}]) expect(parseControllerFrame({ t: 'auth', token: 'x', client: { surface: 'cli', agent } }), String(agent)).toHaveProperty('error')
  })
})

describe('parseLinkFrame', () => {
  it('reads what the Gateway sends the Host, with its connection id', () => {
    expect(parseLinkFrame({ t: 'auth', conn: 'c1', tokenHash: 'h' }, 'gateway')).toEqual({ t: 'auth', conn: 'c1', tokenHash: 'h' })
    expect(parseLinkFrame({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {}, role: 'app' }, 'gateway')).toEqual({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {} })
    expect(parseLinkFrame({ t: 'conn-closed', conn: 'c1' }, 'gateway')).toEqual({ t: 'conn-closed', conn: 'c1' })
    expect(parseLinkFrame({ t: 'gateway-ready', port: 1, address: '127.0.0.1', fingerprint: 'f' }, 'gateway')).toMatchObject({ t: 'gateway-ready' })
  })
  // Remote governance design §7.2: the Runtime classifies a controller by the client its Gateway forwarded.
  it("the link's auth frame carries the client through parseLinkFrame(…, 'gateway')", () => {
    expect(
      parseLinkFrame({ t: 'auth', conn: 'c1', tokenHash: 'h', client: { name: 'astera cli', version: '1.5.0', surface: 'cli', agent: false, role: 'app' } }, 'gateway')
    ).toEqual({ t: 'auth', conn: 'c1', tokenHash: 'h', client: { name: 'astera cli', version: '1.5.0', surface: 'cli', agent: false } })
    expect(parseLinkFrame({ t: 'auth', conn: 'c1', tokenHash: 'h', client: {} }, 'gateway')).toEqual({ t: 'auth', conn: 'c1', tokenHash: 'h', client: {} })
  })
  it('a link auth with a client of the wrong shape is refused', () => {
    for (const client of ['cli', [], { surface: 'phone' }, { agent: 'yes' }, { version: 7 }])
      expect(parseLinkFrame({ t: 'auth', conn: 'c1', tokenHash: 'h', client }, 'gateway'), JSON.stringify(client)).toHaveProperty('error')
  })
  it('reads what the Host sends the Gateway, and refuses one side’s frames on the other', () => {
    expect(parseLinkFrame({ t: 'close-conn', conn: 'c1', code: 'RUNTIME_AUTH_FAILED' }, 'host')).toMatchObject({ t: 'close-conn' })
    expect(parseLinkFrame({ t: 'result', conn: 'c1', id: '1', status: 200, body: { a: 1 } }, 'host')).toMatchObject({ t: 'result', status: 200 })
    expect(parseLinkFrame({ t: 'close-conn', conn: 'c1', code: 'x' }, 'gateway')).toHaveProperty('error')
    expect(parseLinkFrame({ t: 'auth', conn: 'c1', tokenHash: 'h' }, 'host')).toHaveProperty('error')
  })
})

// Remote runtime design §3.7 (Phase 8): pty subscriptions on both hops.
describe('subscription frames', () => {
  it('a controller subscribes with an id, a pty and optionally where it left off, and unsubscribes by id', () => {
    expect(parseControllerFrame({ t: 'subscribe', sub: 's1', pty: 'p1' })).toEqual({ t: 'subscribe', sub: 's1', pty: 'p1' })
    expect(parseControllerFrame({ t: 'subscribe', sub: 's1', pty: 'p1', fromSeq: 42, bootId: 'b' })).toEqual({ t: 'subscribe', sub: 's1', pty: 'p1', fromSeq: 42, bootId: 'b' })
    expect(parseControllerFrame({ t: 'unsubscribe', sub: 's1' })).toEqual({ t: 'unsubscribe', sub: 's1' })
  })
  it('refuses a subscription without a pty, a seq that is not a whole number from 1, or an over-long id', () => {
    expect(parseControllerFrame({ t: 'subscribe', sub: 's1' })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'subscribe', sub: 's1', pty: 'p1', fromSeq: 0 })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'subscribe', sub: 's1', pty: 'p1', fromSeq: 1.5 })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'subscribe', sub: 'x'.repeat(200), pty: 'p1' })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'unsubscribe' })).toHaveProperty('error')
  })
  it('a controller has no frame to pause or resume a pty (N2)', () => {
    expect(parseControllerFrame({ t: 'pty-pause', id: 'p1' })).toHaveProperty('error')
    expect(parseControllerFrame({ t: 'pty-resume', id: 'p1' })).toHaveProperty('error')
  })
  it('the Gateway forwards a subscription to the Host with its connection', () => {
    expect(parseLinkFrame({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1', fromSeq: 3, bootId: 'b' }, 'gateway')).toEqual({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1', fromSeq: 3, bootId: 'b' })
    expect(parseLinkFrame({ t: 'unsubscribe', conn: 'c1', sub: 's1' }, 'gateway')).toEqual({ t: 'unsubscribe', conn: 'c1', sub: 's1' })
    expect(parseLinkFrame({ t: 'subscribe', sub: 's1', pty: 'p1' }, 'gateway')).toHaveProperty('error')
  })
  it('the Host answers with subscribed, output, a checkpoint, a gap or an error, each for a connection', () => {
    const cp = { watermark: 4, cols: 80, rows: 24, state: 'x', pending: '' }
    expect(parseLinkFrame({ t: 'subscribed', conn: 'c1', sub: 's1', pty: 'p1', bootId: 'b' }, 'host')).toEqual({ t: 'subscribed', conn: 'c1', sub: 's1', pty: 'p1', bootId: 'b' })
    expect(parseLinkFrame({ t: 'pty-out', conn: 'c1', sub: 's1', events: [{ seq: 5, kind: 'data', data: 'hi' }, { seq: 6, kind: 'resize', cols: 9, rows: 3 }, { seq: 7, kind: 'exit', code: null }] }, 'host')).toMatchObject({ t: 'pty-out', events: [{ seq: 5 }, { seq: 6 }, { seq: 7 }] })
    expect(parseLinkFrame({ t: 'checkpoint', conn: 'c1', sub: 's1', checkpoint: cp, gap: { firstSeq: 1, lastSeq: 4 } }, 'host')).toEqual({ t: 'checkpoint', conn: 'c1', sub: 's1', checkpoint: cp, gap: { firstSeq: 1, lastSeq: 4 } })
    expect(parseLinkFrame({ t: 'output-gap', conn: 'c1', sub: 's1', firstSeq: 5, lastSeq: 9 }, 'host')).toEqual({ t: 'output-gap', conn: 'c1', sub: 's1', firstSeq: 5, lastSeq: 9, code: 'OUTPUT_GAP' })
    expect(parseLinkFrame({ t: 'sub-error', conn: 'c1', sub: 's1', code: 'RUNTIME_NOT_FOUND', message: 'no such pty' }, 'host')).toMatchObject({ t: 'sub-error' })
  })
  it('refuses output whose events are not events', () => {
    expect(parseLinkFrame({ t: 'pty-out', conn: 'c1', sub: 's1', events: [{ seq: 'x', kind: 'data', data: 'hi' }] }, 'host')).toHaveProperty('error')
    expect(parseLinkFrame({ t: 'pty-out', conn: 'c1', sub: 's1', events: [{ seq: 1, kind: 'nope' }] }, 'host')).toHaveProperty('error')
    expect(parseLinkFrame({ t: 'checkpoint', conn: 'c1', sub: 's1', checkpoint: { watermark: 'x' } }, 'host')).toHaveProperty('error')
  })
})

// Mobile M1 design §6, §7: a phone's three frames, the same fields on both hops.
describe('the phone frames', () => {
  const pair = { t: 'phone-pair', offer: 'AAECAwQFBgcICQoLDA0ODw', key: 'MFkw', name: 'Pixel', platform: 'android', signature: 'MEUC', protocol: { min: 1, max: 2 } }
  const hello = { t: 'phone-hello', device: 'ph_1', protocol: { min: 1, max: 1 } }
  const proof = { t: 'phone-proof', signature: 'MEUC', client: { version: '1.0.0' } }
  it('are read field by field, and carry nothing else on', () => {
    for (const f of [pair, hello, proof]) {
      expect(parseControllerFrame({ ...f, grant: { actions: ['start'] }, role: 'app' })).toEqual(f)
      expect(parseLinkFrame({ ...f, conn: 'c1', grant: { actions: ['start'] } }, 'gateway')).toEqual({ ...f, conn: 'c1' })
      expect(parseLinkFrame(f, 'gateway')).toHaveProperty('error')
    }
    const { platform: _platform, ...unsaid } = pair
    expect(parseControllerFrame(unsaid)).toEqual(unsaid)
    expect(parseControllerFrame({ t: 'phone-proof', signature: 'MEUC' })).toEqual({ t: 'phone-proof', signature: 'MEUC', client: {} })
  })
  it('one that goes to rest says so to the Gateway alone', () => {
    expect(parseControllerFrame({ t: 'phone-rest', on: true, for: 1 })).toEqual({ t: 'phone-rest', on: true })
    expect(parseControllerFrame({ t: 'phone-rest' })).toHaveProperty('error')
    expect(parseLinkFrame({ t: 'phone-rest', on: true, conn: 'c1' }, 'gateway')).toHaveProperty('error')
  })
  it.each([
    ['no offer', { ...pair, offer: '' }],
    ['a long offer', { ...pair, offer: 'x'.repeat(65) }],
    ['a long key', { ...pair, key: 'x'.repeat(201) }],
    ['a long name', { ...pair, name: 'x'.repeat(129) }],
    ['another platform', { ...pair, platform: 'windows' }],
    ['no signature', { ...pair, signature: undefined }],
    ['no protocol', { ...pair, protocol: undefined }],
    ['a protocol backwards', { ...hello, protocol: { min: 2, max: 1 } }],
    ['a protocol that is no number', { ...hello, protocol: { min: '1', max: 1 } }],
    ['no device', { ...hello, device: '' }],
    ['a long device', { ...hello, device: 'x'.repeat(65) }],
    ['a long signature', { ...proof, signature: 'x'.repeat(201) }],
    ['a version that is no text', { ...proof, client: { version: 1 } }]
  ])('are refused with %s', (_what, f) => {
    expect(parseControllerFrame(f)).toHaveProperty('error')
  })
  it("the Host's answer says what becomes of the connection", () => {
    const f = { t: 'phone', conn: 'c1', then: 'prove', frame: { t: 'phone-challenge', nonce: 'BwcH', protocol: 1 } }
    expect(parseLinkFrame(f, 'host')).toEqual(f)
    expect(parseLinkFrame({ ...f, then: 'open' }, 'host')).toHaveProperty('error')
    expect(parseLinkFrame({ ...f, frame: { t: 'result' } }, 'host')).toHaveProperty('error')
    expect(parseLinkFrame({ ...f, conn: undefined }, 'host')).toHaveProperty('error')
  })
})
