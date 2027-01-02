// A model that costs nothing and asks nobody: the few events of the Responses API a Codex turn needs, on 127.0.0.1. What it
// does is in the message: a word in capitals, and a plain reply without one.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** What ASKME has Codex ask for. */
export const COMMAND = 'New-Item -ItemType File made.txt'
const WHY = 'May I make the file?'
const limits = (used: number): Record<string, string> => ({ 'x-codex-primary-used-percent': String(used), 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': String(Math.floor(Date.now() / 1000) + 3600) })

interface Asked {
  model: string
  input?: { role?: string; content?: { text?: string }[] }[]
  tools?: { name?: string }[]
}
export interface Model {
  port: number
  /** The person's messages in the order they came, each with the model it was sent to. */
  heard: { text: string; model: string }[]
  end(): void
}

export function startModel(): Promise<Model> {
  const heard: Model['heard'] = []
  let n = 0
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url!.includes('/responses')) return void res.writeHead(404).end('{}')
      const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as Asked
      const last = (body.input ?? []).at(-1)
      const text = last?.role === 'user' ? (last.content ?? []).map((c) => c.text ?? '').join('') : ''
      if (text !== '') heard.push({ text, model: body.model })
      if (text.includes('BADME')) return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type: 'invalid_request_error', code: 'cyber_policy', message: 'no' } }))
      const id = `resp_${++n}`
      const say = (type: string, o: object): boolean => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
      res.writeHead(200, { 'content-type': 'text/event-stream', ...(text.includes('LIMITME') ? limits(96) : {}) })
      say('response.created', { response: { id } })
      const shell = (body.tools ?? []).map((t) => t.name).find((t) => t === 'shell_command' || t === 'exec_command')
      const item =
        text.includes('ASKME') && shell
          ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: shell, arguments: JSON.stringify({ [shell === 'exec_command' ? 'cmd' : 'command']: COMMAND, sandbox_permissions: 'require_escalated', justification: WHY }) }
          : { type: 'message', role: 'assistant', id: `m_${n}`, content: [{ type: 'output_text', text: text.includes('PLANME') ? '<proposed_plan>\n# A plan\n\n1. Make the file\n</proposed_plan>' : `reply ${n}` }] }
      setTimeout(() => {
        say('response.output_item.done', { output_index: 0, item })
        say('response.completed', { response: { id, usage: { input_tokens: 10, input_tokens_details: null, output_tokens: 5, output_tokens_details: null, total_tokens: 15 } } })
        res.end()
      }, text.includes('SLOWME') ? 20_000 : 800)
    })
  })
  return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready({ port: (server.address() as AddressInfo).port, heard, end: () => (server.closeAllConnections(), void server.close()) })))
}
