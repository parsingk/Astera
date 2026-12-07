import { describe, it, expect } from 'vitest'
import {
  BROKER_LIMITS,
  accessFor,
  addressClass,
  headerRefusal,
  holdsGrant,
  isPrivateLiteral,
  originOf,
  redirectMethod,
  secretNamesIn,
  type OriginGrant
} from './broker'

describe('originOf', () => {
  it('keeps scheme, host and port only', () => {
    expect(originOf('https://API.example.com')).toBe('https://api.example.com')
    expect(originOf('https://api.example.com:443')).toBe('https://api.example.com')
    expect(originOf('https://api.example.com/')).toBe('https://api.example.com')
    expect(originOf('http://localhost:3000')).toBe('http://localhost:3000')
    expect(originOf('http://[::1]:8080')).toBe('http://[::1]:8080')
    for (const bad of ['ftp://x.com', 'https://x.com/path', 'https://x.com?q=1', 'https://x.com#a', 'https://*.x.com', 'x.com', '', 42, null])
      expect(originOf(bad), String(bad)).toBeNull()
  })
  it('refuses userinfo', () => {
    expect(originOf('https://u:p@api.example.com')).toBeNull()
    expect(originOf('https://u@api.example.com')).toBeNull()
  })
})

describe('addressClass', () => {
  it('classifies addresses', () => {
    expect(addressClass('169.254.169.254')).toBe('blocked')
    expect(addressClass('100.100.100.200')).toBe('blocked')
    expect(addressClass('fd00:ec2::254')).toBe('blocked')
    expect(addressClass('fe80::1')).toBe('blocked')
    expect(addressClass('::ffff:169.254.169.254')).toBe('blocked')
    expect(addressClass('0.0.0.0')).toBe('blocked')
    expect(addressClass('::')).toBe('blocked')
    expect(addressClass('224.0.0.1')).toBe('blocked')
    expect(addressClass('ff02::1')).toBe('blocked')
    expect(addressClass('255.255.255.255')).toBe('blocked')
    expect(addressClass('127.0.0.1')).toBe('loopback')
    expect(addressClass('::1')).toBe('loopback')
    expect(addressClass('::ffff:127.0.0.1')).toBe('loopback')
    expect(addressClass('10.1.2.3')).toBe('private')
    expect(addressClass('172.31.0.1')).toBe('private')
    expect(addressClass('172.32.0.1')).toBe('public')
    expect(addressClass('192.168.1.1')).toBe('private')
    expect(addressClass('100.64.0.1')).toBe('private')
    expect(addressClass('fd12::1')).toBe('private')
    expect(addressClass('fc00::1')).toBe('private')
    expect(addressClass('93.184.216.34')).toBe('public')
    expect(addressClass('2606:2800:220:1::1')).toBe('public')
    expect(addressClass('example.com')).toBeNull()
    // Forms that carry an IPv4 address inside an IPv6 one are read by that address
    expect(addressClass('::169.254.169.254')).toBe('blocked')
    expect(addressClass('::7f00:1')).toBe('loopback')
    expect(addressClass('64:ff9b::a9fe:a9fe')).toBe('blocked')
    expect(addressClass('64:ff9b::10.0.0.1')).toBe('private')
    expect(addressClass('2002:a9fe:a9fe::1')).toBe('blocked')
    expect(addressClass('2002:c0a8:0101::1')).toBe('private')
    expect(addressClass('::ffff:0:169.254.169.254')).toBe('blocked')
    expect(addressClass('2002:5db8:d822::1')).toBe('public')
    expect(addressClass('1.2.3')).toBeNull()
  })
})

describe('the request rules', () => {
  it('reads GET and HEAD as reading and the rest as sending', () => {
    expect(accessFor('GET')).toBe('read')
    expect(accessFor('HEAD')).toBe('read')
    expect(accessFor('POST')).toBe('send')
    expect(accessFor('DELETE')).toBe('send')
  })
  it('turns a 303 into GET and a 301 POST into GET', () => {
    expect(redirectMethod(303, 'PUT')).toBe('GET')
    expect(redirectMethod(303, 'HEAD')).toBe('HEAD')
    expect(redirectMethod(301, 'POST')).toBe('GET')
    expect(redirectMethod(302, 'POST')).toBe('GET')
    expect(redirectMethod(302, 'PUT')).toBe('PUT')
    expect(redirectMethod(307, 'POST')).toBe('POST')
    expect(redirectMethod(308, 'PATCH')).toBe('PATCH')
  })
  it('refuses the headers the Host owns and line breaks in values', () => {
    for (const name of ['Host', 'content-length', 'Transfer-Encoding', 'Connection', 'Upgrade', 'TE', 'Trailer', 'Keep-Alive', 'Proxy-Authorization'])
      expect(headerRefusal(name, 'x'), name).not.toBeNull()
    expect(headerRefusal('X Token', 'x')).not.toBeNull()
    expect(headerRefusal('X-Token', 'a\r\nb')).not.toBeNull()
    expect(headerRefusal('X-Token', 'a\u0000b')).not.toBeNull()
    expect(headerRefusal('Authorization', 'Bearer t')).toBeNull()
    expect(headerRefusal('Cookie', 'a=b')).toBeNull()
  })
  it('finds the secret names a text refers to', () => {
    expect(secretNamesIn('Bearer {{secret:token}} and {{secret:other.key}}')).toEqual(['token', 'other.key'])
    expect(secretNamesIn('{{secret:}} {{ secret:x }}')).toEqual([])
    // A basic reference names its secret too (batch D 1)
    expect(secretNamesIn('Basic {{basic:tok:a%40b.c}}')).toEqual(['tok'])
  })
})

describe('grants', () => {
  const g: OriginGrant[] = [{ origin: 'https://a.com', access: 'read', private: false, at: 1, by: 'prompt' }]
  it('a send grant covers read, a read grant not send', () => {
    expect(holdsGrant(g, 'https://a.com', 'read')).not.toBeNull()
    expect(holdsGrant(g, 'https://a.com', 'send')).toBeNull()
    expect(holdsGrant([{ ...g[0], access: 'send' }], 'https://a.com', 'read')).not.toBeNull()
    expect(holdsGrant(g, 'https://b.com', 'read')).toBeNull()
  })
  it('reads localhost and a private literal as private', () => {
    expect(isPrivateLiteral('http://localhost:3000')).toBe(true)
    expect(isPrivateLiteral('http://127.0.0.1:8080')).toBe(true)
    expect(isPrivateLiteral('http://[::1]:8080')).toBe(true)
    expect(isPrivateLiteral('http://192.168.0.10')).toBe(true)
    expect(isPrivateLiteral('https://api.example.com')).toBe(false)
  })
  it('keeps the limits the spec names', () => {
    expect(BROKER_LIMITS.gestureMs).toBe(5000)
    expect(BROKER_LIMITS.inFlightPerPlugin).toBe(6)
    expect(BROKER_LIMITS.responseBodyBytes).toBe(20 * 1024 * 1024)
    expect(BROKER_LIMITS.timeoutMaxMs).toBe(120_000)
  })
})
