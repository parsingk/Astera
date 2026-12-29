// The computer's side of the proof (index.tsx): installs the app, answers it, and prints what it says.
//   node proof/drive.mjs --apk <file> --adb <file> --device <serial> [--cli "<command>"]
// `--cli` is an `astera` of a scratch profile whose computer lets phones in: with it the app pairs there. The app reaches this
// computer through `adb reverse`, and is removed at the end.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, createPublicKey, verify, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createServer } from 'node:tls'
import { parseArgs } from 'node:util'

const { values: o } = parseArgs({ options: { apk: { type: 'string' }, adb: { type: 'string' }, device: { type: 'string' }, cli: { type: 'string' }, keep: { type: 'boolean' } } })
const APP = 'run.astera.app'
const LIMIT_MS = 110_000

const adb = (...a) => execFileSync(o.adb, ['-s', o.device, ...a], { encoding: 'utf8', windowsHide: true })
const cli = (args) => {
  const p = spawn(`${o.cli} ${args}`, { shell: true, windowsHide: true })
  const got = { out: '', err: '' }
  p.stdout.on('data', (d) => (got.out += d))
  p.stderr.on('data', (d) => (got.err += d))
  return { got, done: new Promise((r) => p.on('close', () => r(JSON.parse(got.out || '{}').data))) }
}

const folder = mkdtempSync(join(tmpdir(), 'astera-proof-'))
const [keyFile, certFile] = [join(folder, 'key.pem'), join(folder, 'cert.pem')]
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '2', '-subj', '/CN=proof'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
const [key, cert] = [readFileSync(keyFile), readFileSync(certFile)]
rmSync(folder, { recursive: true })
const pin = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64url')

let secured = 0
let asked = null
let failed = 0
const ends = async (code) => {
  try {
    if (!o.keep) adb('uninstall', APP)
    adb('reverse', '--remove-all')
  } catch {}
  process.exit(code)
}
setTimeout(() => {
  console.log('NO ANSWER in time. What the phone logged:')
  console.log(adb('logcat', '-d', '-t', '400').split('\n').filter((l) => /ReactNativeJS|AndroidRuntime|FATAL|astera/i.test(l)).slice(-40).join('\n'))
  void ends(3)
}, LIMIT_MS).unref()

/** Not waited for: the app connects while it starts, and this side has to answer it. */
const start = (part) => spawn(o.adb, ['-s', o.device, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `astera://proof/${server.address().port}/${pin}/${part}`, APP], { windowsHide: true })

const desk = async (sock, m) => {
  const answer = (v) => sock.write(`${JSON.stringify(v)}\n`)
  if (m.say) {
    console.log(m.say)
    if (m.say.startsWith('FAILED')) failed++
  } else if (m.do === 'end') {
    console.log(failed ? `ENDED with ${failed} failed` : 'ENDED, all held')
    await ends(failed ? 1 : 0)
  } else if (m.do === 'again') {
    adb('shell', 'am', 'force-stop', APP)
    start('again')
  } else if (m.do === 'count') answer(secured)
  else if (m.do === 'threads') answer(adb('shell', `ps -T -p $(pidof ${APP}) -o CMD`).split('\n').filter((l) => l.includes('astera-link')).length)
  else if (m.do === 'network') {
    for (const what of ['wifi', 'data']) adb('shell', 'svc', what, m.on ? 'enable' : 'disable')
    // The system takes seconds over it, and more on the way off than on
    const there = () => !/Active default network: none/.test(adb('shell', 'dumpsys', 'connectivity'))
    for (let i = 0; i < 40 && there() !== m.on; i++) await sleep(250)
    answer(there() === m.on)
  } else if (m.do === 'home') {
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    await sleep(m.seconds * 1000)
    const { phones } = await cli('phones status').done
    start('first')
    answer(phones.some((p) => p.connected))
  }
  else if (m.do === 'digest') answer(createHash('sha256').update(m.text, 'utf8').digest('hex'))
  else if (m.do === 'verify') answer(verify('sha256', Buffer.from(m.text, 'utf8'), createPublicKey({ key: Buffer.from(m.publicKey, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(m.signature, 'base64url')))
  else if (m.do === 'pair') {
    if (!o.cli) return answer(null)
    asked = cli('phones pair')
    asked.done.then((said) => said ?? (console.log(asked.got.err.trim()), ends(1)))
    const look = setInterval(() => {
      const text = /astera-phone:v1:\S+/.exec(asked.got.err)?.[0]
      if (!text) return
      clearInterval(look)

      const port = /:(\d+):[\w-]{22}:/.exec(text)[1]
      adb('reverse', `tcp:${port}`, `tcp:${port}`)
      answer({ text, emulator: o.device.startsWith('emulator-') })
    }, 100)
  } else if (m.do === 'confirm') {
    const said = await asked.done
    console.log(`the digits are ${said.digits === m.digits ? 'the same' : 'NOT THE SAME'} on both sides`)
    const { projects } = await cli('phones status').done
    await cli(`phones approve ${m.digits} --project ${projects.map((p) => p.id).join(',')}`).done
  }
}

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
      else if (want === 'desk') void desk(sock, JSON.parse(l))
      else {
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
  adb('install', '-r', o.apk)
  adb('reverse', `tcp:${port}`, `tcp:${port}`)
  adb('logcat', '-c')
  start('first')
})
