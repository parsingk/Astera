// @ts-check
// The Host code's answers to the panel (PE-05). The panel sends `{ v: 1, type, ... }` through
// `window.astera.host.send`; Astera hands it to `onPanelMessage`, which must settle within 15 seconds and answer at most
// 64 KiB of JSON. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`: a message this
// server cannot read is an answer saying so, never a throw.
import { isProfileId, secretName } from './profile.mjs'

/**
 * @typedef {object} ServerDeps
 * @property {string} version the plugin's version, as installed
 * @property {string} hostname this computer's name, which the panel shows: the plugin acts on the computer its Host runs on
 * @property {string} platform `process.platform`
 * @property {(message: object) => Promise<void>} post `ctx.panels.post`
 * @property {() => number} now
 * @property {{ warn(message: string): void }} [log]
 * @property {{ get(name: string): Promise<string | undefined>, set(name: string, value: string): Promise<void>, delete(name: string): Promise<void> }} [secrets] `ctx.secrets`
 */

/** The longest password kept. */
const PASSWORD_MAX = 1024

/**
 * @param {string} problem
 * @param {string} detail
 */
const refuse = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** @param {ServerDeps} deps */
export function createServer(deps) {
  const secrets = () => {
    if (deps.secrets === undefined) throw new Error('no secret store')
    return deps.secrets
  }
  /** @param {unknown} id */
  const badId = (id) => (isProfileId(/** @type {string} */ (id)) ? null : refuse('bad-input', 'the profile id is 8 to 32 lowercase letters and digits'))

  /** @type {Record<string, (m: Record<string, unknown>, from: { panel: string }) => Promise<object> | object>} */
  const handlers = {
    hello: () => ({ v: 1, ok: true, version: deps.version, hostname: deps.hostname, platform: deps.platform }),

    // The password goes in once and never comes back: no message answers it
    async 'secret.set'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      if (typeof m.password !== 'string' || m.password === '' || m.password.length > PASSWORD_MAX) return refuse('bad-input', `a password is 1 to ${PASSWORD_MAX} characters`)
      await secrets().set(secretName(/** @type {string} */ (m.profileId)), m.password)
      return { v: 1, ok: true }
    },
    async 'secret.has'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      return { v: 1, ok: true, has: (await secrets().get(secretName(/** @type {string} */ (m.profileId)))) !== undefined }
    },
    async 'secret.delete'(m) {
      const bad = badId(m.profileId)
      if (bad) return bad
      await secrets().delete(secretName(/** @type {string} */ (m.profileId)))
      return { v: 1, ok: true }
    }
  }

  return {
    /**
     * @param {unknown} message
     * @param {{ panel: string }} from
     * @returns {Promise<object>}
     */
    async handle(message, from) {
      if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string' || message.type === '')
        return refuse('bad-message', 'a message is { v: 1, type, ... }')
      const handler = Object.hasOwn(handlers, message.type) ? handlers[message.type] : undefined
      if (handler === undefined) return refuse('unknown-type', `no message of type ${JSON.stringify(message.type).slice(0, 80)}`)
      try {
        return await handler(message, from)
      } catch (e) {
        deps.log?.warn(`${message.type} failed: ${e instanceof Error ? e.message : String(e)}`)
        return refuse('failed', e instanceof Error ? e.message : String(e))
      }
    },
    stop() {}
  }
}
