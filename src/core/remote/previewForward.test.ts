// Remote preview design §7.1, §7.4: a remote loopback address read into the port ssh forwards, the address the tab loads,
// the argv, and what one line of ssh's stderr means.
import { describe, expect, it } from 'vitest'
import { forwardArgs, forwardKey, forwardLineKind, localUrlOf, remoteAddressOf, remoteUrlOf } from './previewForward'

describe('remoteAddressOf', () => {
  it('reads each loopback form into a target and a port', () => {
    expect(remoteAddressOf('http://localhost:5173/a?b#c')).toEqual({ target: 'localhost', port: 5173 })
    expect(remoteAddressOf('http://app.localhost:3000/')).toEqual({ target: 'localhost', port: 3000 })
    expect(remoteAddressOf('http://127.0.0.1:8000/')).toEqual({ target: 'localhost', port: 8000 })
    expect(remoteAddressOf('http://127.0.0.2:8000/')).toEqual({ target: '127.0.0.2', port: 8000 })
    expect(remoteAddressOf('http://[::1]:8000/')).toEqual({ target: 'localhost', port: 8000 })
    expect(remoteAddressOf('http://0.0.0.0:8000/')).toEqual({ target: 'localhost', port: 8000 })
    expect(remoteAddressOf('http://[::]:8000/')).toEqual({ target: 'localhost', port: 8000 })
    expect(remoteAddressOf('http://[::ffff:127.0.0.1]:8000/')).toEqual({ target: 'localhost', port: 8000 })
  })
  it('takes the scheme’s own port when the address names none', () => {
    expect(remoteAddressOf('http://localhost/')).toEqual({ target: 'localhost', port: 80 })
    expect(remoteAddressOf('https://localhost/')).toEqual({ target: 'localhost', port: 443 })
  })
  // Review Focus 5: an address that is almost a remote address
  it('refuses what is not a remote address', () => {
    for (const u of [
      'http://example.com:3000/',
      'http://localhost.evil.com/',
      'http://127.0.0.1.evil.com/',
      'ftp://localhost/',
      'ws://localhost:3000/',
      'http://localhost:0/',
      'http://localhost:65536/',
      'http://user:pw@localhost:3000/',
      'http://user@localhost:3000/',
      'localhost:3000',
      '',
      'javascript:alert(1)',
      'file:///etc/passwd'
    ])
      expect(remoteAddressOf(u), u).toBeNull()
  })
  it('never names a host other than the remote’s loopback', () => {
    for (const u of ['http://localhost:1/', 'http://x.y.localhost:2/', 'http://127.9.9.9:3/', 'http://[::1]:4/', 'http://0.0.0.0:5/'])
      expect(remoteAddressOf(u)!.target, u).toMatch(/^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/)
  })
})

describe('localUrlOf', () => {
  it('keeps everything but the port', () => {
    expect(localUrlOf('http://localhost:5173/a?b#c', 5174, { ipv6: true })).toBe('http://localhost:5174/a?b#c')
    expect(localUrlOf('http://app.localhost:3000/', 3000, { ipv6: true })).toBe('http://app.localhost:3000/')
    expect(localUrlOf('https://localhost/x', 8443, { ipv6: true })).toBe('https://localhost:8443/x')
    expect(localUrlOf('http://127.0.0.1:8000/', 8000, { ipv6: true })).toBe('http://127.0.0.1:8000/')
  })
  it('always names an address the forward listens on', () => {
    expect(localUrlOf('http://0.0.0.0:8000/', 8000, { ipv6: true })).toBe('http://localhost:8000/')
    expect(localUrlOf('http://[::]:8000/', 8000, { ipv6: true })).toBe('http://localhost:8000/')
    expect(localUrlOf('http://127.0.0.2:8000/', 8000, { ipv6: true })).toBe('http://127.0.0.1:8000/')
    expect(localUrlOf('http://[::ffff:127.0.0.1]:8000/', 8000, { ipv6: true })).toBe('http://127.0.0.1:8000/')
    expect(localUrlOf('http://[::1]:8000/', 8000, { ipv6: true })).toBe('http://[::1]:8000/')
    expect(localUrlOf('http://[::1]:8000/', 8000, { ipv6: false })).toBe('http://127.0.0.1:8000/')
  })
  it('writes no port when the local one is the scheme’s own', () => {
    expect(localUrlOf('http://localhost/', 80, { ipv6: true })).toBe('http://localhost/')
    expect(localUrlOf('http://localhost:8080/', 80, { ipv6: true })).toBe('http://localhost/')
  })
})

describe('remoteUrlOf', () => {
  it('gives the saved form its remote port back', () => {
    expect(remoteUrlOf('http://localhost:5174/a', { port: 5173, local: 5174 })).toBe('http://localhost:5173/a')
    expect(remoteUrlOf('http://localhost:5173/a', { port: 5173, local: 5173 })).toBe('http://localhost:5173/a')
  })
  it('leaves an address that is not the forward’s alone', () => {
    expect(remoteUrlOf('https://accounts.example.com/x', { port: 5173, local: 5174 })).toBe('https://accounts.example.com/x')
    expect(remoteUrlOf('http://localhost:9000/', { port: 5173, local: 5174 })).toBe('http://localhost:9000/')
    expect(remoteUrlOf('not a url', { port: 5173, local: 5174 })).toBe('not a url')
  })
})

describe('forwardKey', () => {
  it('is one per Runtime, target and port', () => {
    const a = forwardKey('rt_1', { target: 'localhost', port: 5173 })
    expect(a).toBe(forwardKey('rt_1', { target: 'localhost', port: 5173 }))
    expect(a).not.toBe(forwardKey('rt_2', { target: 'localhost', port: 5173 }))
    expect(a).not.toBe(forwardKey('rt_1', { target: '127.0.0.2', port: 5173 }))
    expect(a).not.toBe(forwardKey('rt_1', { target: 'localhost', port: 5174 }))
  })
})

describe('forwardArgs', () => {
  it('writes one -L per loopback family, each on an explicit loopback address', () => {
    expect(forwardArgs({ local: 5174, ipv6: true, target: 'localhost', port: 5173 })).toEqual([
      '-N',
      '-L',
      '127.0.0.1:5174:localhost:5173',
      '-L',
      '[::1]:5174:localhost:5173'
    ])
    expect(forwardArgs({ local: 80, ipv6: false, target: '127.0.0.2', port: 80 })).toEqual(['-N', '-L', '127.0.0.1:80:127.0.0.2:80'])
  })
})

describe('forwardLineKind', () => {
  it('reads a failed bind of our own port', () => {
    expect(forwardLineKind('bind [127.0.0.1]:5174: Address already in use', 5174)).toBe('bind-failed')
    expect(forwardLineKind('bind [::1]:5174: Permission denied', 5174)).toBe('bind-failed')
    expect(forwardLineKind('channel_setup_fwd_listener_tcpip: cannot listen to port: 5174', 5174)).toBe('bind-failed')
    expect(forwardLineKind('Could not request local forwarding.', 5174)).toBeNull()
  })
  it('does not read another port’s failed bind as ours: a forward from the person’s own config', () => {
    expect(forwardLineKind('bind [127.0.0.1]:5432: Address already in use', 5174)).toBeNull()
    expect(forwardLineKind('channel_setup_fwd_listener_tcpip: cannot listen to port: 5432', 5174)).toBeNull()
    expect(forwardLineKind('bind [127.0.0.1]:51740: Address already in use', 5174)).toBeNull()
  })
  it('reads a refused and a forbidden channel', () => {
    expect(forwardLineKind('channel 3: open failed: connect failed: Connection refused', 5174)).toBe('refused')
    expect(forwardLineKind('channel 2: open failed: administratively prohibited: open failed', 5174)).toBe('prohibited')
  })
  it('reads nothing into any other line', () => {
    expect(forwardLineKind("Warning: Permanently added 'h' (ED25519) to the list of known hosts.", 5174)).toBeNull()
    expect(forwardLineKind('', 5174)).toBeNull()
  })
})
