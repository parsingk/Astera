// Whether a remote's own 127.0.0.1 is this computer's too (remote verification, A4): told by the Gateway that answers
// there, by its key and not by its number, which this computer's own Remote may have as well.
import { afterEach, describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'
import { buildCertificate, certificatePem, spkiSha256 } from '../../core/remote/cert'
import { seenHere } from './seenHere'

const open: Array<() => void> = []
afterEach(() => open.splice(0).forEach((c) => c()))
const listen = (s: net.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => (open.push(() => s.close()), r((s.address() as net.AddressInfo).port))))
const gateway = async (): Promise<{ port: number; pin: string }> => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 'rt_1', san: '127.0.0.1', now: new Date() }))
  const s = tls.createServer({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert, minVersion: 'TLSv1.3' }, (c) => c.on('error', () => {}))
  s.on('tlsClientError', () => {})
  return { port: await listen(s), pin: spkiSha256(publicKey) }
}

describe('seenHere', () => {
  it('is true for the paired Runtime’s own Gateway, and false for another one on that number', async () => {
    const g = await gateway()
    expect(await seenHere(g)).toBe(true)
    expect(await seenHere({ ...g, pin: (await gateway()).pin })).toBe(false)
  })
  it('is false where nothing answers, and soon where something says nothing', async () => {
    const closed = net.createServer()
    const port = await listen(closed)
    await new Promise((r) => closed.close(r))
    expect(await seenHere({ port, pin: 'x' })).toBe(false)
    const mute = net.createServer((s) => void s.on('error', () => {}))
    const t = Date.now()
    expect(await seenHere({ port: await listen(mute), pin: 'x' }, 200)).toBe(false)
    expect(Date.now() - t).toBeLessThan(2_000)
  })
})
