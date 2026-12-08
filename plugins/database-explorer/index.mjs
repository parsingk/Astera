// @ts-check
// Database Explorer: Astera's panel onto your MySQL, PostgreSQL and Redis databases. The Host code below opens the
// connections (trusted code); the panel (ui/) keeps the connection profiles, shows what it reads and asks the person
// before any statement that writes. They talk only through `window.astera.host.send` (answered by onPanelMessage) and
// `ctx.panels.post` (read by `window.astera.host.onMessage`). Agents call its tools through Astera (`callTool`): reads
// of the connections the person allowed for agents, and writes the person runs on the panel's card.
//
// Plain JavaScript. The three drivers ship in the package's own node_modules (bundleDependencies) and are loaded only
// when a connection is first opened (lib/drivers/), so the plugin starts, and its tests run, without them. The types are
// the plugin SDK's, for your editor and tsc only: Astera never loads @astera-app/plugin-sdk.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as mysql from './lib/drivers/mysql.mjs'
import * as postgres from './lib/drivers/postgres.mjs'
import * as redis from './lib/drivers/redis.mjs'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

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
      secrets: ctx.secrets,
      drivers: { mysql, postgres, redis },
      newId: randomUUID,
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      // Astera gives a plugin no data folder: an import's record goes under the OS temp folder, as Docker Explorer's
      // and Playwright Testing's files do
      importsDir: path.join(os.tmpdir(), 'astera-database-explorer', 'imports'),
      fs,
      storage: ctx.storage
    })
    server = s
    ctx.signal.addEventListener('abort', () => s.stop(), { once: true })
  },
  deactivate() {
    server?.stop()
    server = null
  },
  async callTool(name, input, call) {
    if (server === null) return { refused: { problem: 'not-running', detail: 'Database Explorer is not running' } }
    return /** @type {Promise<import('@astera-app/plugin-sdk').AgentToolResult>} */ (server.callTool(name, input, /** @type {any} */ (call)))
  },
  async onPanelMessage(message, from) {
    if (server === null) return { v: 1, ok: false, problem: 'failed', detail: 'the plugin is not running' }
    return server.handle(message, from)
  }
}
