import { describe, expect, it, vi } from 'vitest'
import { checkEndpoint, endpointVerdict } from './endpoint'

const v = (url: string, addr: string[], allowed: string[] = [], provider = 'ollama') => endpointVerdict(url, addr, { allowed, provider })
const host = (a: string): string => (a.includes(':') ? `[${a}]` : a)

describe('endpointVerdict', () => {
  it('lets loopback through for ollama, http and https', () => {
    for (const a of ['127.0.0.1', '::1', '127.5.5.5']) {
      for (const scheme of ['http', 'https']) expect(v(`${scheme}://${host(a)}:11434`, [a])).toEqual({ ok: true })
    }
  })

  it('does not let loopback through for another provider', () => {
    for (const a of ['127.0.0.1', '::1', '127.5.5.5']) {
      expect(v(`http://${host(a)}:11434`, [a], [], 'other')).toEqual({ ok: false, reason: 'not-allowed' })
    }
  })

  it('refuses private addresses unless the origin is allowed', () => {
    for (const a of ['10.0.0.5', '192.168.1.9', '172.16.0.1', 'fc00::1', '100.64.0.1']) {
      const url = `http://${host(a)}:11434`
      expect(v(url, [a])).toEqual({ ok: false, reason: 'private' })
      expect(v(url, [a], [url])).toEqual({ ok: true })
    }
  })

  it('fills the default port when matching the allowed origin', () => {
    expect(v('http://10.0.0.5', ['10.0.0.5'], ['http://10.0.0.5:80'])).toEqual({ ok: true })
    expect(v('https://10.0.0.5:443', ['10.0.0.5'], ['https://10.0.0.5'])).toEqual({ ok: true })
    expect(v('http://10.0.0.5', ['10.0.0.5'], ['http://10.0.0.5:8080'])).toEqual({ ok: false, reason: 'private' })
    expect(v('http://10.0.0.5', ['10.0.0.5'], ['https://10.0.0.5'])).toEqual({ ok: false, reason: 'private' })
  })

  it('refuses a public address unless allowed', () => {
    expect(v('http://8.8.8.8:11434', ['8.8.8.8'])).toEqual({ ok: false, reason: 'not-allowed' })
    expect(v('http://8.8.8.8:11434', ['8.8.8.8'], ['http://8.8.8.8:11434'])).toEqual({ ok: true })
  })

  it('refuses the always-refused classes even when allowed', () => {
    const cases: Array<[string, string]> = [
      ['169.254.169.254', 'link-local'], ['fe80::1', 'link-local'],
      ['fd00:ec2::254', 'metadata'], ['100.100.100.200', 'metadata'],
      ['0.0.0.0', 'unspecified'], ['::', 'unspecified'],
      ['224.0.0.1', 'multicast'], ['ff02::1', 'multicast'],
      ['255.255.255.255', 'broadcast']
    ]
    for (const [a, reason] of cases) {
      const url = `http://${host(a)}:11434`
      expect(v(url, [a])).toEqual({ ok: false, reason })
      expect(v(url, [a], [url])).toEqual({ ok: false, reason })
    }
  })

  it('judges an IPv4-mapped IPv6 address as the IPv4 address', () => {
    expect(v('http://[::ffff:169.254.169.254]:1', ['::ffff:169.254.169.254'])).toEqual({ ok: false, reason: 'link-local' })
    expect(v('http://[::ffff:127.0.0.1]:1', ['::ffff:127.0.0.1'])).toEqual({ ok: true })
  })

  it('judges IPv4-compatible and NAT64 addresses by their IPv4', () => {
    const meta = ['64:ff9b::a9fe:a9fe', '::169.254.169.254']
    for (const a of meta) expect(v(`http://${host(a)}:11434`, [a], [`http://${host(a)}:11434`])).toEqual({ ok: false, reason: 'link-local' })
    const url = 'http://[64:ff9b::808:808]:11434'
    expect(v(url, ['64:ff9b::808:808'], [url])).toEqual({ ok: true })
    expect(v(url, ['64:ff9b::808:808'])).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it('refuses when any address is refused', () => {
    expect(v('http://x.example:1', ['8.8.8.8', '169.254.169.254'], ['http://x.example:1'])).toEqual({ ok: false, reason: 'link-local' })
    expect(v('http://x.example:1', ['169.254.169.254', '8.8.8.8'])).toEqual({ ok: false, reason: 'link-local' })
  })

  it('refuses a bad url, a scheme and userinfo', () => {
    expect(v('not a url', ['127.0.0.1'])).toEqual({ ok: false, reason: 'bad-url' })
    expect(v('ftp://127.0.0.1', ['127.0.0.1'])).toEqual({ ok: false, reason: 'scheme' })
    expect(v('http://u:p@127.0.0.1:1', ['127.0.0.1'])).toEqual({ ok: false, reason: 'userinfo' })
  })
})

describe('checkEndpoint', () => {
  it('does not look up a literal IP', async () => {
    const lookup = vi.fn(async () => ['8.8.8.8'])
    expect(await checkEndpoint('http://127.0.0.1:11434', { allowed: [], provider: 'ollama', lookup })).toEqual({ ok: true })
    expect(await checkEndpoint('http://[::1]:11434', { allowed: [], provider: 'ollama', lookup })).toEqual({ ok: true })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('allows localhost resolving to ::1 and 127.0.0.1 for ollama', async () => {
    const lookup = async () => ['::1', '127.0.0.1']
    expect(await checkEndpoint('http://localhost:11434', { allowed: [], provider: 'ollama', lookup })).toEqual({ ok: true })
  })

  it('refuses a name that resolves to a public and a metadata address', async () => {
    const lookup = async () => ['8.8.8.8', '169.254.169.254']
    const url = 'http://x.example:11434'
    expect(await checkEndpoint(url, { allowed: [url], provider: 'ollama', lookup })).toEqual({ ok: false, reason: 'link-local' })
  })

  it('refuses a mapped metadata address written in a url', async () => {
    const lookup = vi.fn(async () => ['127.0.0.1'])
    const url = 'http://[::ffff:169.254.169.254]:1'
    expect(await checkEndpoint(url, { allowed: [url], provider: 'ollama', lookup })).toEqual({ ok: false, reason: 'link-local' })
  })

  it('gives unresolved when the lookup throws or is empty', async () => {
    const o = { allowed: [], provider: 'ollama' }
    expect(await checkEndpoint('http://nope.example', { ...o, lookup: async () => { throw new Error('ENOTFOUND') } })).toEqual({ ok: false, reason: 'unresolved' })
    expect(await checkEndpoint('http://nope.example', { ...o, lookup: async () => [] })).toEqual({ ok: false, reason: 'unresolved' })
  })

  it('refuses a bad url without a lookup', async () => {
    const lookup = vi.fn(async () => ['127.0.0.1'])
    expect(await checkEndpoint('::bad', { allowed: [], provider: 'ollama', lookup })).toEqual({ ok: false, reason: 'bad-url' })
    expect(lookup).not.toHaveBeenCalled()
  })
})
