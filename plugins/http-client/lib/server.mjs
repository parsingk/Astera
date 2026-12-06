// @ts-check
// HTTP API Client's Host code (HTTP Client agent tools design): what its panels ask it (`handle`, through
// `window.astera.host.send`) and the tools agents call (`callTool`). Its network is Astera's broker (`ctx.net`), with the
// grants and secrets the person gave the plugin; the panel's own requests keep going through the panel broker on the
// person's click.
import { originRows, readAllowed, setAllowed } from './agentOrigins.mjs'
import { createAgentTools } from './agentTools.mjs'
import { loadUi } from './ui.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginNet} Net */
/** @typedef {import('@astera-app/plugin-sdk').PluginStorage} Storage */
/** @typedef {import('@astera-app/plugin-sdk').PluginLog} Log */
/**
 * @typedef {{ net: Net | undefined, storage: Storage, post(message: object): Promise<void>, now(): number, newId(): string,
 *   setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout, log: Log }} Deps
 */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {Record<string, unknown>} body */
const reply = (body) => ({ v: 1, ok: true, ...body })
/** @param {string} problem @param {string} detail */
const no = (problem, detail) => ({ v: 1, ok: false, problem, detail })
const NO_NETWORK = 'HTTP API Client was not granted network.request'

/** @param {Deps} deps */
export function createServer(deps) {
  const tools = createAgentTools({ net: deps.net, storage: deps.storage, ui: loadUi(), newId: deps.newId })

  /**
   * A panel's message.
   * @param {unknown} message
   * @param {{ panel: string }} _from
   */
  async function handle(message, _from) {
    if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string') return no('bad-message', 'a message is { v: 1, type }')
    switch (message.type) {
      case 'agents.origins': {
        if (deps.net === undefined) return no('no-network', NO_NETWORK)
        return reply({ origins: originRows(await readAllowed(deps.storage), await deps.net.origins()) })
      }
      case 'agents.allow': {
        if (typeof message.origin !== 'string' || typeof message.on !== 'boolean') return no('bad-message', 'agents.allow takes { origin, on }')
        if (deps.net === undefined) return no('no-network', NO_NETWORK)
        const grants = await deps.net.origins()
        try {
          await setAllowed(deps.storage, grants, message.origin, message.on)
        } catch (e) {
          if (e instanceof Error && e.message === 'not-held') return no('not-held', `HTTP API Client does not hold ${message.origin.slice(0, 200)}`)
          throw e
        }
        return reply({ origins: originRows(await readAllowed(deps.storage), grants) })
      }
      default:
        return no('bad-message', `no message ${String(message.type).slice(0, 60)}`)
    }
  }

  /**
   * An agent's tool call.
   * @param {string} name @param {Record<string, unknown>} input @param {import('@astera-app/plugin-sdk').AgentToolCall} call
   * @param {AbortSignal} signal the call's: Astera stopped waiting
   * @returns {Promise<import('@astera-app/plugin-sdk').AgentToolResult>}
   */
  async function callTool(name, input, call, signal) {
    return tools.callTool(name, input, call, signal)
  }

  return { handle, callTool, stop() {} }
}
