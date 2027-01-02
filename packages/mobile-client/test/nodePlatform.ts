// The platform of the tests against a real Host: a real socket to a pinned key, real P-256 keys, a store in memory, and a
// clock whose short waits are shorter still. The connection can be cut at a chosen frame, on its way out or in.
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import { connectPinned } from '../../../src/core/remote/pin'
import { createLineReader } from '../../../src/host/framing'
import type { Platform } from '../src/platform'

type Frame = Record<string, unknown> & { t: string }

/** The client's pauses between two tries: up to 8 seconds, or a wait to connect again, which is put a little off by chance and so
 *  is of no whole second. Anything else is a limit, and stays as it is. */
const isPause = (ms: number): boolean => ms <= 8_000 || ms % 1_000 !== 0

export function nodePlatform() {
  const kept = new Map<string, string>()
  const keys = new Map<string, KeyObject>()
  const watching = new Set<(shown: boolean) => void>()
  let leaving = false
  const at = {
    shown: true,
    /** The phone keeps the app at work off the screen. */
    held: false,
    /** What the client waits for once it is off the screen is short as well. */
    show: (on: boolean): void => {
      at.shown = on
      leaving = !on
      for (const cb of [...watching]) cb(on)
      leaving = false
    },
    connects: 0,
    /** Asked of every frame: true cuts the connection there, and that frame goes no further. With `late` the phone has lost the
     *  connection and the computer has not: the frame is still on its way, and arrives when `at.late` is called. */
    cut: null as null | ((way: 'out' | 'in', f: Frame) => boolean | 'late'),
    late: (): void => {}
  }
  const platform: Platform = {
    connect: async ({ address, port, pin }) => {
      at.connects++
      const sock = await connectPinned({ host: address, port, pin }).catch((e: Error & { code?: string }) => {
        throw e.code === 'RUNTIME_IDENTITY_CHANGED' ? Object.assign(new Error(e.message), { code: 'OTHER_COMPUTER' }) : e
      })
      let line: (l: string) => void = () => {}
      let end = (): void => {}
      let left = false
      const cut = (way: 'out' | 'in', f: Frame): boolean => {
        const how = at.cut?.(way, f)
        if (!how) return false
        if (how === true) return void sock.destroy() === undefined
        left = true
        sock.on('error', () => {})
        at.late = () => void (sock.destroyed || sock.write(`${JSON.stringify(f)}\n`))
        end()
        return true
      }
      sock.setEncoding('utf8')
      sock.on('data', createLineReader({
        maxLine: 2 << 20, onBadLine: () => {}, onHandlerError: () => {}, onOverflow: () => sock.destroy(),
        onMessage: (v) => void (sock.destroyed || left || cut('in', v as Frame) || line(JSON.stringify(v)))
      }))
      return {
        send: (l) => void (sock.destroyed || cut('out', JSON.parse(l) as Frame) || sock.write(`${l}\n`)),
        onLine: (cb) => void (line = cb),
        onEnd: (cb) => {
          end = () => {
            end = () => {}
            cb()
          }
          sock.once('close', () => end())
        },
        close: () => void (left || sock.destroy())
      }
    },
    join: async (parts) => {
      if (!parts.every((p) => /^[A-Za-z0-9+/]*={0,2}$/.test(p))) throw new Error('no base64')
      return Buffer.concat(parts.map((p) => Buffer.from(p, 'base64'))).toString('utf8')
    },
    keys: {
      make: async (id) => {
        const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        keys.set(id, privateKey)
        return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') }
      },
      sign: async (id, text) => {
        const key = keys.get(id)
        if (!key) throw new Error('no such key')
        return sign('sha256', Buffer.from(text, 'utf8'), key).toString('base64url')
      },
      drop: async (id) => void keys.delete(id)
    },
    sha256: async (text) => new Uint8Array(createHash('sha256').update(text, 'utf8').digest()),
    store: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => void kept.set(k, v), drop: async (k) => void kept.delete(k) },
    newId: () => randomUUID(),
    now: () => Date.now(),
    after: (ms, run) => {
      const t = setTimeout(run, leaving || isPause(ms) ? ms / 50 : ms)
      return () => clearTimeout(t)
    },
    shown: { is: () => at.shown, on: (cb) => (watching.add(cb), () => void watching.delete(cb)) },
    hold: { is: () => at.held, on: () => () => {}, onTick: () => () => {} },
    network: { on: () => () => {} },
    broke: (e) => {
      throw e
    }
  }
  return { platform, kept, keys, at }
}
export type NodePlatform = ReturnType<typeof nodePlatform>
