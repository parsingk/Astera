// Whether a remote's own 127.0.0.1 is this computer's too: WSL2 with mirrored networking shares its ports with Windows,
// and a computer may be paired with itself. A forward that takes the dev server's number there takes it from the server.
import net from 'node:net'
import { connectPinned } from '../../core/remote/pin'

/** Where a Runtime's Gateway listens on its own loopback, and the key it is known by. */
export type GatewayPlace = { port: number; pin: string }

/** A listener on this computer's loopback takes a connection at once; Windows refuses one only after two seconds. */
const CONNECT_MS = 200

/** Told by the Gateway: the one with the paired key answers on this computer's 127.0.0.1. By its key and not by its
 *  number, which this computer's own Remote has by default as well. `ms` is how long it may take to show the key. */
export function seenHere(g: GatewayPlace, ms = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: g.port })
    const done = (seen: boolean): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(seen)
    }
    let timer = setTimeout(() => done(false), CONNECT_MS)
    socket.on('error', () => done(false))
    socket.once('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(() => done(false), ms)
      connectPinned({ host: '127.0.0.1', port: g.port, pin: g.pin, socket }).then(
        (s) => {
          s.destroy()
          done(true)
        },
        () => done(false)
      )
    })
  })
}
