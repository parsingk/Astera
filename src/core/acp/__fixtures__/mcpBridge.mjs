// A stand-in for `astera mcp serve` in a contract test: `node mcpBridge.mjs <port>`. It speaks MCP over stdio (one JSON per line),
// answers initialize and tools/list itself, and sends each tools/call as one JSON line
// { session: env.ASTERA_SESSION, token: env.ASTERA_GATEWAY_TOKEN, name, arguments } over TCP to 127.0.0.1:<port>. The line it gets
// back is { text, isError? }, and becomes the tool's result.
import net from 'node:net'
import { createInterface } from 'node:readline'

const port = Number(process.argv[2])
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')

function forward(line) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(line + '\n'))
    let got = ''
    socket.setEncoding('utf8')
    socket.on('data', (d) => {
      got += d
      const end = got.indexOf('\n')
      if (end < 0) return
      socket.end()
      resolve(got.slice(0, end))
    })
    socket.on('error', (e) => resolve(JSON.stringify({ isError: true, text: `bridge: ${e.message}` })))
  })
}

async function onCall(msg) {
  const { name, arguments: args } = msg.params ?? {}
  const answer = JSON.parse(await forward(JSON.stringify({ session: process.env.ASTERA_SESSION, token: process.env.ASTERA_GATEWAY_TOKEN, name, arguments: args })))
  send({ id: msg.id, result: { content: [{ type: 'text', text: String(answer.text) }], ...(answer.isError === true ? { isError: true } : {}) } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined) return
  if (msg.method === 'initialize')
    return send({ id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'astera-bridge', version: '0.0.1' } } })
  if (msg.method === 'tools/list') return send({ id: msg.id, result: { tools: [] } })
  if (msg.method === 'tools/call') return void onCall(msg)
  send({ id: msg.id, error: { code: -32601, message: 'method not found' } })
})
