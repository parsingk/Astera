// The addresses this computer can serve as a Runtime on: the pairing string's rule (a private IPv4: RFC 1918, or the
// 100.64/10 range Tailscale uses), shared by the CLI's pairing string and Settings' address choice.
import type { NetworkInterfaceInfo } from 'node:os'
import { isVirtualAdapter } from '../net/adapters'
import { computersOpen, phonesOpen, type RemoteSettings } from './settings'

const LAN = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
const TAILSCALE = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./

/** Whether it is of the range Tailscale gives: a phone on the same tailnet reaches it from any network. */
export const isTailscale = (address: string): boolean => TAILSCALE.test(address)
const isPrivate = (address: string): boolean => LAN.test(address) || isTailscale(address)

type Interfaces = Record<string, NetworkInterfaceInfo[] | undefined>

/** This machine's private IPv4 addresses, in the order the system lists them, with the interface each is on; none of a
 *  virtual adapter (Hyper-V's Default Switch, WSL, VMware...), which no other computer can reach (core/net/adapters.ts). */
export function privateIPv4s(interfaces: Interfaces): Array<{ address: string; iface: string }> {
  const out: Array<{ address: string; iface: string }> = []
  for (const [iface, list] of Object.entries(interfaces)) {
    if (isVirtualAdapter(iface)) continue
    for (const n of list ?? []) {
      if (n.family !== 'IPv4' || n.internal || !isPrivate(n.address)) continue
      // A Mac names the tunnel it is on, `utun4`, which tells a person nothing
      out.push({ address: n.address, iface: isTailscale(n.address) && /^utun\d/.test(iface) ? 'Tailscale' : iface })
    }
  }
  return out
}

/** What Settings offers to listen on: the private addresses, then 127.0.0.1 (this computer only, `local`). Every
 *  interface (0.0.0.0, ::) is never offered: the docs say not to open the port beyond a private network, and a person
 *  choosing from a list should not be one click from it. */
export function listenChoices(interfaces: Interfaces): Array<{ address: string; iface: string | null; local: boolean }> {
  return [...privateIPv4s(interfaces).map((a) => ({ ...a, local: false })), { address: '127.0.0.1', iface: null, local: true }]
}

const LOCAL = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/i
const EVERY: ReadonlySet<string> = new Set(['0.0.0.0', '::'])

/** Whether only this computer can connect to it. */
export const isLocalListen = (listen: string): boolean => LOCAL.test(listen)

/** Where phones are to connect once they are let in (Mobile M1 design §5), none when no phone could reach this computer: where
 *  they did before, while one of those is here, else where computers connect when a phone can too, else the first, and at
 *  Tailscale's address as well, for a phone that is away. `here` is `privateIPv4s`, in its order. */
export function listenForPhones(s: Pick<RemoteSettings, 'listen' | 'phonesListen'>, here: string[]): string[] {
  if (s.phonesListen?.some((a) => here.includes(a))) return s.phonesListen
  const first = here.includes(s.listen) ? s.listen : here[0]
  return here.filter((a) => a === first || isTailscale(a))
}

/** Where the Gateway listens, each address only while its switch is on. Of the phones', those it does not serve already. It
 *  serves 127.0.0.1 besides, whatever these are (cli/runtime/gateway.ts). */
export function gatewayAddresses(s: RemoteSettings): { listen: string; phones: string[] } {
  const listen = computersOpen(s) ? s.listen : '127.0.0.1'
  const phones = phonesOpen(s) && !EVERY.has(listen) ? (s.phonesListen ?? []) : []
  return { listen, phones: phones.filter((a) => a !== listen) }
}
