// The local port probes (remote preview design §7.4): a port is taken as free only when it is free on both loopback
// families, since a preview's forward listens on both.
import { describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:net'
import { anyFreeLoopbackPort, hasIpv6Loopback, isListening, pickLocalPort, realAnyFreePort, realLoopbackProbe, realPortProbe } from './localPort'

const listen = (host: string, port = 0): Promise<{ server: Server; port: number }> =>
  new Promise((resolve, reject) => {
    const server = createServer((s) => s.destroy())
    server.once('error', reject)
    server.listen({ host, port }, () => {
      const a = server.address()
      resolve({ server, port: typeof a === 'object' && a ? a.port : 0 })
    })
  })
const close = (s: Server): Promise<void> => new Promise((r) => s.close(() => r()))

describe('pickLocalPort', () => {
  it('keeps the wanted port when it is free, and takes any free one when it is not', async () => {
    expect(await pickLocalPort(8080, async () => true, async () => 49999)).toBe(8080)
    expect(await pickLocalPort(8080, async () => false, async () => 49999)).toBe(49999)
  })
})

describe('hasIpv6Loopback', () => {
  it('answers once and keeps the answer', async () => {
    const a = hasIpv6Loopback()
    expect(hasIpv6Loopback()).toBe(a)
    expect(typeof (await a)).toBe('boolean')
  })
})

describe('realLoopbackProbe', () => {
  it('calls a port nobody holds free', async () => {
    const port = await realAnyFreePort()
    expect(await realLoopbackProbe(port)).toBe(true)
  })
  it('calls a port held on 127.0.0.1 busy', async () => {
    const held = await listen('127.0.0.1')
    try {
      expect(await realLoopbackProbe(held.port)).toBe(false)
      expect(await realPortProbe(held.port)).toBe(false)
    } finally {
      await close(held.server)
    }
  })
  it('calls a port held only on ::1 busy, which the 127.0.0.1 probe alone does not see', async () => {
    if (!(await hasIpv6Loopback())) return
    // A port free on 127.0.0.1 and then held on ::1 alone: what another program's IPv6-only dev server looks like
    let held: { server: Server; port: number } | null = null
    for (let i = 0; i < 10 && held === null; i++) {
      const port = await realAnyFreePort()
      held = await listen('::1', port).catch(() => null)
    }
    expect(held).not.toBeNull()
    try {
      expect(await realLoopbackProbe(held!.port)).toBe(false)
    } finally {
      await close(held!.server)
    }
  })
})

describe('anyFreeLoopbackPort', () => {
  it('gives a port that is free on both families', async () => {
    const port = await anyFreeLoopbackPort()
    expect(port).toBeGreaterThan(0)
    expect(await realLoopbackProbe(port)).toBe(true)
  })
})

describe('isListening', () => {
  it('is true for a port something accepts on, and false for a free one', async () => {
    const held = await listen('127.0.0.1')
    try {
      expect(await isListening(held.port)).toBe(true)
    } finally {
      await close(held.server)
    }
    expect(await isListening(await realAnyFreePort())).toBe(false)
  })
})
