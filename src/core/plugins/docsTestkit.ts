// What the plugin docs tests read their pages and the SDK with (pluginsDoc.test.ts, pluginReference.test.ts). Test code
// only: nothing in the app imports it. TypeScript 7 has no JS compiler API, so the SDK sources are read with patterns;
// pluginReference.test.ts checks the patterns against names each source must hold, so one that finds nothing fails.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOUNS } from '../orchestration/cliArgs'
import { PLUGIN_PERMISSIONS, PLUGIN_UI_PERMISSIONS } from './manifest'
import { SDK_COMMANDS_CLOSED_TO_PLUGINS } from '../host/pluginGate'
import { createNamespaces } from '../../../packages/client/src/namespaces'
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

/** The client's typed methods, `namespace.method`: what `ctx.astera` offers. */
export const sdkMethods: string[] = Object.entries(createNamespaces(() => Promise.reject(new Error('no Host')), () => [])).flatMap(
  ([name, api]) => Object.keys(api as object).map((m) => `${name}.${m}`)
)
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
/** The verbs of a permission's name, which tell a permission from another dotted name in backticks. */
const PERMISSION_VERBS = 'read|write|create|run|control|answer|subscribe|register|request'

/** Each name in `doc` that the SDK, the manifest or the CLI does not have: `ctx.…` beyond the plugin context and the
 *  client, `window.astera.…` beyond the panel bridge, a `define…` the SDK does not export, a permission the manifest does
 *  not know, and an `astera plugins <verb>` that is no command. Names in `allow` are skipped. */
export function inventedNames(doc: string, allow: ReadonlySet<string>): string[] {
  const context = interfaceMembers(SDK_INDEX, 'PluginContext')
  const client = interfaceMembers('packages/client/src/client.ts', 'AsteraClient')
  const namespaces = new Set(sdkMethods.map((m) => m.split('.')[0]))
  const closed = new Set(sdkMethods.filter((m) => SDK_COMMANDS_CLOSED_TO_PLUGINS.has(commandOf(m))).map((m) => m.split('.')[0]))
  const ownMembers: Record<string, string[]> = {
    log: interfaceMembers(SDK_INDEX, 'PluginLog'),
    secrets: interfaceMembers(SDK_INDEX, 'PluginSecrets'),
    panels: context.filter((m) => m.startsWith('panels.')).map((m) => m.slice('panels.'.length)),
    plugin: context.filter((m) => m.startsWith('plugin.')).map((m) => m.slice('plugin.'.length))
  }
  const exports = new Set([...sdkExports(SDK_INDEX), ...sdkExports(SDK_PANEL)].map((e) => e.name))
  const permissions: readonly string[] = [...PLUGIN_PERMISSIONS, ...PLUGIN_UI_PERMISSIONS]
  const panelMethods: readonly string[] = PANEL_METHODS
  const verbs: readonly string[] = NOUNS.plugins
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
        else if (c !== undefined && !sdkMethods.includes(`${b}.${c}`)) flag(whole)
      } else if (!client.includes(b)) flag(`ctx.astera.${b}`)
    } else if (a in ownMembers && !ownMembers[a].includes(b)) flag(`ctx.${a}.${b}`)
  }
  for (const m of doc.matchAll(/\bwindow\.astera\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g)) {
    const p = m[1]
    if (!panelMethods.some((x) => x === p || x.startsWith(`${p}.`))) flag(`window.astera.${p}`)
  }
  for (const m of doc.matchAll(/\bdefine[A-Z]\w*/g)) if (!exports.has(m[0])) flag(m[0])
  for (const m of doc.matchAll(new RegExp(`\`([a-z]+(?:-[a-z]+)*\\.(?:${PERMISSION_VERBS}))\``, 'g'))) {
    const name = m[1]
    if (!panelMethods.includes(name) && !sdkMethods.includes(name) && !permissions.includes(name)) flag(name)
  }
  for (const m of doc.matchAll(/\bastera plugins ([a-z][a-z-]*)/g)) if (!verbs.includes(m[1])) flag(`astera plugins ${m[1]}`)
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
