// The app check's own tools (remote verification design §5): a network that is said to be silent and is not, or a word that
// is no longer on the screen, must not pass for the app doing well. The scenarios themselves run in CI.
import { afterEach, describe, expect, it } from 'vitest'
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { startLink } from './link.mjs'
import { word } from './words.mjs'
import { freePorts } from './app.mjs'
import { declared, scenariosOn } from './flow.mjs'

const open = []
afterEach(async () => {
  for (const c of open.splice(0).reverse()) await c()
})
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 5_000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out')
    await wait(5)
  }
}

/** A server behind a link, and a client's way to it: each end's bytes and whether it was told of an end. */
async function rig(o = {}) {
  const served = []
  const server = net.createServer({ allowHalfOpen: false }, (s) => {
    const x = { got: Buffer.alloc(0), closed: false, socket: s }
    s.on('data', (d) => (x.got = Buffer.concat([x.got, d])))
    s.on('error', () => {})
    s.on('close', () => (x.closed = true))
    served.push(x)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const link = await startLink({ to: { host: '127.0.0.1', port: server.address().port }, ...o })
  open.push(() => new Promise((r) => (server.close(r), served.forEach((s) => s.socket.destroy()))), () => link.close())
  const client = async () => {
    const s = net.connect(link.port, '127.0.0.1')
    const x = { got: Buffer.alloc(0), closed: false, socket: s }
    s.on('data', (d) => (x.got = Buffer.concat([x.got, d])))
    s.on('error', () => {})
    s.on('close', () => (x.closed = true))
    await new Promise((r) => s.on('connect', r))
    open.push(async () => s.destroy())
    return x
  }
  return { link, served, client }
}

describe('startLink', () => {
  it('passes on every byte, whole and in order, in both directions', async () => {
    for (const delayMs of [0, 10]) {
      const r = await rig({ delayMs })
      const c = await r.client()
      const up = randomBytes(300_000)
      const down = randomBytes(300_000)
      for (let i = 0; i < up.length; i += 7_000) c.socket.write(up.subarray(i, i + 7_000))
      await until(() => r.served.length === 1)
      r.served[0].socket.write(down)
      await until(() => r.served[0].got.length === up.length && c.got.length === down.length)
      expect(r.served[0].got.equals(up)).toBe(true)
      expect(c.got.equals(down)).toBe(true)
      expect(r.link.carried()).toEqual({ up: up.length, down: down.length })
    }
  })

  it('takes the time of the way in each direction', async () => {
    const r = await rig({ delayMs: 40 })
    const c = await r.client()
    await until(() => r.served.length === 1)
    r.served[0].socket.on('data', (d) => r.served[0].socket.write(d))
    const at = performance.now()
    c.socket.write('ping')
    await until(() => c.got.length === 4)
    const ms = performance.now() - at
    expect(ms).toBeGreaterThanOrEqual(78)
    expect(ms).toBeLessThan(250)
  })

  it('carries no more than its rate', async () => {
    const r = await rig({ bytesPerSecond: 1_000_000 })
    const c = await r.client()
    await until(() => r.served.length === 1)
    const at = performance.now()
    r.served[0].socket.write(randomBytes(500_000))
    await until(() => c.got.length === 500_000)
    const s = (performance.now() - at) / 1000
    expect(s).toBeGreaterThan(0.4)
    expect(s).toBeLessThan(1)
  })

  it('hushed it carries nothing either way and tells neither end, and what it kept arrives when it speaks', async () => {
    const r = await rig()
    const c = await r.client()
    c.socket.write('a')
    await until(() => r.served[0]?.got.length === 1)
    r.link.hush()
    c.socket.write('b')
    r.served[0].socket.write('B')
    await wait(150)
    expect([r.served[0].got.toString(), c.got.toString()]).toEqual(['a', ''])
    expect([c.closed, r.served[0].closed]).toEqual([false, false])
    r.link.speak()
    await until(() => r.served[0].got.toString() === 'ab' && c.got.toString() === 'B')
  })

  it('a connection made while it is hushed opens and stays silent', async () => {
    const r = await rig()
    r.link.hush()
    const c = await r.client()
    c.socket.write('hello')
    await wait(150)
    expect(r.served).toHaveLength(0)
    expect(c.closed).toBe(false)
    r.link.speak()
    await until(() => r.served[0]?.got.toString() === 'hello')
  })

  // Review Focus 5: a link that hid an end would hide a defect of the app's
  it('an end one side closes is closed to the other, after its last bytes', async () => {
    const r = await rig({ delayMs: 10 })
    const c = await r.client()
    await until(() => r.served.length === 1)
    r.served[0].socket.end('bye')
    await until(() => c.closed)
    expect(c.got.toString()).toBe('bye')
    const d = await r.client()
    await until(() => r.served.length === 2)
    d.socket.destroy()
    await until(() => r.served[1].closed)
  })

  it('an end while it is hushed is told only when it speaks', async () => {
    const r = await rig()
    const c = await r.client()
    await until(() => r.served.length === 1)
    r.link.hush()
    r.served[0].socket.destroy()
    await wait(150)
    expect(c.closed).toBe(false)
    r.link.speak()
    await until(() => c.closed)
  })

  it('a server that is not there closes the connection', async () => {
    const link = await startLink({ to: { host: '127.0.0.1', port: 1 } })
    open.push(() => link.close())
    const s = net.connect(link.port, '127.0.0.1')
    s.on('error', () => {})
    await new Promise((r) => s.on('close', r))
  })
})

describe('freePorts', () => {
  // A system that gives the first port nobody holds, so one let go is given again: seen in CI on 2027-01-02, where the app's
  // page was looked for at its inspector's port and every scenario was lost
  it('gives no port twice, and holds none after', async () => {
    const taken = new Set()
    const create = () => {
      let port = 0
      return {
        once: () => {},
        listen: (_port, _host, up) => {
          for (port = 40_000; taken.has(port); ) port++
          taken.add(port)
          up()
        },
        address: () => ({ port }),
        close: (done) => (taken.delete(port), done())
      }
    }
    expect(await freePorts(2, create)).toEqual([40_000, 40_001])
    expect(taken.size).toBe(0)
  })

  it('gives ports of this computer that can be listened at', async () => {
    const ports = await freePorts(3)
    expect(new Set(ports).size).toBe(3)
    for (const port of ports) {
      const s = net.createServer()
      await new Promise((up, no) => s.once('error', no).listen(port, '127.0.0.1', up))
      await new Promise((r) => s.close(r))
    }
  })
})

describe('word', () => {
  it('is the app’s own English text, with its parameters', () => {
    expect(word('settings.remote.connect.button')).toBe('Connect')
    expect(word('settings.remote.connect.heading', { name: 'box' })).toMatch(/box/)
  })
  it('a text that is gone, or one left with a hole, is an error and not a search for nothing', () => {
    expect(() => word('no.such.key')).toThrow('the app has no text "no.such.key"')
    expect(() => word('settings.remote.connect.heading')).toThrow(/\{name\}/)
  })
})

describe('the scenarios', () => {
  it('are the declared ones on each system, and the second remote is Linux’s', () => {
    expect(declared('linux')).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10'])
    expect(declared('windows')).toEqual(declared('linux').filter((id) => id !== 'A9'))
    expect(declared('macos')).toEqual(declared('windows'))
    for (const on of ['linux', 'windows', 'macos']) expect(scenariosOn(on).map((s) => s.id)).toEqual(declared(on))
  })
})
