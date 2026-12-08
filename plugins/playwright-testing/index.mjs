// @ts-check
// Playwright Testing: Astera's panel onto the open project's own Playwright tests. The Host code below runs the
// project's own Playwright with the `node` on PATH, as the person (trusted code); the panel (ui/) lists the tests, runs
// them and shows each one's result. They talk only through `window.astera.host.send` (answered by onPanelMessage) and
// `ctx.panels.post` (read by `window.astera.host.onMessage`).
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRunner } from './lib/process.mjs'
import { createRunFolders } from './lib/runFolders.mjs'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition} PluginDefinition */

/** Playwright's trace viewer stays open as long as the person keeps it, and ends when the plugin stops. */
const TRACE_VIEWER_MS = 24 * 60 * 60 * 1000

/** @type {ReturnType<typeof createServer> | null} */
let server = null

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    const node = createRunner({ program: 'node' })
    const s = createServer({
      version: ctx.plugin.version,
      hostname: os.hostname(),
      platform: process.platform,
      post: (message) => ctx.panels.post(message),
      now: Date.now,
      log: ctx.log,
      node,
      git: createRunner({ program: 'git' }),
      fs,
      newId: randomUUID,
      folders: createRunFolders({ base: path.join(os.tmpdir(), 'astera-playwright-testing'), fs }),
      setInterval,
      clearInterval,
      openTrace: (cli, file, cwd) => node.stream([cli, 'show-trace', file], { timeoutMs: TRACE_VIEWER_MS, cwd, onOutput: () => {} })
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
