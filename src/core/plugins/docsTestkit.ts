// What the plugin docs tests read their pages and the SDK with (pluginsDoc.test.ts, pluginReference.test.ts). Test code
// only: nothing in the app imports it. TypeScript 7 has no JS compiler API, so the SDK sources are read with patterns;
// pluginReference.test.ts checks the patterns against names each source must hold, so one that finds nothing fails.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOUNS } from '../orchestration/cliArgs'
import { GLOBAL_FLAGS, USAGE, type PublicCommand } from '../orchestration/cliUsage'
import { NOTIFICATION_KINDS } from '../../../packages/plugin-sdk/src/index'
import { PLUGIN_PERMISSIONS, PLUGIN_UI_PERMISSIONS } from './manifest'
import { SDK_COMMANDS_CLOSED_TO_PLUGINS } from '../host/pluginGate'
import { PANEL_METHODS } from '../../../packages/plugin-sdk/src/panel'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8')

/** One section, from its heading to the next heading of the same or a higher level. */
export const section = (doc: string, heading: string): string => {
  const at = doc.indexOf(`\n${heading}\n`)
  if (at < 0) return ''
  const level = heading.match(/^#+/)![0].length
  const rest = doc.slice(at + heading.length + 2)
  const end = rest.search(new RegExp(`\\n#{1,${level}} `))
  return end < 0 ? rest : rest.slice(0, end)
}
export const fenced = (doc: string, lang: string): string[] =>
  [...doc.matchAll(new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map((m) => m[1])
/** The text outside its fenced blocks, with its lines joined: what a reader takes as a statement. */
export const prose = (doc: string): string => doc.replace(/^```[\s\S]*?^```$/gm, '').replace(/\s+/g, ' ')
/** GitHub's heading anchor, for the headings these guides use. */
export const slug = (h: string): string => h.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s/g, '-')
export const anchors = (doc: string): Set<string> => new Set([...doc.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1])))

// The client's typed methods (`namespace.method`, what `ctx.astera` offers) are listed by each test from
// `createNamespaces` and handed in: app source reaches packages/client through core/publicContract.ts alone
// (publicContract.test.ts), and this kit lives under src.
/** The Host command an SDK method sends: `jobs.list` sends `jobs-list`, with the few the client names otherwise. */
export const commandOf = (method: string): string =>
  method.startsWith('events.')
    ? 'events-poll'
    : method === 'tasks.create'
      ? 'tasks-add'
      : method === 'completion.get'
        ? 'runs-completion'
        : method.startsWith('agentProfiles.')
          ? `agent-profiles-${method.slice('agentProfiles.'.length)}`
          : method.replace('.', '-')

/** A source with its comments taken out, so a brace or a name in a doc comment is not read as code. */
const code = (file: string): string =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

/** Each `export const|function|interface|type` of a source file, in order. */
export function sdkExports(file: string): { name: string; kind: 'const' | 'function' | 'interface' | 'type' }[] {
  return [...code(file).matchAll(/^export (?:declare )?(const|function|interface|type) (\w+)/gm)].map((m) => ({
    kind: m[1] as 'const' | 'function' | 'interface' | 'type',
    name: m[2]
  }))
}

/** The names declared at the top of an inline object type's text (`{ a: x; b(y: { c: z }): w }` is a, b). */
const inlineNames = (inner: string): string[] => {
  let s = inner
  for (let before = ''; before !== s; ) {
    before = s
    s = s.replace(/\([^()]*\)/g, '()').replace(/\{[^{}]*\}/g, '{}').replace(/<[^<>]*>/g, '<>')
  }
  return s
    .split(';')
    .map((part) => /^\s*(?:readonly\s+)?(\w+)\??\s*[(:<]/.exec(part)?.[1])
    .filter((n): n is string => n !== undefined)
}

/** The members of an exported interface, its own and not those it extends: each top-level member, and for one whose type
 *  is an object written in place, `member.sub` for each of its members too. */
export function interfaceMembers(file: string, name: string): string[] {
  const lines = code(file).split('\n')
  const start = lines.findIndex((l) => new RegExp(`^export interface ${name}\\b[^{]*\\{\\s*$`).test(l))
  if (start < 0) return []
  const out: string[] = []
  let depth = 1
  let prefix: string | null = null
  for (const line of lines.slice(start + 1)) {
    if (depth === 1 && /^\}/.test(line)) break
    const m = /^\s*(?:readonly\s+)?(\w+)\??\s*([(:<])\s*(.*)$/.exec(line)
    if (m && depth === 1) {
      out.push(m[1])
      const type = m[2] === ':' ? m[3].trim() : ''
      if (type.startsWith('{') && type.endsWith('}')) out.push(...inlineNames(type.slice(1, -1)).map((n) => `${m[1]}.${n}`))
      else if (type === '{') prefix = m[1]
    } else if (m && depth === 2 && prefix !== null) out.push(`${prefix}.${m[1]}`)
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
    if (depth === 1) prefix = null
  }
  return out
}

const SDK_INDEX = 'packages/plugin-sdk/src/index.ts'
const SDK_PANEL = 'packages/plugin-sdk/src/panel.ts'
const SCHEMA = 'packages/plugin-sdk/manifest.schema.json'

type JsonObject = Record<string, unknown>
const isJsonObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The manifest's `astera` fields (`entry`, `network`, …) and their own fields as `network.origins`, from the SDK's schema:
 *  the base properties, and those it holds for Plugin API 2 only. */
function manifestFields(): { fields: string[]; dotted: string[] } {
  const astera = (JSON.parse(read(SCHEMA)) as { properties: { astera: JsonObject } }).properties.astera
  const levels = [astera.properties, isJsonObject(astera.then) ? astera.then.properties : undefined].filter(isJsonObject)
  const fields = [...new Set(levels.flatMap((l) => Object.keys(l)))]
  const dotted = levels.flatMap((l) =>
    Object.entries(l).flatMap(([k, v]) => (isJsonObject(v) && isJsonObject(v.properties) ? Object.keys(v.properties).map((s) => `${k}.${s}`) : []))
  )
  return { fields, dotted }
}

/** Each name in `doc` that the SDK, the manifest or the CLI does not have: `ctx.…` beyond the plugin context and the
 *  client; `window.astera.…` beyond the panel bridge; a `define…` the SDK does not export; a backticked `area.word` that
 *  reads as a permission or a panel method (its area is one of theirs, or its word a permission's verb) and is neither,
 *  nor a dotted member of an SDK type, a manifest field or a notification kind; an `astera.<field>` the manifest does not
 *  have; and an `astera plugins <verb>` that is no command, or given a flag that command does not take. Names in `allow`
 *  are skipped. `sdkMethods` is the client's typed methods as `namespace.method`. */
export function inventedNames(doc: string, allow: ReadonlySet<string>, sdkMethods: readonly string[]): string[] {
  const context = interfaceMembers(SDK_INDEX, 'PluginContext')
  const client = interfaceMembers('packages/client/src/client.ts', 'AsteraClient')
  const namespaces = new Set(sdkMethods.map((m) => m.split('.')[0]))
  // A method no permission opens, and a namespace whose every method is one (`agents`); `tasks.delegate` is closed in an
  // open namespace
  const closedMethods = new Set(sdkMethods.filter((m) => SDK_COMMANDS_CLOSED_TO_PLUGINS.has(commandOf(m))))
  const closed = new Set([...namespaces].filter((n) => sdkMethods.filter((m) => m.startsWith(`${n}.`)).every((m) => closedMethods.has(m))))
  const ownMembers: Record<string, string[]> = {
    log: interfaceMembers(SDK_INDEX, 'PluginLog'),
    secrets: interfaceMembers(SDK_INDEX, 'PluginSecrets'),
    storage: interfaceMembers(SDK_INDEX, 'PluginStorage'),
    panels: context.filter((m) => m.startsWith('panels.')).map((m) => m.slice('panels.'.length)),
    plugin: context.filter((m) => m.startsWith('plugin.')).map((m) => m.slice('plugin.'.length))
  }
  const allExports = [...sdkExports(SDK_INDEX).map((e) => ({ ...e, file: SDK_INDEX })), ...sdkExports(SDK_PANEL).map((e) => ({ ...e, file: SDK_PANEL }))]
  const exports = new Set(allExports.map((e) => e.name))
  const permissions: readonly string[] = [...PLUGIN_PERMISSIONS, ...PLUGIN_UI_PERMISSIONS]
  const panelMethods: readonly string[] = PANEL_METHODS
  const verbs: readonly string[] = NOUNS.plugins
  const manifest = manifestFields()
  /** Dotted names that are real without being a permission or a method: members of SDK types, manifest fields,
   *  notification kinds. */
  const known = new Set([
    ...allExports.filter((e) => e.kind === 'interface').flatMap((e) => interfaceMembers(e.file, e.name).filter((m) => m.includes('.'))),
    ...manifest.dotted,
    ...NOTIFICATION_KINDS
  ])
  const areas = new Set([...permissions.map((p) => p.split('.')[0]), ...panelMethods.filter((m) => m.includes('.')).map((m) => m.split('.')[0])])
  const permissionVerbs = new Set(permissions.map((p) => p.split('.')[1]))
  const out: string[] = []
  const flag = (name: string): void => {
    if (!allow.has(name) && !out.includes(name)) out.push(name)
  }

  for (const m of doc.matchAll(/\bctx\.([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?(?:\.([A-Za-z_]\w*))?/g)) {
    const [whole, a, b, c] = m
    if (!context.includes(a)) {
      flag(`ctx.${a}`)
      continue
    }
    if (b === undefined) continue
    if (a === 'astera') {
      if (namespaces.has(b)) {
        if (closed.has(b)) flag(`ctx.astera.${b}`)
        else if (c !== undefined && (!sdkMethods.includes(`${b}.${c}`) || closedMethods.has(`${b}.${c}`))) flag(whole)
      } else if (!client.includes(b)) flag(`ctx.astera.${b}`)
    } else if (a in ownMembers && !ownMembers[a].includes(b)) flag(`ctx.${a}.${b}`)
  }
  for (const m of doc.matchAll(/\bwindow\.astera\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g)) {
    const p = m[1]
    if (!panelMethods.some((x) => x === p || x.startsWith(`${p}.`))) flag(`window.astera.${p}`)
  }
  for (const m of doc.matchAll(/\bdefine[A-Z]\w*/g)) if (!exports.has(m[0])) flag(m[0])
  for (const m of doc.matchAll(/`([a-z]+(?:-[a-z]+)*)\.([a-zA-Z]+)`/g)) {
    const [, area, word] = m
    const name = `${area}.${word}`
    if (!areas.has(area) && !permissionVerbs.has(word)) continue
    if (!permissions.includes(name) && !panelMethods.includes(name) && !sdkMethods.includes(name) && !known.has(name)) flag(name)
  }
  for (const m of doc.matchAll(/(?<![\w.@/-])astera\.([A-Za-z]+)/g)) if (!manifest.fields.includes(m[1])) flag(`astera.${m[1]}`)
  for (const m of doc.matchAll(/\bastera plugins ([a-z][a-z-]*)([^`\n]*)/g)) {
    const [, verb, rest] = m
    if (!verbs.includes(verb)) {
      flag(`astera plugins ${verb}`)
      continue
    }
    const takes = new Set([...(USAGE[`plugins-${verb}` as PublicCommand].flags ?? []).map((f) => f.name), ...GLOBAL_FLAGS])
    for (const [, f] of rest.matchAll(/(?:^|\s)--([a-z][a-z-]*)/g)) if (!takes.has(f)) flag(`astera plugins ${verb} --${f}`)
  }
  return out
}

/** An en dash or an em dash, built from their code points so this source holds neither. */
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`)

/** Each line of `doc`, outside its fenced blocks, that uses a dash as punctuation (an em or en dash). */
export function noDashes(doc: string): string[] {
  let inFence = false
  const out: string[] = []
  doc.split('\n').forEach((line, i) => {
    if (/^```/.test(line)) inFence = !inFence
    else if (!inFence && DASH.test(line)) out.push(`${i + 1}: ${line}`)
  })
  return out
}

/** Each relative link of the page `file` (a path from the repository root) that lands on no file, or on no heading there. */
export function brokenLinks(file: string): string[] {
  const doc = read(file)
  const out: string[] = []
  for (const [, l] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/.test(l)) continue
    const [target, anchor] = l.split('#')
    const full = target === '' ? path.join(ROOT, file) : path.resolve(ROOT, path.dirname(file), target)
    if (!existsSync(full)) out.push(l)
    else if (anchor !== undefined && !anchors(readFileSync(full, 'utf8')).has(anchor)) out.push(l)
  }
  return out
}
