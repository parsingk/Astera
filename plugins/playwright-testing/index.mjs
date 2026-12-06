// @ts-check
// Playwright Testing: Astera's panel onto the open project's own Playwright tests. The Host code below runs the
// project's own Playwright with the `node` on PATH, as the person (trusted code); the panel (ui/) lists the tests, runs
// them and shows each one's result. They talk only through `window.astera.host.send` (answered by onPanelMessage) and
// `ctx.panels.post` (read by `window.astera.host.onMessage`).
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import os from 'node:os'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition} PluginDefinition */

/** @type {ReturnType<typeof createServer> | null} */
let server = null

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    const s = createServer({
      version: ctx.plugin.version,
      hostname: os.hostname(),
      platform: process.platform,
      post: (message) => ctx.panels.post(message),
      now: Date.now,
      log: ctx.log
    })
    server = s
    ctx.signal.addEventListener('abort', () => s.stop(), { once: true })
  },
  deactivate() {
    server?.stop()
    server = null
  },
  async onPanelMessage(message, from) {
    if (server === null) return { v: 1, ok: false, problem: 'failed', detail: 'the plugin is not running' }
    return server.handle(message, from)
  }
}
