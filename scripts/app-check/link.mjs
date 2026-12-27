// The network between the app and its remote, for a check that has both on one computer (remote verification design §5.1):
// a TCP relay in front of the remote's sshd that takes the time of a way, carries no more than a rate, and can go silent as
// a cable pulled out does. Killing `ssh` or `sshd`, which is how a cut was made before, tells both ends at once; a Wi-Fi
// that goes away or a computer that sleeps tells nobody.
//
// Silent (`hush`), it goes on taking what is sent and passes on nothing, bytes, ends and new connections alike. When it
// speaks again it passes on what it kept, in order: to the two ends that is what TCP's own sending again looks like.
import net from 'node:net'

/** `delayMs`: the time of one way. `bytesPerSecond`: for each direction of each connection. */
export async function startLink({ to, port = 0, host = '127.0.0.1', delayMs = 0, bytesPerSecond = Infinity }) {
  let silent = false
  let waiting = []
  const pairs = new Set()
  const carried = { up: 0, down: 0 }
  const spoken = () => (silent ? new Promise((r) => waiting.push(r)) : Promise.resolve())
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const limits = { delayMs, bytesPerSecond }

  /** One direction: what `from` sends, handed to `into` in its turn. */
  const pass = (from, into, way) => {
    let turn = Promise.resolve()
    let free = 0
    const later = (act) => {
      const due = performance.now() + limits.delayMs
      turn = turn.then(async () => {
        await spoken()
        const left = due - performance.now()
        if (left > 0) await sleep(left)
        await spoken()
        await act()
      })
    }
    from.on('data', (bytes) =>
      later(async () => {
        if (Number.isFinite(limits.bytesPerSecond)) {
          // The last byte of a piece is there once the rate has carried it
          free = Math.max(free, performance.now()) + (bytes.length / limits.bytesPerSecond) * 1000
          const left = free - performance.now()
          if (left > 0) await sleep(left)
          await spoken()
        }
        if (into.destroyed) return
        carried[way] += bytes.length
        if (!into.write(bytes)) {
          from.pause()
          await new Promise((r) => (into.once('drain', r), into.once('close', r)))
          from.resume()
        }
      })
    )
    from.on('error', () => {})
    from.on('close', () => later(async () => void into.end(() => into.destroy())))
  }

  const server = net.createServer(async (near) => {
    const pair = { near, far: null }
    pairs.add(pair)
    near.on('error', () => {})
    near.pause()
    await spoken()
    if (near.destroyed) return void pairs.delete(pair)
    const far = net.connect(to.port, to.host)
    pair.far = far
    pass(near, far, 'up')
    pass(far, near, 'down')
    far.on('close', () => pairs.delete(pair))
    near.resume()
  })
  await new Promise((resolve, reject) => (server.once('error', reject), server.listen(port, host, resolve)))

  const link = {
    port: server.address().port,
    hush: () => void (silent = true),
    speak() {
      silent = false
      for (const r of waiting.splice(0)) r()
    },
    /** Another way or rate, for the bytes from now on. */
    set: (o) => void Object.assign(limits, o),
    /** The bytes passed on since the start, all connections together. */
    carried: () => ({ ...carried }),
    open: () => pairs.size,
    async close() {
      link.speak()
      for (const p of pairs) for (const s of [p.near, p.far]) s?.destroy()
      await new Promise((r) => server.close(r))
    }
  }
  return link
}
