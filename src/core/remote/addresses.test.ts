// Where this computer can listen as a Runtime, as Settings offers it: its own private addresses (a LAN's or
// Tailscale's), and itself alone. Every interface (0.0.0.0) is never offered: the docs say not to open the port to
// the internet, and a person choosing from a list should not be one click from it.
import { describe, it, expect } from 'vitest'
import type { NetworkInterfaceInfo } from 'node:os'
import { gatewayAddresses, isTailscale, listenChoices, listenForPhones, privateIPv4s } from './addresses'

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

it('Tailscale’s address on a Mac has its name, and not that of the tunnel it is on', () => {
  expect(privateIPv4s({ en0: [nic('192.168.0.10')], utun4: [nic('100.101.102.103')], utun5: [nic('10.8.0.2')] })).toEqual([
    { address: '192.168.0.10', iface: 'en0' },
    { address: '100.101.102.103', iface: 'Tailscale' },
    { address: '10.8.0.2', iface: 'utun5' }
  ])
})

// Mobile M1 design §5: phones have addresses of their own, and never only ones a phone cannot reach
describe('the addresses for phones', () => {
  const HERE = ['192.168.0.10', '10.0.0.5', '100.64.0.5']
  it('are the ones they had, while this computer still has one of them', () => {
    expect(listenForPhones({ listen: '127.0.0.1', phonesListen: ['10.0.0.5'] }, HERE)).toEqual(['10.0.0.5'])
    // A laptop away from home keeps the address it has at home
    expect(listenForPhones({ listen: '127.0.0.1', phonesListen: ['192.168.7.7', '100.64.0.5'] }, HERE)).toEqual(['192.168.7.7', '100.64.0.5'])
    expect(listenForPhones({ listen: '127.0.0.1', phonesListen: ['10.9.9.9'] }, HERE)).toEqual(['192.168.0.10', '100.64.0.5'])
  })
  it('are the computers’ own when a phone can reach that, else the first private one, and Tailscale’s beside it', () => {
    expect(listenForPhones({ listen: '10.0.0.5' }, HERE)).toEqual(['10.0.0.5', '100.64.0.5'])
    expect(listenForPhones({ listen: '100.64.0.5' }, HERE)).toEqual(['100.64.0.5'])
    for (const other of ['127.0.0.1', 'localhost', '0.0.0.0', '::', '192.168.7.7']) expect(listenForPhones({ listen: other }, HERE), other).toEqual(['192.168.0.10', '100.64.0.5'])
    expect(listenForPhones({ listen: '127.0.0.1' }, ['192.168.0.10', '10.0.0.5'])).toEqual(['192.168.0.10'])
  })
  it('are none on a computer with no private address', () => {
    expect(listenForPhones({ listen: '127.0.0.1' }, [])).toEqual([])
    expect(listenForPhones({ listen: '0.0.0.0', phonesListen: ['192.168.0.10'] }, [])).toEqual([])
  })
  it('Tailscale’s are told by their range', () => {
    expect(['100.64.0.1', '100.127.255.254', '100.63.0.1', '100.128.0.1', '192.168.0.10'].map(isTailscale)).toEqual([true, true, false, false, false])
  })
})

describe('where the Gateway listens', () => {
  const s = (over: object) => ({ enabled: false, listen: '127.0.0.1', port: 47831, ...over })
  it('at the computers’ address and the phones’, each only while its switch is on', () => {
    const both = { listen: '192.168.0.10', phonesListen: ['10.0.0.5', '100.64.0.5'] }
    expect(gatewayAddresses(s({ ...both, enabled: true, phones: true }))).toEqual({ listen: '192.168.0.10', phones: ['10.0.0.5', '100.64.0.5'] })
    expect(gatewayAddresses(s({ ...both, enabled: true }))).toEqual({ listen: '192.168.0.10', phones: [] })
    // Computers may not connect: their address stays shut
    expect(gatewayAddresses(s({ ...both, phones: true }))).toEqual({ listen: '127.0.0.1', phones: ['10.0.0.5', '100.64.0.5'] })
    expect(gatewayAddresses(s({ ...both, enabled: true, phones: true, shutDown: true }))).toEqual({ listen: '127.0.0.1', phones: [] })
  })
  it('once at an address both use, or one that is every address', () => {
    const phonesListen = ['192.168.0.10', '100.64.0.5']
    expect(gatewayAddresses(s({ enabled: true, listen: '192.168.0.10', phones: true, phonesListen }))).toEqual({ listen: '192.168.0.10', phones: ['100.64.0.5'] })
    for (const listen of ['0.0.0.0', '::']) expect(gatewayAddresses(s({ enabled: true, listen, phones: true, phonesListen })), listen).toEqual({ listen, phones: [] })
  })
})
