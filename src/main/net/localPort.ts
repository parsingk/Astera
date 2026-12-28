// Is a port free on this computer's loopback, and which one is. Shared by the Kubernetes forwards (kubectl binds
// 127.0.0.1) and the remote preview's (ssh binds 127.0.0.1 and ::1, remote preview design §7.4).
import { connect, createServer } from 'node:net'

/** True when the port is free right now (see realPortProbe and realLoopbackProbe). */
export type PortProbe = (port: number) => Promise<boolean>

export async function pickLocalPort(wanted: number, probe: PortProbe, anyFree: () => Promise<number>): Promise<number> {
  return (await probe(wanted)) ? wanted : await anyFree()
}

/** What a connect to `host:port` meets: `refused` when nothing answers, `accepted` when something does, `silent` when
 *  neither is said in time. */
const knock = (host: string, port: number): Promise<'refused' | 'accepted' | 'silent'> =>
  new Promise((resolve) => {
    const socket = connect({ host, port })
    const done = (v: 'refused' | 'accepted' | 'silent'): void => {
      socket.destroy()
      resolve(v)
    }
    socket.setTimeout(500, () => done('silent'))
    socket.once('connect', () => done('accepted'))
    socket.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' ? 'refused' : 'silent'))
  })

const binds = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen({ host, port }, () => server.close(() => resolve(true)))
  })

/** Free on one loopback address: it can be bound and nothing answers a connect there (a timeout counts as busy). The
 *  bind alone is not enough: on Windows it succeeds beside another program's 0.0.0.0 or :: listener, which a listener
 *  on the loopback address would then shadow. (`exclusive: true` only concerns Node's cluster module, not the
 *  operating system.) */
const freeOn = async (host: string, port: number): Promise<boolean> => (await binds(host, port)) && (await knock(host, port)) === 'refused'

/** A port is free when 127.0.0.1:<port> can be bound and nothing answers a connect there. */
export const realPortProbe: PortProbe = (port) => freeOn('127.0.0.1', port)

let ipv6: Promise<boolean> | null = null
/** Whether this computer has an IPv6 loopback to listen on at all (one that was turned off cannot be bound). Asked
 *  once and kept: it does not change while the app runs. */
export const hasIpv6Loopback = (): Promise<boolean> => (ipv6 ??= binds('::1', 0))

/** Free on 127.0.0.1 and, when this computer has it, on ::1 too. A port another program holds on ::1 alone is busy
 *  here: `localhost` in a page's address may land on either family, and must land on the forward. */
export const realLoopbackProbe: PortProbe = async (port) =>
  (await freeOn('127.0.0.1', port)) && (!(await hasIpv6Loopback()) || (await freeOn('::1', port)))

/** A port the system hands out for 127.0.0.1, read before the socket is closed again. */
export const realAnyFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })

/** A port free on both loopback families: the system's pick for 127.0.0.1, asked again while ::1 has it taken. */
export async function anyFreeLoopbackPort(): Promise<number> {
  let port = 0
  for (let i = 0; i < 20; i++) {
    port = await realAnyFreePort()
    if (await realLoopbackProbe(port)) return port
  }
  return port
}

/** Does something accept a connection on 127.0.0.1:<port> right now. */
export const isListening = async (port: number): Promise<boolean> => (await knock('127.0.0.1', port)) === 'accepted'
