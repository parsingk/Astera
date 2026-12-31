// The computer's side of the proof (index.tsx): installs the app, answers it, and prints what it says, a line for each case.
//   node proof/drive.mjs --app <.apk or .app> --device <serial or udid> [--adb <file>] [--shots <folder>] [--keep]
// The app pairs with a made-up computer (stage/), whose Gateway is the real one. `--shots`: it then goes through its screens,
// and a picture of each is left there. It is removed at the end unless `--keep`, and a person's phone that has the app already
// is left as it is.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createServer } from 'node:tls'
import { parseArgs } from 'node:util'
import { start as startStage } from '../stage/index.mjs'
import { android, iphone } from './devices.mjs'

const { values: o } = parseArgs({ options: { app: { type: 'string' }, device: { type: 'string' }, adb: { type: 'string' }, shots: { type: 'string' }, keep: { type: 'boolean' } } })
/** No case takes as long without a word. */
const SILENT_MS = 90_000

const phone = o.app.endsWith('.apk') ? android(o) : iphone(o)
const folder = mkdtempSync(join(tmpdir(), 'astera-proof-'))
// Not the port of one that is up for a look by hand
const stage = await startStage(folder, 47_950)
const { keyPem: key, certPem: cert, spkiSha256: pin } = await stage.say('identity')
await stage.say('scene', { name: 'all' })
if (o.shots) mkdirSync(o.shots, { recursive: true })

let secured = 0
let failed = 0
let offer = null
let ending = false
const ends = async (code) => {
  if (ending) return
  ending = true
  if (!o.keep) phone.leave()
  await stage.end().catch(() => {}) // gone already, where the same signal ended it
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  process.exit(code)
}
// However this ends, nothing of it stays behind: neither on the phone nor on this computer
process.on('uncaughtException', (e) => {
  console.log(`FAILED on this side: ${e.message}`)
  void ends(3)
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void ends(130))
let silent
const heard = () => {
  clearTimeout(silent)
  silent = setTimeout(() => {
    console.log(`NO ANSWER in time. What the phone logged:\n${phone.said()}`)
    void ends(3)
  }, SILENT_MS)
}

const DOES = {
  say({ text }) {
    console.log(text)
    if (text.startsWith('FAILED')) failed++
  },
  async end() {
    console.log(failed ? `ENDED with ${failed} failed` : 'ENDED, all held')
    await ends(failed ? 1 : 0)
  },
  again() {
    phone.stop()
    phone.start()
  },
  count: () => secured,
  held: () => phone.held(),
  /** What was saved to the phone in this run: the SHA-256 of each. */
  saved: () => phone.saved(),
  network: ({ on }) => phone.network(on),
  secure: async ({ on }) => (await phone.secure?.(on)) ?? false,
  enter: () => phone.enter(),
  giveUp: () => phone.giveUp(),
  stage: ({ command, q }) => stage.say(command, q),
  async home({ seconds }) {
    phone.home()
    await sleep(seconds * 1000)
    const connected = (await stage.say('phones')).some((p) => p.connected)
    phone.start()
    return connected
  },
  digest: ({ text }) => createHash('sha256').update(text, 'utf8').digest('hex'),
  verify: ({ text, publicKey, signature }) => verify('sha256', Buffer.from(text, 'utf8'), createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(signature, 'base64url')),
  async pair() {
    offer = await stage.say('offer')
    phone.reach(Number(/:(\d+):[\w-]{22}:/.exec(offer.text)[1]))
    return { text: offer.text, network: phone.network !== undefined }
  },
  async confirm({ digits, allow = '' }) {
    const asked = await stage.say('offered', { id: offer.id })
    console.log(`the digits are ${asked.digits === digits ? 'the same' : 'NOT THE SAME'} on both sides`)
    if (asked.digits !== digits) failed++
    await stage.say('accept', { id: offer.id, digits: asked.digits, allow })
  },
  away: () => stage.say('unplug'),
  shots: () => o.shots !== undefined,
  async look(m) {
    await phone.look?.(m)
    return phone.look !== undefined
  },
  async shot({ name }) {
    phone.shot(join(o.shots, `${name}.png`))
    return true
  }
}
/** What the app is told nothing back for. */
const UNANSWERED = new Set(['say', 'end', 'again', 'confirm', 'away', 'enter', 'giveUp'])

const server = createServer({ key, cert, minVersion: 'TLSv1.3' }, (sock) => {
  secured++
  let held = ''
  let want = null
  sock.setNoDelay(true)
  sock.setEncoding('utf8')
  sock.on('error', () => {})
  sock.on('data', (d) => {
    held += d
    const lines = held.split('\n')
    held = lines.pop()
    for (const l of lines) {
      if (want === 'echo') sock.write(`${l}\n`)
      else if (want === 'desk') {
        heard()
        const m = JSON.parse(l)
        const does = async () => {
          const v = await DOES[m.do](m)
          if (!UNANSWERED.has(m.do)) sock.write(`${JSON.stringify(v)}\n`)
        }
        does().catch((e) => {
          console.log(`FAILED on this side, at ${m.do}: ${e.stack}`)
          void ends(3)
        })
      } else {
        const m = JSON.parse(l)
        want = m.want
        if (want === 'lines') {
          let i = 0
          const more = () => {
            while (i < m.n && !sock.destroyed) if (!sock.write(`{"i":${i++}}\n`)) return void sock.once('drain', more)
          }
          more()
        } else if (want === 'long') {
          const text = '가나다라마바사 abc '.repeat(60_000)
          let line = Buffer.from(text).subarray(0, (1 << 20) - 1)
          // Whole letters, and then up to the last byte
          line = Buffer.from(line.toString('utf8').replace(/\uFFFD+$/, ''))
          line = Buffer.concat([line, Buffer.alloc((1 << 20) - 1 - line.length, 'z')])
          for (let i = 0; i < line.length; i += 7001) sock.write(line.subarray(i, i + 7001))
          sock.write(`\n${createHash('sha256').update(line).digest('hex')}\n`)
        } else if (want === 'half') sock.write('"whole"\n"ha', () => sock.destroy())
        else if (want === 'endless') sock.write('"'.padEnd(3 << 20, 'a'))
        else if (want === 'end') sock.write('"bye"\n', () => sock.destroy())
      }
    }
  })
})
server.on('tlsClientError', (e) => console.log(`(a connection that did not finish: ${e.code ?? e.message})`))
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address()
  phone.install(o.app)
  phone.reach(port)
  heard()
  phone.start(`${port}/${pin}`)
})
