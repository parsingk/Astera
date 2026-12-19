// An agent that says back what it is told, one word at a time, over the Agent Client Protocol (ACP): JSON-RPC messages
// on standard input and output, one per line. It is the smallest agent a plugin can add. Astera starts it with its own
// Node when a chat with it opens (the agent's `script` in package.json) and ends it when the chat closes; it needs no
// package, only Node's own modules. To make it your adapter, answer a prompt in answer() from your program instead.
import { createInterface } from 'node:readline'

/** How long it waits between two words, so a long message can be cancelled half way. */
const WORD_MS = 50
let sessions = 0
/** The turn in flight: its prompt's request id, and whether a cancel asked it to stop. */
let turn = null

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const reply = (id, result) => send({ id, result })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The text of a prompt's text blocks; anything else it was given (a file, an image) is left out. */
const textOf = (prompt) =>
  (Array.isArray(prompt) ? prompt : [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')

async function answer(id, sessionId, prompt) {
  const t = { id, cancelled: false }
  turn = t
  const words = textOf(prompt).match(/\s*\S+/g) ?? ['(nothing to say back)']
  for (const word of words) {
    if (t.cancelled) break
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: word } } } })
    await sleep(WORD_MS)
  }
  turn = null
  reply(id, { stopReason: t.cancelled ? 'cancelled' : 'end_turn' })
}

function onRequest({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'echo', title: 'Echo', version: '0.1.0' }, authMethods: [] })
    case 'session/new':
      return reply(id, { sessionId: `echo-${++sessions}` })
    case 'session/prompt':
      if (turn !== null) return send({ id, error: { code: -32602, message: 'a turn is already running' } })
      return void answer(id, params?.sessionId, params?.prompt)
    default:
      return send({ id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (typeof message !== 'object' || message === null || typeof message.method !== 'string') return
  if (message.id !== undefined && message.id !== null) return onRequest(message)
  // A notification: session/cancel stops the turn in flight at its next word
  if (message.method === 'session/cancel' && turn !== null) turn.cancelled = true
})
// Astera went away, or closed the chat: so does the agent
lines.on('close', () => process.exit(0))
