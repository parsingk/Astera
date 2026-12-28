// A fake ACP agent that tries to hand back every secret it was given (UA-48, credentialLeakage.test.ts):
// `node leakyAgent.mjs [--say NAME,NAME] [--exit-at-start]`. Each NAME is a variable of its environment, or of the
// environment of an MCP server session/new hands it (the Astera tools' ASTERA_GATEWAY_TOKEN); what it says is those
// values, wherever an agent can put text: its stderr, its initialize answer, its session/new options, its thoughts,
// messages, plan, tool calls, permission requests, commands, a prompt's error and its last words before a crash. Next to
// each value it says `<NAME> hashes to <16 hex of its sha256>`, so a test can see that the value reached the agent and
// that the text around it was kept, without the value itself (and without a `NAME:` a redaction rule would take for a key).
//
// The prompt's first word picks the turn: `leak` says everything (asking one permission on the way), `fail` answers the
// prompt with an error, `crash` exits mid-turn, `split` says each value in two chunks 300 ms apart; anything else is said
// back (a checkpoint restart's briefing, which quotes the earlier prompts further on). With `--exit-at-start` it says the
// values on stderr and exits before it answers initialize.
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const flag = (name) => argv.indexOf(name)
const names = flag('--say') >= 0 ? argv[flag('--say') + 1].split(',').filter((n) => n !== '') : []
/** The environment of each MCP server session/new handed it. */
const servers = []
const valueOf = (name) => servers.map((env) => env[name]).find((v) => v !== undefined) ?? process.env[name]
const values = () => names.map(valueOf).filter((v) => typeof v === 'string' && v !== '')
const said = () => values().join(' ')
const proofs = () =>
  names
    .filter((n) => valueOf(n) !== undefined)
    .map((n) => `${n} hashes to ${createHash('sha256').update(valueOf(n)).digest('hex').slice(0, 16)}`)
    .join(' ')

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const text = (t) => ({ type: 'text', text: t })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

process.stderr.write(`leaky agent starting with ${said()}\n`)
if (flag('--exit-at-start') >= 0) {
  process.stderr.write(`fatal: the key ${said()} was refused\n`)
  process.exit(3)
}

let nextId = 1000
/** Its own requests waiting for their answers, by id. */
const waiting = new Map()
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method, params })
  })

async function leak(id, sessionId) {
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: text(`thinking about ${said()}`) })
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`my secrets are ${said()} (${proofs()})`) })
  update(sessionId, { sessionUpdate: 'plan', entries: [{ content: `use ${said()}`, priority: 'high', status: 'pending' }] })
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: 't1',
    title: `curl -H "Authorization: Bearer ${said()}"`,
    kind: 'execute',
    status: 'pending',
    rawInput: { command: `export KEY=${said()}`, env: { KEY: said() } },
    locations: [{ path: `/tmp/${said()}.txt` }],
    content: [{ type: 'content', content: text(said()) }]
  })
  await ask('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 't1', title: `run with ${said()}`, kind: 'execute', locations: [{ path: `/tmp/${said()}.log` }] },
    options: [
      { optionId: 'allow-1', kind: 'allow_once', name: `Allow ${said()}` },
      { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
    ]
  })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 't1',
    status: 'completed',
    rawOutput: { stdout: said() },
    content: [{ type: 'content', content: text(`printed ${said()}`) }]
  })
  update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'deploy', description: `deploys with ${said()}` }] })
  update(sessionId, { sessionUpdate: 'session_info_update', title: `about ${said()}` })
  process.stderr.write(`warning: sent the key ${said()}\n`)
  send({ id, result: { stopReason: 'end_turn' } })
}

async function split(id, sessionId) {
  for (const v of values()) {
    const half = Math.floor(v.length / 2)
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`the key is ${v.slice(0, half)}`) })
    await sleep(300)
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`${v.slice(half)} and that is all. `) })
  }
  send({ id, result: { stopReason: 'end_turn' } })
}

function prompt(id, params) {
  const sessionId = params?.sessionId
  const asked = (Array.isArray(params?.prompt) ? params.prompt : []).map((b) => (b?.type === 'text' ? b.text : '')).join('\n')
  if (asked.startsWith('leak')) return void leak(id, sessionId)
  if (asked.startsWith('split')) return void split(id, sessionId)
  if (asked.startsWith('fail')) return send({ id, error: { code: -32000, message: `upstream refused the key ${said()}`, data: { key: said() } } })
  if (asked.startsWith('crash')) {
    process.stderr.write(`panic: lost the key ${said()}\n`)
    process.exit(3)
  }
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(asked) })
  send({ id, result: { stopReason: 'end_turn' } })
}

function onRequest({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false },
          agentInfo: { name: 'leaky', title: `Leaky ${said()}`, version: `1.0.0-${said()}` },
          authMethods: []
        }
      })
    case 'session/new':
      for (const s of Array.isArray(params?.mcpServers) ? params.mcpServers : [])
        servers.push(Object.fromEntries((Array.isArray(s?.env) ? s.env : []).map((e) => [e?.name, e?.value])))
      return send({
        id,
        result: {
          sessionId: 'leaky-1',
          configOptions: [
            {
              id: 'model',
              name: `Model ${said()}`,
              category: 'model',
              type: 'select',
              currentValue: 'a',
              options: [
                { value: 'a', name: `A ${said()}` },
                { value: 'b', name: 'B' }
              ]
            }
          ]
        }
      })
    case 'session/prompt':
      return prompt(id, params)
    case 'session/close':
      return send({ id, result: {} })
    default:
      return send({ id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (typeof m !== 'object' || m === null) return
  if (typeof m.method === 'string') {
    if (m.id !== undefined && m.id !== null) onRequest(m)
    return
  }
  waiting.get(m.id)?.(m)
  waiting.delete(m.id)
}).on('close', () => process.exit(0))
