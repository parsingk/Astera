// The client's Platform on a phone (Mobile M3a design §4): its socket, keys, records and network are the native module's.
import { AppState, Platform as Phone } from 'react-native'
import type { Platform } from '../../../packages/mobile-client/src'
import Link from '../modules/astera-link'

/** The native module knows a connection by its number alone, whichever platform asked for it. */
let connections = 0

const told = (what: 'held' | 'tick', cb: () => void): (() => void) => {
  const s = Link.addListener(what, cb)
  return () => s.remove()
}

export function createPlatform(): Platform {
  return {
    connect: async ({ address, port, pin }) => {
      const id = `c${++connections}`
      await Link.connect(id, address, port, pin)
      const heard: Array<{ remove(): void }> = []
      const deaf = (): void => void heard.splice(0).forEach((h) => h.remove())
      return {
        send: (l) => Link.send(id, l),
        onEnd: (cb) => void heard.push(Link.addListener('end', (e) => {
          if (e.id !== id) return
          deaf()
          cb()
        })),
        onLine: (cb) => {
          heard.push(Link.addListener('line', (e) => void (e.id === id && cb(e.text))))
          // Nothing is read before somebody listens
          Link.start(id)
        },
        close: () => {
          deaf()
          Link.close(id)
        }
      }
    },
    keys: {
      make: async (id) => ({ publicKey: await Link.makeKey(id) }),
      sign: (id, text) => Link.sign(id, text),
      drop: (id) => Link.dropKey(id)
    },
    join: (parts) => Link.join([...parts]),
    sha256: async (text) => new Uint8Array(await Link.sha256(text)),
    store: { get: (k) => Link.read(k), set: (k, v) => Link.write(k, v), drop: (k) => Link.drop(k) },
    newId: () => Link.newId(),
    now: () => Date.now(),
    after: (ms, run) => {
      let off = false
      void Link.wait(ms).then(() => off || run())
      return () => void (off = true)
    },
    shown: {
      is: () => AppState.currentState !== 'background',
      on: (cb) => {
        const s = AppState.addEventListener('change', (to) => cb(to !== 'background'))
        return () => s.remove()
      }
    },
    ...(Phone.OS === 'android' ? { hold: { is: () => Link.holding(), on: (cb: () => void) => told('held', cb), onTick: (cb: () => void) => told('tick', cb) } } : {}),
    network: {
      on: (cb) => {
        // With no network at all there is nothing to connect over yet: the one that comes is told of
        const s = Link.addListener('network', (e) => void (e.kind !== 'none' && !e.first && cb()))
        return () => s.remove()
      }
    },
    broke: (e) => console.error(e)
  }
}
