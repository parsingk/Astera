// @ts-check
// GitLab Integration: GitLab issues as Job proposals and a job source, a completion check on the pipeline GitLab ran for
// the Task's commit, and agent tools, answered here in its Host code (batch C design). Every request to GitLab goes through
// Astera's broker (`ctx.net`), with the token as a panel secret Astera fills in and never hands to this code. Panel and
// Host code talk through `window.astera.host.send` (answered by onPanelMessage) and `ctx.panels.post`.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { createConnections } from './lib/connections.mjs'
import { createWatches } from './lib/watches.mjs'
import { createSource } from './lib/source.mjs'
import { createCheck } from './lib/check.mjs'
import { createAgentTools } from './lib/agentTools.mjs'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').JobSourceProvider & import('@astera-app/plugin-sdk').CompletionCheckProvider & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

const NOT_RUNNING = 'GitLab Integration is not running'
const NO_NETWORK = 'GitLab Integration was not granted network.request'

/** One git command in a folder, its trimmed output or null (5 s, no shell). @param {string} root @param {string[]} args @returns {Promise<string | null>} */
const git = (root, args) =>
  new Promise((resolve) => {
    execFile('git', ['-C', root, ...args], { timeout: 5000, windowsHide: true }, (e, out) => {
      const s = e ? '' : String(out).trim()
      resolve(s === '' ? null : s)
    })
  })

const gitDeps = {
  /** @param {string} root */
  remote: (root) => git(root, ['remote', 'get-url', 'origin']),
  /** @param {string} root */
  branch: async (root) => {
    const b = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return b === 'HEAD' ? null : b
  },
  /** @param {string} root */
  head: (root) => git(root, ['rev-parse', 'HEAD']),
  /** The repository a worktree belongs to: its common git folder's parent, or the folder itself. @param {string} root */
  mainRoot: async (root) => {
    const c = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    return c !== null && path.basename(c) === '.git' ? path.dirname(c) : root
  }
}

/** @type {{ watches: ReturnType<typeof createWatches>, source: ReturnType<typeof createSource>, check: ReturnType<typeof createCheck>, tools: ReturnType<typeof createAgentTools>, server: ReturnType<typeof createServer> } | null} */
let parts = null

const shortId = () => randomUUID().replace(/-/g, '').slice(0, 8)

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    const net = ctx.net
    if (!net) {
      ctx.log.warn(NO_NETWORK)
      return
    }
    const connections = createConnections({ storage: ctx.storage, net, newId: shortId })
    const jobs = {
      async itemsWithJobs() {
        const r = await ctx.astera.jobs.list()
        /** @type {Set<string>} */
        const made = new Set()
        for (const j of r.items) if (j.source && j.source.id === ctx.plugin.id) made.add(j.source.itemId)
        return made
      }
    }
    const post = (/** @type {object} */ m) => ctx.panels.post(m).catch(() => {})
    const watches = createWatches({
      storage: ctx.storage,
      connections,
      jobs,
      statusBar: ctx.statusBar,
      post: (m) => void post(/** @type {object} */ (m)),
      now: Date.now,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(/** @type {any} */ (t)),
      newId: shortId,
      log: (line) => ctx.log.warn(line)
    })
    const source = createSource({ watched: async () => (await watches.list()).map((w) => ({ connectionId: w.connectionId, projectPath: w.projectPath })), connections })
    const tools = createAgentTools({ connections, post, now: Date.now, newId: randomUUID, setTimeout, clearTimeout })
    const server = createServer({ connections, watches, tools, storage: ctx.storage, git: gitDeps, log: (line) => ctx.log.error(line) })
    const check = createCheck({ connections, mapping: server.mapping, git: gitDeps, now: Date.now })
    parts = { watches, source, check, tools, server }
    void watches.start().catch((e) => ctx.log.error(`watches could not start: ${e instanceof Error ? e.message : String(e)}`))
    ctx.signal.addEventListener(
      'abort',
      () => {
        watches.stop()
        tools.stopAll()
      },
      { once: true }
    )
  },
  deactivate() {
    parts?.watches.stop()
    parts?.tools.stopAll()
    parts = null
  },
  async listItems(input) {
    if (parts === null) throw new Error(NOT_RUNNING)
    return parts.source.listItems(input)
  },
  async getItem(id) {
    if (parts === null) throw new Error(NOT_RUNNING)
    return parts.source.getItem(id)
  },
  async buildJobContext(id) {
    if (parts === null) throw new Error(NOT_RUNNING)
    return parts.source.buildJobContext(id)
  },
  async runCheck(input) {
    if (parts === null) return { status: 'error', summary: NOT_RUNNING }
    return parts.check.runCheck(input)
  },
  async callTool(name, input, call, ctx) {
    if (parts === null) return { refused: { problem: 'not-running', detail: NOT_RUNNING } }
    return parts.tools.callTool(name, input, call, ctx.signal)
  },
  async onPanelMessage(message) {
    if (parts === null) return { v: 1, ok: false, problem: 'not-running', detail: NOT_RUNNING }
    return parts.server.handle(message)
  }
}
