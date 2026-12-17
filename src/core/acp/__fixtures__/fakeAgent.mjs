// A fake ACP agent for the client's tests: `node fakeAgent.mjs <mode> [--message <text>]`.
// One mode per behavior (see the switch in runPrompt). The final message text is `--message` when given,
// otherwise the mode's own default, so later tasks can reuse it. `--retry-message <text>` is the message of every turn after
// the first in 'no-verdict-then-verdict'; `--record <file>` appends each received prompt text to <file>, one JSON string per line;
// `--echo-env <NAME>` also appends `env <NAME>=<value>` there, once, when the first prompt arrives.
// `--usage-update` sends a usage_update (500 of 1000, USD 0.42) as each turn begins, before the mode's own behaviour.
// `--error-message <text>` replaces the error text of 'auth-required' and 'new-session-error'; `--title <text>` the tool
// call's title in 'edits-without-asking' and 'works'; `--stop-reason <text>` the stop reason of 'stop-reason'. A
// session/cancel is recorded as `cancel <sessionId>` in the `--record` file. 'endless-line' writes 9 MiB on stdout with no
// newline, past the 8 MiB protocol line cap, and then nothing: a line that never ends (S5 Task 12 follow-up).
//
// The contract behaviours (universal agents Task 20) read which role a prompt gives them: Astera's brief of a Task (it
// ends with "How this task ends") or of a review (it asks for "Your verdict"). On a Task's brief the agent writes work.txt
// in its folder and reports; on a review's it gives an approved verdict as a fenced json block; anything else ends the
// turn with its message.
// - 'approve' without `--message`: so. With `--message` every turn ends with that message, as it always did.
// - 'needs-permission': as 'approve', asking session/request_permission first, an edit before it writes (it writes only
//   when allowed, and reports FAILED otherwise) and a read before it reviews.
// - 'fails-first-then-passes': as 'approve', but its first Task brief writes `broken`, which no check passes, and every
//   later one `worked`. The briefs are counted in the `--state <file>` it is given, across its processes.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const mode = argv[0] ?? 'approve'
const option = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const mi = argv.indexOf('--message')
const message = mi >= 0 ? argv[mi + 1] : undefined
const errorMessage = option('--error-message')
const toolTitle = option('--title') ?? 'Edit b.txt'
const stopReason = option('--stop-reason') ?? 'end_turn'
const ri = argv.indexOf('--retry-message')
const retryMessage = ri >= 0 ? argv[ri + 1] : undefined
const ci = argv.indexOf('--record')
const recordFile = ci >= 0 ? argv[ci + 1] : undefined
const ei = argv.indexOf('--echo-env')
const echoEnv = ei >= 0 ? argv[ei + 1] : undefined

const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
// `noisy` echoes numeric ids as strings, as some real agents do.
const reply = (id, result) => send({ id: mode === 'noisy' ? String(id) : id, result })
const fail = (id, code, text) => send({ id, error: { code, message: text } })
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

let modeSet = false
let prompts = 0
/** The prompt 'cancellable' holds until a session/cancel. */
let pendingPrompt = null
let agentId = 100
const waiting = new Map()
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = agentId++
    waiting.set(String(id), resolve)
    send({ id, method, params })
  })
const permission = (kind, title) =>
  ask('session/request_permission', {
    sessionId: 's1',
    toolCall: { toolCallId: 't1', kind, title, status: 'pending' },
    options: [
      { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
      { optionId: 'reject', name: 'No', kind: 'reject_once' }
    ]
  })
const outcomeOf = (r) => (r.result?.outcome?.outcome === 'selected' ? r.result.outcome.optionId : 'cancelled')
const finish = (id, text) => {
  chunk(text)
  reply(id, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } })
}

const WORK_BRIEF = '## How this task ends (assembled by Astera'
const REVIEW_BRIEF = '## Your verdict'
const FENCE = '`'.repeat(3)
const APPROVED = [
  'I read the change and it meets the criteria.',
  '',
  `${FENCE}json`,
  JSON.stringify({ outcome: 'approved', summary: 'work.txt holds the word worked.', issues: [] }),
  FENCE
].join('\n')

/** The Task briefs this agent has been given before, across its processes (`--state`). */
const briefsBefore = () => {
  const file = option('--state')
  if (file === undefined) return null
  const n = existsSync(file) ? Number(readFileSync(file, 'utf8')) || 0 : 0
  writeFileSync(file, String(n + 1))
  return n
}

/** One turn of a contract behaviour, by the role its prompt gives it. */
async function contractTurn(id, text) {
  const asks = mode === 'needs-permission'
  // A review's prompt quotes the Task it reviews, so the review is told apart first
  if (text.includes(REVIEW_BRIEF)) {
    if (asks) {
      update({ sessionUpdate: 'tool_call', toolCallId: 't2', kind: 'read', status: 'pending', title: 'Read work.txt' })
      const r = await permission('read', 'Read work.txt')
      if (outcomeOf(r) !== 'allow-once') return finish(id, `I could not read the change (${outcomeOf(r)}).`)
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' })
    }
    return finish(id, APPROVED)
  }
  if (text.includes(WORK_BRIEF)) {
    let content = 'worked'
    if (mode === 'fails-first-then-passes') {
      const before = briefsBefore()
      if (before === null) return fail(id, -32602, 'fails-first-then-passes needs --state <file>')
      if (before === 0) content = 'broken'
    }
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', status: 'pending', title: 'Edit work.txt' })
    if (asks) {
      const r = await permission('edit', 'Edit work.txt')
      if (outcomeOf(r) !== 'allow-once') {
        update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
        return finish(id, `FAILED: the edit was not allowed (${outcomeOf(r)})`)
      }
    }
    writeFileSync('work.txt', content)
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    return finish(id, `Wrote work.txt\nIt holds the word ${content}. Nothing is left.`)
  }
  return finish(id, message ?? 'APPROVE')
}

async function runPrompt(id, text) {
  prompts++
  if (argv.includes('--usage-update'))
    await new Promise((resolve) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 500, size: 1000, cost: { amount: 0.42, currency: 'USD' } } } }) + '\n', resolve))
  switch (mode) {
    case 'approve':
      return message === undefined ? contractTurn(id, text) : finish(id, message)
    case 'needs-permission':
    case 'fails-first-then-passes':
      return contractTurn(id, text)
    case 'reject':
      return finish(id, message ?? 'REJECT')
    case 'noisy': {
      process.stdout.write('Loaded cached credentials.\n')
      send({ method: 'auth/status_update', params: { email: 'someone@example.com' } })
      send({ method: '_auth/status_update', params: { email: 'someone@example.com' } })
      const r = await ask('fs/read_text_file', { sessionId: 's1', path: 'a.txt' })
      return finish(id, message ?? `noisy ok fs:${r.error?.code}`)
    }
    case 'auto-mode':
      if (!modeSet) process.exit(2)
      return finish(id, message ?? 'mode set')
    case 'asks-edit': {
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', status: 'pending', title: 'Edit a.txt' })
      const r = await permission('edit', 'Edit a.txt')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
      return finish(id, message ?? `outcome:${outcomeOf(r)}`)
    }
    case 'stops-when-declined': {
      // Copilot, Qwen Code: a declined request ends the turn with no word, as if it were done; `--always` in every turn
      if (prompts > 1 && !argv.includes('--always')) return finish(id, retryMessage ?? message ?? 'went on')
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'pending', title: 'npm test' })
      const r = await permission('execute', 'npm test')
      if (outcomeOf(r) === 'allow-once') return finish(id, 'tested')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
      return reply(id, { stopReason: 'end_turn' })
    }
    case 'asks-read': {
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'read', status: 'pending', title: 'Read a.txt' })
      const r = await permission('read', 'Read a.txt')
      if (outcomeOf(r) !== 'allow-once') process.exit(4)
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
      return finish(id, message ?? 'read allowed')
    }
    case 'edits-without-asking':
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', status: 'pending', title: toolTitle })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' })
      return // never answers: the client must abort the turn
    case 'hang-prompt':
      // Never answers, and a session/cancel changes nothing: an agent that ignores it
      chunk('partial')
      return
    case 'cancellable':
    case 'asks-after-cancel':
      // Works until the client sends session/cancel, then ends the turn with `cancelled`, as ACP asks
      // ('asks-after-cancel' first asks a permission the cancel crossed)
      chunk('working')
      pendingPrompt = id
      return
    case 'exit-mid-turn':
      // Exits only once the write has been handed over, so the stderr tail a test reads cannot lose the race (final fix wave D3)
      process.stderr.write('agent crashed: out of memory\n', () => process.exit(3))
      return
    case 'no-verdict-then-verdict':
      return finish(id, prompts === 1 ? (message ?? 'no verdict yet') : (retryMessage ?? message ?? 'verdict given'))
    case 'stop-reason':
      chunk(message ?? 'stopped')
      return reply(id, { stopReason })
    case 'no-verdict-twice':
      return finish(id, message ?? 'no verdict yet')
    case 'asks-twice': {
      // Two permission requests at once, as parallel tool calls make them (Phase 5 A1 final review I6)
      const [first, second] = await Promise.all([permission('edit', 'Edit a.txt'), permission('edit', 'Edit b.txt')])
      return finish(id, `outcomes:${outcomeOf(first)},${outcomeOf(second)}`)
    }
    case 'kimi-asks': {
      // As Kimi Code 2.10.1 asks before a command: the tool's name for a title, what it would do in the last of its texts
      const text = (t) => ({ type: 'content', content: { type: 'text', text: t } })
      const r = await ask('session/request_permission', {
        sessionId: 's1',
        toolCall: { toolCallId: 't1', title: 'Bash', content: [text('mkdir a'), text('Requesting approval to Running: mkdir a')] },
        options: [{ optionId: 'allow-once', name: 'Approve once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }]
      })
      return finish(id, `outcome:${outcomeOf(r)}`)
    }
    case 'narrates-then-fails':
      // As a real agent: it says what it does before a tool call, then ends with its own report (Phase 5 A1 final review C1)
      chunk('I will look at the files first.')
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'read', status: 'pending', title: 'Read a.txt' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
      chunk('FAILED: a.txt is missing')
      return finish(id, ['', 'Nothing was changed.'].join(String.fromCharCode(10)))
    case 'endless-line': {
      const mib = 'x'.repeat(1024 * 1024)
      for (let i = 0; i < 9; i++) await new Promise((resolve) => process.stdout.write(mib, resolve))
      return
    }
    case 'works': {
      // A worker (Phase 5 A1): asks before it writes work.txt in its folder, writes it only when allowed
      const title = option('--title') ?? 'Edit work.txt'
      update({ sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', status: 'pending', title })
      const r = await permission('edit', title)
      if (outcomeOf(r) !== 'allow-once') {
        update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
        return finish(id, `FAILED: the edit was not allowed (${outcomeOf(r)})`)
      }
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' })
      writeFileSync('work.txt', 'worked')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
      return finish(id, message ?? ['Wrote work.txt', 'It holds the word worked. Nothing is left.'].join(String.fromCharCode(10)))
    }
    default:
      return fail(id, -32603, `unknown mode ${mode}`)
  }
}

function onRequest(msg) {
  switch (msg.method) {
    case 'initialize':
      if (mode === 'hang-initialize') return
      return reply(msg.id, {
        protocolVersion: mode === 'bad-version' ? 2 : 1,
        agentCapabilities: {},
        agentInfo: { name: 'fake-agent', title: 'Fake Agent', version: '0.0.1' },
        authMethods: []
      })
    case 'session/new':
      if (mode === 'auth-required') return fail(msg.id, -32000, errorMessage ?? 'Gemini API key is missing or not configured.')
      if (mode === 'new-session-error') return fail(msg.id, -32603, errorMessage ?? 'internal error')
      // As Kimi Code and Qwen Code say it, as an option; this one cannot be changed
      if (mode === 'auto-option')
        return reply(msg.id, { sessionId: 's1', configOptions: [{ id: 'mode', name: 'Mode', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }, { value: 'default', name: 'Default' }] }] })
      if (mode === 'auto-mode') {
        return reply(msg.id, {
          sessionId: 's1',
          modes: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: 'Auto' }, { id: 'default', name: 'Default' }] }
        })
      }
      return reply(msg.id, { sessionId: 's1' })
    case 'session/set_mode':
      if (msg.params?.modeId === 'default') modeSet = true
      return reply(msg.id, {})
    case 'session/prompt':
      if (recordFile && echoEnv && prompts === 0) appendFileSync(recordFile, JSON.stringify(`env ${echoEnv}=${process.env[echoEnv] ?? ''}`) + '\n')
      if (recordFile) appendFileSync(recordFile, JSON.stringify(msg.params?.prompt?.[0]?.text ?? '') + '\n')
      return void runPrompt(msg.id, String(msg.params?.prompt?.[0]?.text ?? ''))
    default:
      return fail(msg.id, -32601, 'method not found')
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.method !== undefined && msg.id !== undefined) return onRequest(msg)
  if (msg.method === 'session/cancel') {
    // A notification: recorded with its session id; only 'cancellable' ends its turn on it
    if (recordFile) appendFileSync(recordFile, JSON.stringify(`cancel ${msg.params?.sessionId ?? ''}`) + '\n')
    if (mode === 'asks-after-cancel' && pendingPrompt !== null) {
      // A request already on its way when the cancel came: the client must answer it cancelled, not allow it
      const id = pendingPrompt
      pendingPrompt = null
      void permission('edit', 'Edit late.txt').then((r) => {
        if (recordFile) appendFileSync(recordFile, JSON.stringify(`permission after cancel: ${outcomeOf(r)}`) + '\n')
        reply(id, { stopReason: 'cancelled' })
      })
      return
    }
    if (pendingPrompt !== null && msg.params?.sessionId === 's1') {
      reply(pendingPrompt, { stopReason: 'cancelled' })
      pendingPrompt = null
    }
    return
  }
  const w = waiting.get(String(msg.id))
  if (w) {
    waiting.delete(String(msg.id))
    w(msg)
  }
})
