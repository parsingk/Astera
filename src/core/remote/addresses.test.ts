// Where this computer can listen as a Runtime, as Settings offers it: its own private addresses (a LAN's or
// Tailscale's), and itself alone. Every interface (0.0.0.0) is never offered: the docs say not to open the port to
// the internet, and a person choosing from a list should not be one click from it.
import { describe, it, expect } from 'vitest'
import type { NetworkInterfaceInfo } from 'node:os'
import { listenChoices, listenForPhones, phoneAddress, privateIPv4s } from './addresses'

const nic = (address: string, o: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo =>
  ({ address, family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null, ...o }) as NetworkInterfaceInfo

const interfaces = {
  'Wi-Fi': [nic('192.168.0.235'), nic('fe80::1', { family: 'IPv6' })],
  Tailscale: [nic('100.101.102.103')],
  Ethernet: [nic('10.0.0.5'), nic('172.20.1.2')],
  Public: [nic('203.0.113.9')],
  Loopback: [nic('127.0.0.1', { internal: true })]
}

describe('privateIPv4s', () => {
  it("is this machine's private IPv4 addresses with their interface, never a public, internal or IPv6 one", () => {
    expect(privateIPv4s(interfaces)).toEqual([
      { address: '192.168.0.235', iface: 'Wi-Fi' },
      { address: '100.101.102.103', iface: 'Tailscale' },
      { address: '10.0.0.5', iface: 'Ethernet' },
      { address: '172.20.1.2', iface: 'Ethernet' }
    ])
  })

  // Seen on this PC's own Settings: Hyper-V's and WSL's virtual switches have private addresses no other computer can
  // reach. They are left out the way MCP over HTTP leaves them out (core/net/adapters.ts); an External switch carries
  // the physical LAN address and stays.
  it("leaves out virtual adapters other computers cannot reach, and keeps a Hyper-V External switch", () => {
    expect(
      privateIPv4s({
        'vEthernet (Default Switch)': [nic('172.20.160.1')],
        'vEthernet (WSL (Hyper-V firewall))': [nic('172.30.128.1')],
        'VMware Network Adapter VMnet8': [nic('192.168.56.1')],
        'vEthernet (LAN)': [nic('192.168.0.10')]
      })
    ).toEqual([{ address: '192.168.0.10', iface: 'vEthernet (LAN)' }])
  })

  it('keeps the ranges the pairing string uses: 172.16/12 and 100.64/10, not their neighbours', () => {
    expect(privateIPv4s({ a: [nic('172.15.0.1'), nic('172.32.0.1'), nic('100.63.0.1'), nic('100.128.0.1')] })).toEqual([])
  })
})

describe('listenChoices', () => {
  it("offers the private addresses, then this computer only, and never every interface", () => {
    const choices = listenChoices(interfaces)
    expect(choices.map((c) => c.address)).toEqual(['192.168.0.235', '100.101.102.103', '10.0.0.5', '172.20.1.2', '127.0.0.1'])
    expect(choices.find((c) => c.address === '127.0.0.1')?.local).toBe(true)
    expect(choices.some((c) => c.address === '0.0.0.0' || c.address === '::')).toBe(false)
  })
})

// Mobile M1 design §5: one address for computers and phones, and never one a phone cannot reach
describe('an address for phones', () => {
  const HERE = ['192.168.0.10', '100.64.0.5']
  const at = (listen: string, enabled = false): Parameters<typeof listenForPhones>[0] => ({ enabled, listen })
  it('keeps the one there is when it is this computer’s and private', () => {
    expect(listenForPhones(at('100.64.0.5'), HERE)).toBe('100.64.0.5')
    expect(listenForPhones(at('100.64.0.5', true), HERE)).toBe('100.64.0.5')
  })
  it('moves from this computer alone to its first private one, whoever else uses it', () => {
    for (const only of ['127.0.0.1', 'localhost', '::1', '127.0.0.9']) for (const enabled of [true, false]) expect(listenForPhones(at(only, enabled), HERE), only).toBe('192.168.0.10')
  })
  it('keeps what a person chose for their computers, and takes over nothing left from when they had it on', () => {
    for (const chosen of ['0.0.0.0', '::', 'build-box.lan', '192.168.7.7']) {
      expect(listenForPhones(at(chosen, true), HERE), chosen).toBe(chosen)
      expect(listenForPhones(at(chosen), HERE), chosen).toBe('192.168.0.10')
    }
  })
  it('has none on a computer with no private address', () => {
    expect(listenForPhones(at('127.0.0.1'), [])).toBeNull()
    expect(listenForPhones(at('0.0.0.0'), [])).toBeNull()
  })
  it('puts in the QR code what the Gateway listens at, and never every address or this computer alone', () => {
    expect(phoneAddress('192.168.0.10', HERE)).toBe('192.168.0.10')
    expect(phoneAddress('build-box.lan', HERE)).toBe('build-box.lan')
    expect(phoneAddress('0.0.0.0', HERE)).toBe('192.168.0.10')
    expect(phoneAddress('::', [])).toBeNull()
    for (const only of ['127.0.0.1', 'localhost', '::1']) expect(phoneAddress(only, HERE), only).toBeNull()
  })
})
