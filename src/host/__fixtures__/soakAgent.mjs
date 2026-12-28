// A fake ACP agent for the UA-49 soak (acpSessions.soak.test.ts): `node soakAgent.mjs <folder>`. As it starts it starts
// a child of its own that only waits, as a tool an agent runs would, and leaves an empty file `<its pid>.<the child's
// pid>.<a token>` in the folder, so the soak can see that a session's end ends the agent's tree and not the agent alone
// (the token, since Windows gives the PIDs of a pair that ended to the next pair soon: two files of the same name were
// one agent short at the end of a 20 minute run). The child
// is handed the folder too, so the agent's and the child's command lines both name it: a PID still answering at the end
// is one of the soak's only when its command line says so. Its stdin
// closing ends it with its child, as a well-behaved agent ends; a crash leaves the child behind, as a real crash does.
//
// The prompt is `<word> <tag> <n>`: the session's tag and the turn's number are said back in every chunk, so the soak can
// tell a session's turns from another's. `turn` streams a reply in three chunks and ends; `slow` says one chunk and waits
// for session/cancel, then answers cancelled; `stubborn` says one chunk and answers nothing, the cancel included; `crash`
// says one chunk and exits.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

const [folder] = process.argv.slice(2)
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)', folder], { stdio: 'ignore' })
writeFileSync(path.join(folder, `${process.pid}.${child.pid}.${randomBytes(4).toString('hex')}`), '')

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const say = (sessionId, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// A reply long enough that a turn kept twice, or never let go, shows in the heap
const PAD = 'x'.repeat(400)

/** The prompt that waits for its cancel, by its request id. */
let waitingCancel = null

async function prompt(id, params) {
  const sessionId = params?.sessionId
  const asked = (Array.isArray(params?.prompt) ? params.prompt : []).map((b) => (b?.type === 'text' ? b.text : '')).join('\n')
  const [word, tag, n] = asked.split(' ')
  say(sessionId, `reply ${tag} ${n} part 1 ${PAD}`)
  if (word === 'turn') {
    for (const part of [2, 3]) {
      await sleep(Math.floor(Math.random() * 20))
      say(sessionId, ` reply ${tag} ${n} part ${part} ${PAD}`)
    }
    return send({ id, result: { stopReason: 'end_turn' } })
  }
  if (word === 'slow') return void (waitingCancel = id)
  if (word === 'stubborn') return
  if (word === 'crash') process.exit(3)
  send({ id, result: { stopReason: 'end_turn' } })
}

function onRequest({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'soak', version: '1.0.0' }, authMethods: [] } })
    case 'session/new':
      return send({ id, result: { sessionId: `soak-${process.pid}` } })
    case 'session/prompt':
      return void prompt(id, params)
    case 'session/close':
      return send({ id, result: {} })
    default:
      return send({ id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    let m
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (typeof m !== 'object' || m === null || typeof m.method !== 'string') return
    if (m.id !== undefined && m.id !== null) return onRequest(m)
    if (m.method === 'session/cancel' && waitingCancel !== null) {
      send({ id: waitingCancel, result: { stopReason: 'cancelled' } })
      waitingCancel = null
    }
  })
  .on('close', () => {
    child.kill()
    process.exit(0)
  })
