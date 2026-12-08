// What `astera plugins publish --registry` hands a person to submit (PE-B part 3, spec publish): the index a registry
// clone would hold with this plugin version in it, as a patch of index.json, and a pull request draft. Built from the
// clone's own JSON, not from the catalog Astera reads, so fields it does not know and the order of everything are kept:
// only the plugin added (and its publisher) changes. Nothing here writes a file or reaches the network.
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { compareVersions, covers } from '../core/plugins/catalog'

/** The entry `plugins publish` builds: one plugin with the one version it packed. */
export interface PublishEntry {
  id: string
  publisher: string
  name: string
  category: string
  trustLevel: string
  description?: string
  license?: string
  sourceUrl?: string
  /** The icon its sidebar view names, from Astera's own set (2026-12-08). */
  icon?: string
  versions: { version: string; asteraRange: string; artifactUrl: string; sha256: string; sizeBytes: number; permissions: string[] }[]
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const listOf = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : [])

/** The registry's own layout of index.json: two-space JSON and a final newline. */
export const serialise = (index: unknown): string => JSON.stringify(index, null, 2) + '\n'

/** Puts `item` into `list` where its order keeps: sorted by `key` when the list already is, else at the end. */
function placed<T>(list: T[], item: T, key: (x: T) => string): T[] {
  const sorted = list.every((x, i) => i === 0 || key(list[i - 1]) <= key(x))
  if (!sorted || list.length === 0) return [...list, item]
  const at = list.findIndex((x) => key(x) > key(item))
  return at === -1 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)]
}

/** The order an index keeps versions in: newest first when an entry with two or more says so, else oldest first. */
function newestFirst(entry: Json, all: Json[]): boolean {
  const order = (e: Json): number | null => {
    const vs = listOf(e.versions).map((v) => String(v.version))
    return vs.length < 2 ? null : compareVersions(vs[0], vs[vs.length - 1]) > 0 ? 1 : 0
  }
  const own = order(entry)
  if (own !== null) return own === 1
  for (const e of all) {
    const o = order(e)
    if (o !== null) return o === 1
  }
  return false
}

/**
 * The index with `entry`'s version added (pure: `index` is not changed). A new plugin goes into `plugins`, and its
 * publisher into `publishers` (named `publisherName`, else its id) when the list does not name it; a listed publisher
 * whose ids do not cover the plugin gets it added, which `namespaceClaim` says for review. A known plugin keeps its
 * publisher and trust level (either changed is refused), takes a version not yet listed, in the order its versions are
 * kept, and takes the new name, description, license and source. `sequence`, `generatedAt` and `expires` stay.
 * `changes` are the lines a pull request draft lists; `newPermissions` what the version asks beyond the highest listed
 * one, or null for a new plugin.
 */
export function addToIndex(
  index: Json,
  entry: PublishEntry,
  o: { publisherName?: string } = {}
): { ok: true; index: Json; changes: string[]; newPermissions: string[] | null; namespaceClaim?: string } | { ok: false; problem: string } {
  const next = structuredClone(index)
  const v = entry.versions[0]
  const changes: string[] = []
  const plugins = listOf(next.plugins)
  const known = plugins.find((p) => p.id === entry.id)
  let newPermissions: string[] | null = null

  if (known === undefined) {
    next.plugins = placed(plugins, structuredClone(entry) as unknown as Json, (p) => String(p.id))
    changes.push(`new plugin ${entry.id} ${v.version} (${entry.trustLevel}), asking for ${v.permissions.length > 0 ? v.permissions.join(', ') : 'no permission'}`)
  } else {
    if (known.publisher !== entry.publisher)
      return { ok: false, problem: `${entry.id} is published by ${String(known.publisher)} in this index, not ${entry.publisher}: a plugin keeps its publisher` }
    if (known.trustLevel !== entry.trustLevel)
      return { ok: false, problem: `${entry.id} is listed as ${String(known.trustLevel)}, and this package is ${entry.trustLevel}: a new version keeps the trust level the catalog holds for the plugin` }
    const versions = listOf(known.versions)
    if (versions.some((x) => x.version === v.version)) return { ok: false, problem: `${entry.id} ${v.version} is already in the index: a new package needs a new version` }
    const previous = [...versions].sort((a, b) => compareVersions(String(b.version), String(a.version)))[0]
    const before = new Set(Array.isArray(previous?.permissions) ? (previous.permissions as unknown[]).map(String) : [])
    newPermissions = v.permissions.filter((p) => !before.has(p))
    const added = structuredClone(v) as unknown as Json
    known.versions = newestFirst(known, plugins) ? [added, ...versions] : [...versions, added]
    changes.push(`new version ${v.version} of ${entry.id}`)
    if (previous !== undefined && newPermissions.length > 0) changes.push(`${entry.id} ${v.version} asks for ${newPermissions.join(', ')} beyond ${String(previous.version)}`)
    if (known.category !== entry.category) changes.push(`note: ${entry.id} stays in the ${String(known.category)} category; --category ${entry.category} is not applied to a listed plugin`)
    for (const field of ['name', 'description', 'license', 'sourceUrl', 'icon'] as const) {
      const was = known[field]
      const now = entry[field]
      if (was === now) continue
      if (now === undefined) {
        delete known[field]
        changes.push(`${entry.id}: ${field} removed (it was ${JSON.stringify(was)})`)
      } else {
        known[field] = now
        changes.push(was === undefined ? `${entry.id}: ${field} set to ${JSON.stringify(now)}` : `${entry.id}: ${field} changed from ${JSON.stringify(was)} to ${JSON.stringify(now)}`)
      }
    }
  }

  // Who may publish the id
  const publishers = listOf(next.publishers)
  const owner = publishers.find((p) => p.id === entry.publisher)
  let namespaceClaim: string | undefined
  if (owner === undefined) {
    const name = o.publisherName ?? entry.publisher
    next.publishers = placed(publishers, { id: entry.publisher, name, ids: [entry.id] }, (p) => String(p.id))
    changes.push(`new publisher ${entry.publisher} (${name}), owning ${entry.id}`)
  } else {
    const ids = Array.isArray(owner.ids) ? (owner.ids as unknown[]).map(String) : []
    if (!covers(ids, entry.id)) {
      owner.ids = [...ids, entry.id]
      namespaceClaim = `${entry.publisher} claims ${entry.id}, which its ids did not cover`
      changes.push(`publisher ${entry.publisher}: ${entry.id} added to its ids`)
    }
  }
  for (const other of listOf(next.publishers))
    if (other.id !== entry.publisher && Array.isArray(other.ids) && covers((other.ids as unknown[]).map(String), entry.id))
      changes.push(`note: publisher ${String(other.id)} also lists ${entry.id} among its ids`)

  return { ok: true, index: next, changes, newPermissions, ...(namespaceClaim !== undefined ? { namespaceClaim } : {}) }
}

/** A unified diff from `before` to `after`, as index.json at the top of a clone (`git apply` takes it there), made by
 *  git itself on two temporary files; the person's git settings for prefixes and colour do not reach it. */
export async function indexDiff(before: string, after: string, gitPath = 'git'): Promise<string> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-registry-diff-'))
  try {
    await fs.mkdir(path.join(work, 'a'))
    await fs.mkdir(path.join(work, 'b'))
    await fs.writeFile(path.join(work, 'a', 'index.json'), before)
    await fs.writeFile(path.join(work, 'b', 'index.json'), after)
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
    const args = ['-c', 'core.autocrlf=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '--no-index', '--no-color', '--no-ext-diff', '--src-prefix=', '--dst-prefix=', 'a/index.json', 'b/index.json']
    try {
      await promisify(execFile)(gitPath, args, { cwd: work, env, timeout: 15_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
      return ''
    } catch (e) {
      // git diff answers 1 when the files differ, which is the case asked about
      const err = e as { code?: unknown; stdout?: string }
      if (err.code === 1 && typeof err.stdout === 'string') return err.stdout
      throw e
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/** The labels of the official registry's submission template, matched at the start of a `- label:` line. */
const FIELDS: { label: RegExp; fill: (a: Draft) => string }[] = [
  { label: /^- id and version:/i, fill: (a) => ` ${a.entry.id} ${a.entry.versions[0].version}` },
  { label: /^- source repository:/i, fill: (a) => ` ${a.entry.sourceUrl ?? '(none named in package.json)'}` },
  { label: /^- new permissions or trust level since the last version/i, fill: (a) => ` ${newWords(a)}` },
  { label: /^- trust level/i, fill: (a) => ` ${a.entry.trustLevel}` },
  { label: /^- permissions/i, fill: (a) => permissionLines(a) }
]

interface Draft {
  template?: string
  entry: PublishEntry
  changes: string[]
  newPermissions: string[] | null
  namespaceClaim?: string
}

const newWords = (a: Draft): string =>
  a.newPermissions === null ? 'a new plugin' : a.newPermissions.length > 0 ? a.newPermissions.join(', ') : 'none'
/** One line per permission for its author to say why it is needed. */
const permissionLines = (a: Draft): string => {
  const p = a.entry.versions[0].permissions
  return p.length === 0 ? ' none' : p.map((x) => `\n  - ${x}: `).join('')
}

/**
 * A pull request's title (the first line) and body: the registry's own template with its fields filled when the clone
 * has one, its headings and text kept, else the plugin, its package and its permissions written out; then what the
 * patch changes in index.json, and a namespace claim for review when there is one.
 */
export function pullRequestDraft(a: Draft): string {
  const e = a.entry
  const v = e.versions[0]
  const title = `Add ${e.id} ${v.version}`
  const body =
    a.template !== undefined
      ? a.template
          .split(/\r?\n/)
          .map((line) => {
            const f = FIELDS.find((x) => x.label.test(line))
            return f !== undefined && /:\s*$/.test(line) ? line.replace(/\s*$/, '') + f.fill(a) : line
          })
          .join('\n')
          .replace(/\n*$/, '')
      : [
          '## Plugin',
          '',
          `- id and version: ${e.id} ${v.version}`,
          `- publisher: ${e.publisher}`,
          `- source repository: ${e.sourceUrl ?? '(none named in package.json)'}`,
          `- license: ${e.license ?? '(none)'}`,
          `- trust level: ${e.trustLevel}`,
          `- permissions, each with why it is needed:${permissionLines(a)}`,
          `- new permissions or trust level since the last version: ${newWords(a)}`,
          '',
          '## Package',
          '',
          `- artifact: ${v.artifactUrl}`,
          `- sha256: ${v.sha256}`,
          `- size: ${v.sizeBytes} bytes`,
          '',
          'The package is the one `astera plugins publish` made. `sequence`, `generatedAt` and `expires` are unchanged: the signing run sets them.'
        ].join('\n')
  const changed = ['', '## What this changes in index.json', '', ...a.changes.map((c) => `- ${c}`)]
  const claim = a.namespaceClaim !== undefined ? ['', `Namespace claim for review: ${a.namespaceClaim}.`] : []
  return [title, '', body, ...changed, ...claim, ''].join('\n')
}
