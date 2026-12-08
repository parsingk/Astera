// A stand-in for node and git in process.test.ts, run as `node fake-cli.mjs <what> ...`:
//   echo <args...>        prints its arguments as JSON, exactly as it got them
//   sleep <ms>            waits, then exits 0
//   tree                  starts a grandchild, prints {"child":<pid>,"grand":<pid>}, then waits for a minute
//   flood <bytes>         writes that many bytes of "x" as fast as it can, then waits for a minute
//   split                 writes "é" as its two UTF-8 bytes in two writes 100 ms apart, a line end, then waits
//   cwd                   prints the folder it runs in
//   env <names...>        prints {name: value or null} for each name, as JSON
//   lines <n>             prints "line <i>" for i from 0 to n - 1, one a line, then exits
//   orphan                starts a grandchild that keeps its stdout and lives 20 s in a group of its own, prints
//                         {"grand":<pid>} and exits at once (a globalSetup's server, say)
import { spawn } from 'node:child_process'

const [what, ...rest] = process.argv.slice(2)
const hold = () => setTimeout(() => {}, 60_000)

if (what === 'echo') {
  process.stdout.write(JSON.stringify(rest))
} else if (what === 'env') {
  process.stdout.write(JSON.stringify(Object.fromEntries(rest.map((n) => [n, process.env[n] ?? null]))))
} else if (what === 'lines') {
  let text = ''
  for (let i = 0; i < Number(rest[0]); i++) text += `line ${i}\n`
  process.stdout.write(text)
} else if (what === 'orphan') {
  const grand = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true })
  grand.unref()
  process.stdout.write(`${JSON.stringify({ grand: grand.pid })}\n`)
} else if (what === 'cwd') {
  process.stdout.write(process.cwd())
} else if (what === 'sleep') {
  setTimeout(() => {}, Number(rest[0]))
} else if (what === 'tree') {
  const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  process.stdout.write(`${JSON.stringify({ child: process.pid, grand: grand.pid })}\n`)
  hold()
} else if (what === 'flood') {
  const total = Number(rest[0])
  const chunk = 'x'.repeat(16 * 1024)
  let sent = 0
  const more = () => {
    while (sent < total) {
      const n = Math.min(chunk.length, total - sent)
      sent += n
      if (!process.stdout.write(chunk.slice(0, n))) return void process.stdout.once('drain', more)
    }
    hold()
  }
  more()
} else if (what === 'split') {
  process.stdout.write(Buffer.from([0xc3]))
  setTimeout(() => {
    process.stdout.write(Buffer.from([0xa9, 0x0a]))
    hold()
  }, 100)
} else {
  process.stderr.write(`fake-cli: unknown ${what}\n`)
  process.exit(2)
}
