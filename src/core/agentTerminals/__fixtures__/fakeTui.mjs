// A stand-in for agy and opencode in the agent terminal tests: `node fakeTui.mjs [args...]` in a pty. No test runs a real
// agent. It reads lines typed into it and stays alive until its pty ends or it is told to exit:
// - `osc <body>` prints the OSC 7501 record `ESC ] 7501 ; <body> BEL`, as agy does with AGY_CLI_OSC7501=on;
// - `status <json>` writes <json> to ASTERA_AGENT_STATUS_OUT, as agy's statusLine capture or the OpenCode plugin does;
// - `whoami` writes `{"argv": [...], "cwd": "..."}` to ASTERA_AGENT_STATUS_OUT: the arguments it was started with and the
//   folder it runs in, so a test can see a path with a space or Hangul arrived as one argument;
// - `exit <code>` ends it with that code, as an agent the person quits (a test then needs no pty kill);
// - anything else is echoed back.
// Each write to the status file goes through a temp file and a rename, as the real writers do. The rename is retried
// while the Host holds the file open to read it, which Windows refuses a rename over.
import { renameSync, writeFileSync } from 'node:fs'

const writeStatus = (text) => {
  const out = process.env.ASTERA_AGENT_STATUS_OUT
  if (!out) return
  const tmp = `${out}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, out)
      return
    } catch (e) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e && e.code)) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}

const handle = (line) => {
  if (line.startsWith('osc ')) process.stdout.write(`\x1b]7501;${line.slice(4)}\x07`)
  else if (line.startsWith('status ')) writeStatus(line.slice(7))
  else if (line === 'whoami') writeStatus(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }))
  else if (line.startsWith('exit ')) process.exit(Number(line.slice(5)) || 0)
  else process.stdout.write(`${line}\r\n`)
}

let pending = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  pending += chunk
  for (let m = /\r\n|\r|\n/.exec(pending); m !== null; m = /\r\n|\r|\n/.exec(pending)) {
    const line = pending.slice(0, m.index)
    pending = pending.slice(m.index + m[0].length)
    if (line !== '') handle(line)
  }
})
process.stdin.on('error', () => {})
process.stdout.write('fake tui ready\r\n')
