// @ts-check
// HTTP API Client: compose and send HTTP requests from Astera's panel (ui/), and answer agents' tools here, in its Host
// code (HTTP Client agent tools design). The panel sends the person's requests through Astera's panel broker on their
// click; agents' requests go through the same broker from this code (`ctx.net`), only to the addresses the person allowed
// for agents, and a request that changes something waits for the person's Send on the panel's card. Panel and Host code
// talk through `window.astera.host.send` (answered by onPanelMessage) and `ctx.panels.post`.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { randomUUID } from 'node:crypto'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

/** @type {ReturnType<typeof createServer> | null} */
let server = null

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    const s = createServer({
      net: ctx.net,
      storage: ctx.storage,
      post: (message) => ctx.panels.post(message),
      now: Date.now,
      newId: randomUUID,
      setTimeout,
      clearTimeout,
      log: ctx.log
    })
    server = s
    ctx.signal.addEventListener('abort', () => s.stop(), { once: true })
  },
  deactivate() {
    server?.stop()
    server = null
  },
  async callTool(name, input, call, ctx) {
    if (server === null) return { refused: { problem: 'not-running', detail: 'HTTP API Client is not running' } }
    return server.callTool(name, input, call, ctx.signal)
  },
  async onPanelMessage(message, from) {
    if (server === null) return { v: 1, ok: false, problem: 'failed', detail: 'the plugin is not running' }
    return server.handle(message, from)
  }
}
