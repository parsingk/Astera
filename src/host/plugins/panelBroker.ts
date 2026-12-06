// The Host's side of a plugin panel's broker calls (Plugin Ecosystem PE-B part 1): main decides which plugin a call is
// from (the guest that sent it), checks the permission and the person's input, shows the prompts, and then asks here,
// as the app, with `plugins-panel` and an `op`. This keeps what main must not hold: the grants with the plugin record,
// the secret values, the fetch, the lasting store, and the plugin's process. Every op counts as `panel:<op>` in the
// Plugin Inspector's calls; a request is audited by its method and origin, never its path, query or body.
import type { PluginsAnswer } from './manager'
import type { AgentCallLog } from '../../core/plugins/agentCallEntry'
import type { PluginRecord } from './registry'
import { PluginSecretRefused, PluginStorageRefused, pluginSecrets, pluginStorage, readPanelBindings, updatePanelBindings } from './pluginData'
import { PanelNetRefused, type createPanelNet } from './panelNet'
import { PluginRequestFailed, type PluginRuntime } from './runtime'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { pluginsRoot } from './registry'
import { readPackage } from './packageFile'
import { parseManifest } from '../../core/plugins/manifest'
import type { PluginAudit } from '../../core/plugins/pluginAudit'
import type { PluginCalls } from '../../core/plugins/pluginCalls'
import { BROKER_LIMITS, originOf } from '../../core/plugins/broker'

type Net = Pick<ReturnType<typeof createPanelNet>, 'check' | 'request' | 'cancel' | 'cancelAll'>

/** The status a refusal answers with, by its code; the app reads the code. */
const STATUS: Record<string, number> = {
  BAD_REQUEST: 400,
  SECRET_UNKNOWN: 400,
  BAD_KEY: 400,
  BAD_VALUE: 400,
  BAD_SECRET: 400,
  NO_PERMISSION: 403,
  NOT_GRANTED: 403,
  BLOCKED_ADDRESS: 403,
  PRIVATE_ADDRESS: 403,
  SECRET_NOT_BOUND: 403,
  ORIGIN_NOT_LISTED: 403,
  NOT_INSTALLED: 404,
  PLUGIN_OFF: 409,
  CANCELLED: 409,
  STORAGE_FULL: 413,
  TOO_MANY_REQUESTS: 429,
  REDIRECT_LIMIT: 502,
  TLS: 502,
  NETWORK: 502,
  TIMEOUT: 504
}

const no = (code: string, error: string, status = STATUS[code] ?? 400): PluginsAnswer => ({ status, body: { code, error } })
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const originOfUrl = (url: unknown): string => {
  try {
    return new URL(String(url)).origin
  } catch {
    return '?'
  }
}

/** How long a panel waits for its Host code's answer. */
const HOST_SEND_MS = 15_000

/** The most origins Host code may keep one request to. */
const ORIGINS_MAX = 100

/** The ops a plugin without `network.request` is refused. */
const NETWORK_OPS = new Set(['net-check', 'net', 'net-cancel', 'secrets-list', 'secret-set', 'secret-delete', 'origins-held', 'origins-list'])

export function createPanelBroker(d: {
  profileDir: string
  records: () => Promise<PluginRecord[]>
  net: Net
  runtime?: Pick<PluginRuntime, 'request'>
  audit?: PluginAudit
  calls?: Pick<PluginCalls, 'count'>
  /** Whether the record's installed copy has Host code; by default read from its package.json. */
  hostCode?: (r: PluginRecord) => Promise<boolean>
  /** What agents asked of each plugin (plugin agent tools design §5). Absent: a panel reads none. */
  agentCalls?: AgentCallLog
}): { command(args: Record<string, unknown>): Promise<PluginsAnswer>; cancelAll(plugin?: string): void } {
  /** The plugin's panel secrets with their origins, and every secret value it has (to take out of a response). */
  async function secretsOf(r: PluginRecord): Promise<{ secrets: { name: string; value: string; origins: string[] }[]; redact: string[] }> {
    const store = pluginSecrets(d.profileDir, r.folder)
    const bindings = await readPanelBindings(d.profileDir, r.folder)
    const secrets: { name: string; value: string; origins: string[] }[] = []
    for (const name of await store.panel.names()) {
      const value = await store.panel.get(name)
      if (value !== undefined) secrets.push({ name, value, origins: bindings[name]?.origins ?? [] })
    }
    return { secrets, redact: (await store.values()).filter((v) => v.length >= BROKER_LIMITS.redactMin) }
  }

  const hostCode =
    d.hostCode ??
    (async (r: PluginRecord): Promise<boolean> => {
      const read = await readPackage(path.join(pluginsRoot(d.profileDir), 'installed', r.folder))
      if (!read.ok) return false
      const m = parseManifest(read.pkg)
      return m.ok && m.manifest.entry !== undefined
    })

  /** The bytes of a JSON value, or null when JSON cannot hold it. */
  const jsonBytes = (v: unknown): number | null => {
    try {
      const text = JSON.stringify(v)
      return text === undefined ? null : Buffer.byteLength(text)
    } catch {
      return null
    }
  }

  async function listed(r: PluginRecord): Promise<{ name: string; origins: string[] }[]> {
    const bindings = await readPanelBindings(d.profileDir, r.folder)
    return (await pluginSecrets(d.profileDir, r.folder).panel.names()).map((name) => ({ name, origins: bindings[name]?.origins ?? [] }))
  }

  async function answer(op: string, r: PluginRecord, args: Record<string, unknown>): Promise<PluginsAnswer> {
    const grants = r.origins ?? []
    switch (op) {
      case 'net-check':
        return { status: 200, body: await d.net.check({ grants, req: args.request as Parameters<Net['request']>[0]['req'] }) }
      case 'net': {
        const key = str(args.key)
        if (key === undefined) return no('BAD_REQUEST', 'plugins-panel net needs a key')
        const req = args.request as Parameters<Net['request']>[0]['req']
        // The origins Host code kept this request to (HTTP Client agent tools design §1); a panel sends none
        let only: string[] | undefined
        if (args.origins !== undefined) {
          if (!Array.isArray(args.origins)) return no('BAD_REQUEST', 'origins is a list of origins')
          if (args.origins.length > ORIGINS_MAX) return no('BAD_REQUEST', `origins names at most ${ORIGINS_MAX} origins`)
          const folded = new Set<string>()
          for (const o of args.origins) {
            const origin = typeof o === 'string' ? originOf(o) : null
            if (origin === null) return no('BAD_REQUEST', `${String(o).slice(0, 200)} is not an origin`)
            folded.add(origin)
          }
          only = [...folded]
        }
        // Host code's request (HTTP Client agent tools design §1) says so in the audit
        const by = args.from === 'host' ? ' from Host code' : ''
        const { secrets, redact } = await secretsOf(r)
        try {
          const result = await d.net.request({ plugin: r.id, key, grants, secrets, redact, req, ...(only !== undefined ? { only } : {}) })
          const bytes = Buffer.byteLength(result.body, result.bodyEncoding === 'base64' ? 'base64' : 'utf8')
          const method = typeof req?.method === 'string' ? req.method : '?'
          // The same request again within a minute is one line and a count, so one plugin cannot rotate the others' records
          // out of the shared audit (final review m14)
          d.audit?.record(
            {
              plugin: r.id,
              event: 'network',
              detail: `${method} ${originOfUrl(req?.url)} ${result.status} ${bytes}B ${result.ms}ms${result.redirectedTo !== undefined ? ` stopped at a redirect to ${result.redirectedTo}` : ''}${by}`
            },
            `${r.id} network ${method} ${originOfUrl(req?.url)} ${result.status}${by}`
          )
          return { status: 200, body: result as unknown as Record<string, unknown> }
        } catch (e) {
          if (!(e instanceof PanelNetRefused)) throw e
          // The code and the origin only: a refusal's sentence can quote the URL
          d.audit?.record({ plugin: r.id, event: 'network-refused', detail: `${e.code} ${originOfUrl(req?.url)}${by}` }, `${r.id} network-refused ${e.code}${by}`)
          return no(e.code, e.message)
        }
      }
      case 'net-cancel':
        return { status: 200, body: { cancelled: d.net.cancel(r.id, String(args.key)) } }
      case 'origins-held': {
        const asked = Array.isArray(args.origins) ? args.origins : []
        const held: string[] = []
        for (const o of asked) {
          const origin = originOf(o)
          if (origin !== null && grants.some((g) => g.origin === origin) && !held.includes(origin)) held.push(origin)
        }
        return { status: 200, body: { held } }
      }
      case 'origins-list':
        // Every origin the plugin holds, with when it was granted: an agent allowance keeps that (HTTP Client agent tools
        // design §3)
        return { status: 200, body: { origins: grants.map((g) => ({ origin: g.origin, access: g.access, private: g.private, grantedAt: g.at })) } }
      case 'secrets-list':
        return { status: 200, body: { secrets: await listed(r) } }
      case 'secret-set': {
        const name = str(args.name)
        const value = str(args.value)
        if (name === undefined || value === undefined) return no('BAD_REQUEST', 'secret-set needs a name and a value')
        if (!Array.isArray(args.origins) || args.origins.length === 0) return no('BAD_REQUEST', 'a panel secret is bound to at least one origin')
        const origins: string[] = []
        for (const o of args.origins) {
          const origin = originOf(o)
          if (origin === null || !grants.some((g) => g.origin === origin))
            return no('NOT_GRANTED', `${String(o)} is not an origin ${r.id} may reach`, 409)
          if (!origins.includes(origin)) origins.push(origin)
        }
        try {
          await pluginSecrets(d.profileDir, r.folder).panel.set(name, value)
        } catch (e) {
          if (e instanceof PluginSecretRefused) return no('BAD_SECRET', e.message)
          throw e
        }
        const key = name.toLowerCase()
        await updatePanelBindings(d.profileDir, r.folder, (b) => ({ ...b, [key]: { origins } }))
        d.audit?.record({ plugin: r.id, event: 'access-granted', by: 'app', detail: `secret ${key} for ${origins.join(', ')}` })
        return { status: 200, body: { secrets: await listed(r) } }
      }
      case 'secret-delete': {
        const name = str(args.name)?.toLowerCase()
        if (name === undefined) return no('BAD_REQUEST', 'secret-delete needs a name')
        const store = pluginSecrets(d.profileDir, r.folder).panel
        if ((await store.names()).includes(name)) {
          await store.delete(name)
          await updatePanelBindings(d.profileDir, r.folder, (b) => {
            const next = { ...b }
            delete next[name]
            return next
          })
          d.audit?.record({ plugin: r.id, event: 'access-removed', by: 'app', detail: `secret ${name}` })
        }
        return { status: 200, body: { secrets: await listed(r) } }
      }
      // Plugin agent tools design §5: the panel's project only, as main names it
      case 'agent-calls': {
        const project = typeof args.project === 'string' && args.project !== '' ? args.project : null
        // Without the folder: the calls are this project's, and a panel without workspace.read is not told its path
        const calls = project === null || !d.agentCalls ? [] : (await d.agentCalls.read(r.folder, project)).map(({ project: _, ...e }) => e)
        return { status: 200, body: { calls } }
      }
      case 'storage': {
        const st = pluginStorage(d.profileDir, r.folder)
        try {
          switch (args.action) {
            case 'get': {
              const v = await st.get(args.key as string)
              return { status: 200, body: { value: v === undefined ? null : v, found: v !== undefined } }
            }
            case 'set':
              await st.set(args.key as string, args.value)
              return { status: 200, body: {} }
            case 'delete':
              await st.delete(args.key as string)
              return { status: 200, body: {} }
            case 'keys':
              return { status: 200, body: { keys: await st.keys() } }
            default:
              return no('BAD_REQUEST', 'storage takes get, set, delete or keys')
          }
        } catch (e) {
          if (e instanceof PluginStorageRefused) return no(e.code, e.message)
          throw e
        }
      }
      case 'host-send': {
        if (!d.runtime) return { status: 501, body: { code: 'NOT_SUPPORTED', error: 'this Host runs no plugin code' } }
        if (!(await hostCode(r))) return no('NO_HOST_CODE', `${r.id} has no Host code to answer its panels`, 409)
        const panel = str(args.panel)
        if (panel === undefined || panel === '') return no('BAD_REQUEST', 'host-send needs the panel')
        const size = jsonBytes(args.message)
        if (size === null) return no('BAD_REQUEST', 'a panel message is JSON')
        if (size > BROKER_LIMITS.hostMessageBytes) return no('TOO_LARGE', `a panel message is at most ${BROKER_LIMITS.hostMessageBytes / 1024} KiB`, 413)
        try {
          const reply = (await d.runtime.request(r.id, 'panel.message', { panel, message: args.message }, HOST_SEND_MS)) ?? null
          if ((jsonBytes(reply) ?? Infinity) > BROKER_LIMITS.hostMessageBytes)
            return no('REPLY_TOO_LARGE', `${r.id} answered more than ${BROKER_LIMITS.hostMessageBytes / 1024} KiB`, 502)
          return { status: 200, body: { reply } }
        } catch (e) {
          if (!(e instanceof PluginRequestFailed)) throw e
          return no(e.status === 503 ? 'PLUGIN_NOT_RUNNING' : e.status === 504 ? 'TIMEOUT' : 'PLUGIN_FAILED', e.message, e.status)
        }
      }
      default:
        return no('BAD_REQUEST', `plugins-panel has no op ${op}`)
    }
  }

  return {
    async command(args) {
      const op = String(args.op)
      const plugin = str(args.plugin)
      if (plugin === undefined) return no('BAD_REQUEST', 'plugins-panel needs the plugin')
      const r = (await d.records()).find((x) => x.id === plugin)
      let a: PluginsAnswer
      if (!r) a = no('NOT_INSTALLED', `no plugin ${plugin} is installed`)
      else if (!r.enabled) a = no('PLUGIN_OFF', `${plugin} is turned off`)
      else if (NETWORK_OPS.has(op) && !(r.granted as string[]).includes('network.request')) a = no('NO_PERMISSION', `${plugin} was not granted network.request`)
      // Safe Mode: nothing of a plugin runs or draws, its panels' calls included, whoever turned it on (final review m10)
      else if (await fs.stat(path.join(pluginsRoot(d.profileDir), 'safe-mode')).then(() => true, () => false)) a = no('SAFE_MODE', 'Safe Mode is on: no plugin runs', 409)
      else a = await answer(op, r, args)
      // A check that says the request may not go is a refusal too (final review I3)
      const refusedCheck = op === 'net-check' && (a.body as { ok?: unknown } | undefined)?.ok === false
      // Host code's ctx.net (HTTP Client agent tools design §1) is counted apart from its panels' calls
      d.calls?.count(plugin, `${args.from === 'host' ? 'host' : 'panel'}:${op}`, a.status === 200 && !refusedCheck)
      return a
    },
    cancelAll(plugin) {
      d.net.cancelAll(plugin)
    }
  }
}
