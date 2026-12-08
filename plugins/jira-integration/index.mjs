// @ts-check
// Jira Integration: Jira Cloud issues as Job proposals and a job source, a report back to an issue when a Run of a Job made
// from it ends (sent only when the person presses), and agent tools, answered here in its Host code (batch D design).
// Every request to Jira goes through Astera's broker (`ctx.net`), with the API token as a panel secret Astera turns into
// Basic auth (`{{basic:<secret>:<email>}}`) and never hands to this code. Panel and Host code talk through
// `window.astera.host.send` (answered by onPanelMessage) and `ctx.panels.post`.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { randomUUID } from 'node:crypto'
import { createConnections } from './lib/connections.mjs'
import { createWatches } from './lib/watches.mjs'
import { createSource } from './lib/source.mjs'
import { createReports } from './lib/reports.mjs'
import { createAgentTools } from './lib/agentTools.mjs'
import { createServer } from './lib/server.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').JobSourceProvider & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

const NOT_RUNNING = 'Jira Integration is not running'
const NO_NETWORK = 'Jira Integration was not granted network.request'
const STATUS_ITEM = 'waiting'
/** How often finished Runs are looked for, so a report card shows without the panel open. */
const REPORTS_EVERY_MS = 60_000

/** A short id for watches and connections. */
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12)

/** @type {{ watches: ReturnType<typeof createWatches>, source: ReturnType<typeof createSource>, tools: ReturnType<typeof createAgentTools>, server: ReturnType<typeof createServer>, timer: ReturnType<typeof setInterval> } | null} */
let parts = null

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    const net = ctx.net
    if (!net) {
      ctx.log.warn(NO_NETWORK)
      return
    }
    const connections = createConnections({ storage: ctx.storage, net, newId: shortId, now: Date.now })
    // One status bar item counts the proposals and the report cards waiting, said only when the total changes
    const counts = { proposals: 0, reports: 0 }
    /** @type {number | null} */
    let shown = null
    const showCount = () => {
      const total = counts.proposals + counts.reports
      if (total === shown) return
      shown = total
      void ctx.statusBar.set(STATUS_ITEM, total > 0 ? `Jira ${total}` : '').catch(() => {})
    }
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
      onCount: (n) => {
        counts.proposals = n
        showCount()
      },
      post: (m) => void post(/** @type {object} */ (m)),
      now: Date.now,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(/** @type {any} */ (t)),
      newId: shortId,
      log: (line) => ctx.log.warn(line)
    })
    const reports = createReports({
      storage: ctx.storage,
      connections,
      astera: {
        jobs: { list: () => ctx.astera.jobs.list() },
        runs: { list: (f) => ctx.astera.runs.list(f) },
        tasks: { list: (f) => ctx.astera.tasks.list(f) }
      },
      pluginId: ctx.plugin.id,
      onCount: (n) => {
        counts.reports = n
        showCount()
      },
      post: (m) => void post(/** @type {object} */ (m)),
      now: Date.now
    })
    const source = createSource({ watched: () => watches.watched(), connections })
    const tools = createAgentTools({ connections, post, now: Date.now, newId: randomUUID, setTimeout, clearTimeout })
    const server = createServer({ connections, watches, reports, tools, log: (line) => ctx.log.error(line) })
    const refreshReports = () => void reports.refresh().catch((e) => ctx.log.warn(`reports could not be read: ${e instanceof Error ? e.message : String(e)}`))
    const timer = setInterval(refreshReports, REPORTS_EVERY_MS)
    parts = { watches, source, tools, server, timer }
    void watches.start().catch((e) => ctx.log.error(`watches could not start: ${e instanceof Error ? e.message : String(e)}`))
    refreshReports()
    ctx.signal.addEventListener(
      'abort',
      () => {
        clearInterval(timer)
        watches.stop()
        tools.stopAll()
      },
      { once: true }
    )
  },
  deactivate() {
    if (parts) clearInterval(parts.timer)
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
  async callTool(name, input, call, ctx) {
    if (parts === null) return { refused: { problem: 'not-running', detail: NOT_RUNNING } }
    return parts.tools.callTool(name, input, call, ctx.signal)
  },
  async onPanelMessage(message) {
    if (parts === null) return { v: 1, ok: false, problem: 'not-running', detail: NOT_RUNNING }
    return parts.server.handle(message)
  }
}
