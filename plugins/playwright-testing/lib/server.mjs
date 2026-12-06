// @ts-check
// The Host code's answers to the panel (PE-06). The panel sends `{ v: 1, type, ... }` through
// `window.astera.host.send`; Astera hands it to `onPanelMessage`, which must settle within 15 seconds and answer at most
// 64 KiB of JSON. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`, never more than
// ANSWER_MAX bytes: a message this server cannot read is an answer saying so, never a throw.

/** No answer is larger, as JSON: Astera's limit is 64 KiB. */
export const ANSWER_MAX = 60_000

/**
 * @typedef {object} ServerDeps
 * @property {string} version the plugin's version, as installed
 * @property {string} hostname this computer's name, which the panel shows: the plugin runs tests on the computer its Host runs on
 * @property {string} platform `process.platform`
 * @property {(message: object) => Promise<void>} post `ctx.panels.post`
 * @property {() => number} now
 * @property {{ warn(message: string): void }} [log]
 */

/**
 * @param {string} problem
 * @param {string} detail
 */
const refuse = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {object} answer */
const sizeOf = (answer) => Buffer.byteLength(JSON.stringify(answer))

/** @param {ServerDeps} deps */
export function createServer(deps) {
  /** @type {Record<string, (m: Record<string, unknown>) => Promise<object> | object>} */
  const handlers = {
    hello: () => ({ v: 1, ok: true, version: deps.version, hostname: deps.hostname, platform: deps.platform })
  }

  return {
    /**
     * @param {unknown} message
     * @param {{ panel: string }} _from
     * @returns {Promise<object>}
     */
    async handle(message, _from) {
      if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string' || message.type === '')
        return refuse('bad-message', 'a message is { v: 1, type, ... }')
      const handler = Object.hasOwn(handlers, message.type) ? handlers[message.type] : undefined
      if (handler === undefined) return refuse('unknown-type', `no message of type ${JSON.stringify(message.type).slice(0, 80)}`)
      try {
        const answer = await handler(message)
        return sizeOf(answer) > ANSWER_MAX ? refuse('failed', 'the answer was too large for one message') : answer
      } catch (e) {
        deps.log?.warn(`${message.type} failed: ${e instanceof Error ? e.message : String(e)}`)
        return refuse('failed', e instanceof Error ? e.message : String(e))
      }
    },
    stop() {}
  }
}
