// A scenario-driven fake ACP v1 agent: `node fakeAcpV1.mjs <scenario.json> <record.jsonl>` (S5 Task 2). The scenario
// (fakeAcpV1.ts, FakeScenario) says what initialize and session/new answer and what each prompt turn does, one step at a
// time. Every message received is appended to the record file as {"dir":"in","msg":...} and every answer to one of its
// own requests as {"dir":"answer","msg":...}, one JSON per line, before the agent acts on it.
//
// A turn answers its prompt only when a step says so (`stop`, `promptError`, a `waitCancel` that is not ignored); a turn
// whose steps run out without one stays open. Prompt i runs turns[min(i, turns.length - 1)]; with no turns at all, each
// prompt ends at once with end_turn.
//
// session/load (Task 3) asks one permission first when `loadPermission` (id 'load-perm') and waits for its answer, then
// streams `history` as session/updates and answers; session/resume answers at once and replays nothing. Either takes the
// session id it is given for every later message, and answers the scenario's newSession.configOptions when there are any,
// else {}; with `loadError` both answer that error instead (an agent that does not hold the session asked for). Neither
// checks the capabilities the scenario declares: the client is the one that must. With `initializeError`, initialize
// answers that error. With `refuseMcp`, session/new, session/load and session/resume answer that error when their
// `mcpServers` is not empty.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [scenarioFile, recordFile] = process.argv.slice(2)
const s = JSON.parse(readFileSync(scenarioFile, 'utf8'))
/** The session's id: session/new's, or the one session/load or session/resume opened. */
let sessionId = s.newSession?.sessionId ?? 'p1'
/** What session/set_config_option changes and answers. */
let configOptions = Array.isArray(s.newSession?.configOptions) ? s.newSession.configOptions : undefined

const record = (dir, msg) => appendFileSync(recordFile, JSON.stringify({ dir, msg }) + '\n')
/** Resolves once the stream has taken the bytes, so the steps after it see them written in order. */
const write = (chunk) => new Promise((resolve) => process.stdout.write(chunk, () => resolve()))
const frame = (obj) => JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n'
const send = (obj) => write(frame(obj))
const updateOf = (u) => ({ method: 'session/update', params: { sessionId, update: u } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let prompts = 0
let nextId = 1000
/** Requests of this agent waiting for their answers: id -> how many answers are still due, and who waits. */
const waiting = new Map()
/** The turn in flight: its prompt id, whether a session/cancel arrived, and the waitCancel step waiting for one. */
let turn = null

const ask = (id, method, params, copies) =>
  new Promise((resolve) => {
    waiting.set(String(id), { left: copies, resolve })
    for (let i = 0; i < copies; i++) void send({ id, method, params })
  })

async function respond(t, result) {
  await send({ id: t.id, result })
  if (t.twice) await send({ id: t.id, result })
}

async function runTurn(id) {
  const turns = Array.isArray(s.turns) && s.turns.length > 0 ? s.turns : [[{ stop: 'end_turn' }]]
  const steps = turns[Math.min(prompts, turns.length - 1)]
  prompts++
  const t = { id, cancelled: false, wake: null, twice: false }
  turn = t
  for (const step of steps) {
    if ('update' in step) await send(updateOf(step.update))
    else if ('splitUtf8' in step) {
      // Two writes, cut one byte into the first multibyte character
      const bytes = Buffer.from(frame(updateOf(step.splitUtf8)), 'utf8')
      const first = bytes.findIndex((b) => b >= 0x80)
      const cut = first >= 0 ? first + 1 : Math.floor(bytes.length / 2)
      await write(bytes.subarray(0, cut))
      await sleep(step.gapMs ?? 50)
      await write(bytes.subarray(cut))
    } else if ('oversizeChars' in step) await write('x'.repeat(step.oversizeChars) + '\n')
    else if ('raw' in step) await write(step.raw + '\n')
    else if ('sleepMs' in step) await sleep(step.sleepMs)
    else if ('permission' in step) {
      const params = { sessionId: step.sessionId ?? sessionId, toolCall: step.permission.toolCall, options: step.permission.options }
      await ask(step.id ?? nextId++, 'session/request_permission', params, step.duplicate === true ? 2 : 1)
    } else if ('request' in step) await ask(nextId++, step.request.method, step.request.params, 1)
    else if ('respondTwice' in step) t.twice = true
    else if ('promptError' in step) {
      await send({ id, error: step.promptError })
      return
    } else if ('waitCancel' in step) {
      if (!t.cancelled) await new Promise((resolve) => (t.wake = resolve))
      if (step.ignore !== true) {
        await respond(t, { stopReason: 'cancelled' })
        return
      }
    } else if ('exit' in step) process.exit(step.exit)
    else if ('stop' in step) {
      await respond(t, { stopReason: step.stop })
      return
    }
  }
}

/** What session/load and session/resume answer. */
const reopened = () => (configOptions ? { configOptions } : {})

async function load(id) {
  if (s.loadPermission === true) {
    const toolCall = { toolCallId: 't-old', kind: 'edit', title: 'Edit old.txt', status: 'pending' }
    const options = [{ optionId: 'allow-1', kind: 'allow_once', name: 'Allow' }, { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }]
    await ask('load-perm', 'session/request_permission', { sessionId, toolCall, options }, 1)
  }
  for (const u of Array.isArray(s.history) ? s.history : []) await send(updateOf(u))
  await send({ id, result: reopened() })
}

function capabilities() {
  const session = {}
  for (const [k, v] of Object.entries(s.sessionCapabilities ?? {})) if (v === true) session[k] = {}
  return {
    loadSession: s.loadSession === true,
    ...(Object.keys(session).length > 0 ? { sessionCapabilities: session } : {}),
    ...(s.promptCapabilities ? { promptCapabilities: s.promptCapabilities } : {})
  }
}

/** With `refuseMcp`, an open that carries MCP servers is answered that error (an agent that takes no `mcpServers`). */
const refusesMcp = (msg) => s.refuseMcp !== undefined && msg.params?.mcpServers?.length > 0

function onRequest(msg) {
  const reply = (result) => void send({ id: msg.id, result })
  const fail = (e) => void send({ id: msg.id, error: e })
  switch (msg.method) {
    case 'initialize':
      if (s.initializeError) return fail(s.initializeError)
      return reply({
        protocolVersion: s.protocolVersion ?? 1,
        agentCapabilities: capabilities(),
        agentInfo: s.agentInfo ?? { name: 'fake-v1', version: '1.0.0' },
        authMethods: []
      })
    case 'session/new':
      if (refusesMcp(msg)) return fail(s.refuseMcp)
      if (s.newSession?.error) return fail(s.newSession.error)
      return reply({ sessionId, ...(configOptions ? { configOptions } : {}) })
    case 'session/load':
      if (refusesMcp(msg)) return fail(s.refuseMcp)
      if (s.loadError) return fail(s.loadError)
      sessionId = msg.params?.sessionId ?? sessionId
      return void load(msg.id)
    case 'session/resume':
      if (refusesMcp(msg)) return fail(s.refuseMcp)
      if (s.loadError) return fail(s.loadError)
      sessionId = msg.params?.sessionId ?? sessionId
      return reply(reopened())
    case 'session/prompt':
      return void runTurn(msg.id)
    case 'session/set_config_option':
      if (s.setConfig === 'ignored') return reply({ configOptions })
      if (s.setConfig) return fail(s.setConfig)
      configOptions = (configOptions ?? []).map((o) => (o.id === msg.params?.configId ? { ...o, currentValue: msg.params?.value } : o))
      return reply({ configOptions })
    case 'session/close':
      if (s.closeError) return fail(s.closeError)
      return reply({})
    default:
      return fail({ code: -32601, message: `method not found: ${msg.method}` })
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (typeof msg !== 'object' || msg === null) return
  if (typeof msg.method === 'string') {
    record('in', msg)
    if (msg.id !== undefined && msg.id !== null) return onRequest(msg)
    if (msg.method === 'session/cancel' && turn !== null) {
      turn.cancelled = true
      turn.wake?.()
    }
    return
  }
  record('answer', msg)
  const w = waiting.get(String(msg.id))
  if (!w) return
  w.left--
  if (w.left <= 0) {
    waiting.delete(String(msg.id))
    w.resolve(msg)
  }
})
// The client went away: so does the agent
rl.on('close', () => process.exit(0))
