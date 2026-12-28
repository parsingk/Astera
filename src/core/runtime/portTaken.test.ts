import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { portTaken } from './portTaken'

describe('portTaken (remote logs and diagnosis design §5.9)', () => {
  it('is true while another program listens there, and false after, holding nothing itself', async () => {
    const other = net.createServer()
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
    const port = (other.address() as net.AddressInfo).port
    expect(await portTaken('127.0.0.1', port)).toBe(true)
    await new Promise((r) => other.close(r))
    expect(await portTaken('127.0.0.1', port)).toBe(false)
    expect(await portTaken('127.0.0.1', port)).toBe(false)
  })
  it('an address that is not this computer\'s says nothing about the port', async () => {
    expect(await portTaken('203.0.113.7', 47831)).toBe(false)
  })
})
