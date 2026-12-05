// @ts-check
// Docker Explorer: Astera's panel onto this computer's Docker. The Host code below runs the `docker` CLI as the person
// (trusted code); the panel (ui/) shows what it reads and asks the person before any command that changes a container
// or a Compose project. They talk only through `window.astera.host.send` (answered by onPanelMessage) and
// `ctx.panels.post` (read by `window.astera.host.onMessage`).
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { createRunner } from './lib/process.mjs'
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
      log: ctx.log,
      runner: createRunner(),
      fs,
      env: process.env,
      newId: randomUUID,
      setInterval,
      clearInterval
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
