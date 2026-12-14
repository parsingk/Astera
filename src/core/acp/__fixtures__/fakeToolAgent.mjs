// A fake ACP v1 agent that calls MCP tools, for a contract test: `node fakeToolAgent.mjs`. On session/new it starts
// params.mcpServers[0] (command, args and its env as name/value pairs over a copy of this process's env) and speaks MCP
// over that child's stdio: initialize, notifications/initialized, then tools/call. Prompt i runs the steps of
// JSON.parse(process.env.FAKE_TOOL_SCRIPT)[i], each { tool, arguments }; the string `$task` in an argument is the id of the
// Task the first delegate_task answered. Each tool's answer goes back as an agent_message_chunk, then the turn ends with
// end_turn. Every prompt's text is appended to process.env.FAKE_TOOL_LOG, one JSON string per line.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const script = JSON.parse(process.env.FAKE_TOOL_SCRIPT ?? '[]')
const logFile = process.env.FAKE_TOOL_LOG
const SESSION = 'p1'

const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
const chunk = (text) => send({ method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })

let child = null
let nextId = 1
const waiting = new Map()
const toChild = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
const rpc = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject })
    toChild({ id, method, params })
  })

async function openMcp(server) {
  const env = { ...process.env }
  for (const { name, value } of server.env ?? []) env[name] = value
  child = spawn(server.command, server.args ?? [], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  child.on('exit', () => {
    for (const w of waiting.values()) w.reject(new Error('the MCP server ended'))
    waiting.clear()
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const w = waiting.get(msg.id)
    if (w === undefined) return
    waiting.delete(msg.id)
    if (msg.error) w.reject(new Error(msg.error.message))
    else w.resolve(msg.result)
  })
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-tool-agent', version: '0.0.1' } })
  toChild({ method: 'notifications/initialized' })
}

/** The id of the Task the first delegate_task answered, for `$task`. */
let task = null
const fill = (v) =>
  v === '$task' ? task : Array.isArray(v) ? v.map(fill) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v

let prompts = 0
async function runPrompt(id, text) {
  const i = prompts++
  if (logFile) appendFileSync(logFile, JSON.stringify(text) + '\n')
  for (const step of script[i] ?? []) {
    const result = await rpc('tools/call', { name: step.tool, arguments: fill(step.arguments ?? {}) })
    const said = result?.content?.[0]?.text ?? ''
    if (step.tool === 'delegate_task' && task === null && result?.isError !== true) {
      try {
        task = JSON.parse(said).task?.id ?? null
      } catch {
        // an answer that is no JSON names no Task
      }
    }
    chunk(`${step.tool}${result?.isError === true ? ' (refused)' : ''}: ${said}`)
  }
  send({ id, result: { stopReason: 'end_turn' } })
}

async function onRequest(msg) {
  switch (msg.method) {
    case 'initialize':
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'fake-tool-agent', title: 'Fake Tool Agent', version: '0.0.1' }, authMethods: [] } })
    case 'session/new':
      try {
        const server = msg.params?.mcpServers?.[0]
        if (server) await openMcp(server)
      } catch (e) {
        return send({ id: msg.id, error: { code: -32603, message: String(e) } })
      }
      return send({ id: msg.id, result: { sessionId: SESSION } })
    case 'session/prompt':
      return void runPrompt(msg.id, String(msg.params?.prompt?.[0]?.text ?? '')).catch((e) => send({ id: msg.id, error: { code: -32603, message: String(e) } }))
    default:
      return send({ id: msg.id, error: { code: -32601, message: 'method not found' } })
  }
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.method !== undefined && msg.id !== undefined) void onRequest(msg)
  })
  .on('close', () => {
    child?.kill()
    process.exit(0)
  })
