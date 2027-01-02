// A stdio MCP server for the Gateway's tests. argv: <pidFile> [silent|slow|stubborn|modern|keyless]. It appends its pid to
// pidFile when it starts; `silent` never answers `initialize`, `slow` answers it after 800 ms, `stubborn` keeps running
// when its stdin ends. `modern` speaks only MCP 2026-07-28: `modern-stubborn` also keeps running, `modern-mute` never
// answers `server/discover`, and `modern-deaf` gives no subscription. `keyless` refuses both revisions, each with its own
// words. `<pidFile>.events` notes what it was asked, and `beside <pid>` for each earlier process still there at its start.
// A file `<pidFile>.mode` names the mode in place of the argument, so a server can come back different. Tools: echo, env
// (says whether a variable is set, never its value), crash, hang, roots (asks the client for its roots), progress, list (a
// result that is an array), either (a result whose schema is a union), bare (a result without content), fail (a result that is an error), refuse (an error of its own), ask (asks the person), and
// params (what it was sent). One resource and one prompt.
const fs = require('fs')
const [pidFile, argMode] = process.argv.slice(2)
const mode = fs.existsSync(`${pidFile}.mode`) ? fs.readFileSync(`${pidFile}.mode`, 'utf8').trim() : argMode
const modern = mode?.startsWith('modern') ?? false
const event = (e) => fs.appendFileSync(`${pidFile}.events`, `${e}\n`)
for (const pid of fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean) : []) {
  try {
    process.kill(Number(pid), 0)
    event(`beside ${pid}`)
  } catch {
    // ended
  }
}
fs.appendFileSync(pidFile, `${process.pid}\n`)
if (mode?.endsWith('stubborn')) {
  process.stdin.on('end', () => {})
  setInterval(() => {}, 1000)
}
let buf = ''
let nextId = 1
const waiting = new Map()
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const fail = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } })
// Every result of the 2026-07-28 revision says that it is complete
const reply = (id, result) => send({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result } : result })
// and every list how long it may be kept
const list = (id, result) => reply(id, modern ? { ttlMs: 0, cacheScope: 'private', ...result } : result)
const INFO = { name: 'echo-fixture', version: '1.0.0' }
const CAPABILITIES = { tools: { listChanged: true }, resources: { subscribe: true }, prompts: {}, logging: {} }
const TOOLS = ['echo', 'env', 'crash', 'hang', 'roots', 'changed', 'split', 'progress', 'fail', 'refuse', 'ask', 'params', 'bare']
/** The id of the open `subscriptions/listen`: a 2026-07-28 server sends its changes only there. */
let listening = null
const changed = () => send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', ...(modern ? { params: { _meta: { 'io.modelcontextprotocol/subscriptionId': listening } } } : {}) })
const text = (t) => ({ content: [{ type: 'text', text: t }] })
process.stdin.on('data', (c) => {
  buf += c.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    const m = JSON.parse(line)
    if (m.id !== undefined && m.method === undefined) {
      waiting.get(m.id)?.(m.result)
      waiting.delete(m.id)
      continue
    }
    if (m.method === 'notifications/cancelled') {
      event(`cancelled ${m.params.requestId}`)
      continue
    }
    if (m.method === 'server/discover') {
      event('server/discover')
      if (mode === 'modern-mute') continue
      if (modern) list(m.id, { supportedVersions: ['2026-07-28'], capabilities: CAPABILITIES, instructions: 'fixture', _meta: { 'io.modelcontextprotocol/serverInfo': INFO } })
      else fail(m.id, -32601, mode === 'keyless' ? 'nothing to discover' : 'Method not found')
      continue
    }
    if (m.method === 'subscriptions/listen' && modern) {
      if (mode === 'modern-deaf') {
        fail(m.id, -32603, 'no subscriptions here')
        continue
      }
      listening = m.id
      send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { notifications: m.params.notifications, _meta: { 'io.modelcontextprotocol/subscriptionId': m.id } } })
      continue
    }
    if (m.method === 'initialize') {
      if (mode === 'silent') continue
      if (modern) {
        fail(m.id, -32022, `Unsupported protocol version: ${m.params.protocolVersion}`, { supported: ['2026-07-28'], requested: m.params.protocolVersion })
        continue
      }
      if (mode === 'keyless') {
        fail(m.id, -32603, 'ECHO_KEY is not set')
        continue
      }
      if (mode === 'slow') {
        const id = m.id
        const version = m.params.protocolVersion
        setTimeout(() => reply(id, { protocolVersion: version, capabilities: { tools: { listChanged: true } }, serverInfo: INFO }), 800)
        continue
      }
      reply(m.id, { protocolVersion: m.params.protocolVersion, capabilities: CAPABILITIES, serverInfo: INFO, instructions: 'fixture' })
    } else if (m.method === 'tools/list') {
      const tools = TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: { text: { type: 'string' }, name: { type: 'string' } } } }))
      // An output that is not an object is the 2026-07-28 revision's own
      if (modern) {
        tools.push({ name: 'list', inputSchema: { type: 'object' }, outputSchema: { type: 'array', items: { type: 'number' } } })
        tools.push({ name: 'either', inputSchema: { type: 'object' }, outputSchema: { anyOf: [{ type: 'object' }, { type: 'number' }] } })
      }
      list(m.id, { tools, 'x-extra': 'kept' })
    } else if (m.method === 'tools/call') {
      const { name, arguments: args = {} } = m.params
      if (name === 'echo') reply(m.id, text(`echo: ${args.text ?? ''}`))
      else if (name === 'env') reply(m.id, text(process.env[args.name] === undefined ? 'unset' : 'set'))
      else if (name === 'crash') process.exit(3)
      else if (name === 'hang') {
        /* never answers */
      } else if (name === 'roots' && modern) {
        const given = m.params.inputResponses
        if (given) reply(m.id, text(JSON.stringify(given.where.roots)))
        else send({ jsonrpc: '2.0', id: m.id, result: { resultType: 'input_required', inputRequests: { where: { method: 'roots/list' } } } })
      } else if (name === 'roots') {
        const id = nextId++
        waiting.set(id, (r) => reply(m.id, text(JSON.stringify(r.roots))))
        send({ jsonrpc: '2.0', id, method: 'roots/list' })
      } else if (name === 'split') {
        process.stderr.write('abc')
        setTimeout(() => {
          process.stderr.write('def\n')
          reply(m.id, text('split'))
        }, 50)
      } else if (name === 'changed') {
        changed()
        reply(m.id, text('sent'))
      } else if (name === 'progress') {
        send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: m.params._meta?.progressToken, progress: 1, total: 2, message: 'halfway' } })
        reply(m.id, text('done'))
      } else if (name === 'list') reply(m.id, { content: [], structuredContent: [1, 2] })
      else if (name === 'either') reply(m.id, { ...text('n is 1'), structuredContent: { n: 1 } })
      else if (name === 'bare') reply(m.id, { structuredContent: { n: 1 } })
      else if (name === 'fail') reply(m.id, { ...text('it failed'), isError: true })
      else if (name === 'refuse') fail(m.id, -32050, 'not today', { why: 'rest' })
      else if (name === 'ask') {
        // `quietly`, a server that asks without looking at what the client said it can answer
        if (args.quietly) send({ jsonrpc: '2.0', id: m.id, result: { resultType: 'input_required', inputRequests: { q: { method: 'elicitation/create', params: { mode: 'form', message: 'Which?', requestedSchema: { type: 'object', properties: {} } } } } } })
        else fail(m.id, -32021, 'the client does not declare elicitation', { requiredCapabilities: { elicitation: {} } })
      } else if (name === 'params') reply(m.id, { ...text(JSON.stringify(m.params)), 'x-extra': 'kept' })
    } else if (m.method === 'resources/list') list(m.id, { resources: [{ uri: 'fixture://one', name: 'one' }] })
    else if (m.method === 'prompts/list') list(m.id, { prompts: [{ name: 'hello' }] })
    else if (m.method === 'logging/setLevel' || m.method === 'resources/subscribe') {
      event(m.method)
      reply(m.id, {})
    } else if (m.id !== undefined) reply(m.id, {})
  }
})
