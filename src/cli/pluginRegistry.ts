// The registry's author and maintainer commands (Phase 4, spec E4 `publish` and M2), answered here with no Host. They
// prepare a catalog; none of them uploads, publishes or changes anything outside the files named.
//
//   plugins publish            packs a folder and prints the entry a registry pull request would add
//   plugins registry-validate  checks an index and the artifacts beside it, as the Host will read them; against the
//                              deployed signed index with --previous, listing what a maintainer must review (PE-C)
//   plugins registry-sign      signs an index's exact bytes with a maintainer's key (index.json.sig)
//   plugins registry-keygen    writes a new maintainer key, and prints the public half a catalog source is set with;
//                              --role root|catalog for the official catalog's two key roles (PE-C)
//   plugins registry-keys-sign signs the official catalog's key list with a root key (keys.json.sig, PE-C)
//   plugins registry-stamp     sets sequence, generatedAt and expires, as the signing run does (PE-C)
//   plugins registry-snapshot  writes a verified snapshot of the catalog for astera.run (PE-E part 2, registrySnapshot.ts)
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CliError } from '../core/orchestration/cliOutput'
import { CATALOG_CATEGORIES, CATALOG_DEPRECATED_REASON_MAX, CATALOG_EXPIRES_CEILING_DAYS, CATALOG_SCREENSHOT_ALT_MAX, CATALOG_SCREENSHOT_MAX_BYTES, CATALOG_SCREENSHOTS_MAX, catalogText, entryMismatch, generatedAtProblem, isBesideIndex, officialProblems, parseCatalog, type Catalog } from '../core/plugins/catalog'
import { parseKeyList } from '../core/plugins/keyList'
import { parseManifest } from '../core/plugins/manifest'
import { isSidebarIcon } from '../core/plugins/sidebarIcons'
import { parseStrictJson } from '../core/plugins/strictJson'
import { acceptKeyList, generateCatalogKey, isEd25519PublicKey, signIndex, verifyIndex, type CatalogKey } from '../host/plugins/catalogVerify'
import { createFetcher } from '../host/plugins/fetchBytes'
import { sdkCopyWarning } from '../host/plugins/folderCheck'
import { PackageRefused, extractPackage } from '../host/plugins/tarball'
import { OFFICIAL_CATALOG, keysUrl, type OfficialCatalog } from '../host/plugins/trustRoot'
import { pluginDevCommand, within } from './pluginDev'
import { addToIndex, indexDiff, pullRequestDraft, serialise, type PublishEntry } from './registryPatch'
import { snapshotCommand } from './registrySnapshot'

type Outcome = { ok: true; body: Record<string, unknown> } | { ok: false; error: CliError }
const invalid = (message: string): Outcome => ({ ok: false, error: { code: 'INVALID_ARGUMENTS', message } })
const failed = (message: string, details?: Record<string, unknown>): Outcome => ({ ok: false, error: { code: 'FAILED', message, ...(details ? { details } : {}) } })
const isHttps = (v: string): boolean => {
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const DAY_MS = 86_400_000
/** How long the signing run makes an index good for: the most the official catalog may say, so it is signed again about
 *  twice a year rather than every quarter (the person, 2026-12-08; the trust root design had quarterly signing). */
const STAMP_DAYS = CATALOG_EXPIRES_CEILING_DAYS

/** What a command runs with: `now`, the official trust root and `fetch` are the real ones unless a test gives its own. */
type Ctx = { args: Record<string, unknown>; cwd: string; version: string; now: () => number; official: OfficialCatalog; fetch?: typeof fetch }

export async function pluginRegistryCommand(a: {
  cmd: string
  args: Record<string, unknown>
  cwd: string
  version: string
  now?: () => number
  official?: OfficialCatalog
  fetch?: typeof fetch
}): Promise<Outcome> {
  const c: Ctx = { args: a.args, cwd: a.cwd, version: a.version, now: a.now ?? Date.now, official: a.official ?? OFFICIAL_CATALOG, ...(a.fetch ? { fetch: a.fetch } : {}) }
  try {
    if (a.cmd === 'plugins-publish') return await publish(c)
    if (a.cmd === 'plugins-registry-validate') return await validate(c)
    if (a.cmd === 'plugins-registry-sign') return await signFile(c)
    if (a.cmd === 'plugins-registry-keygen') return await keygen(c)
    if (a.cmd === 'plugins-registry-keys-sign') return await keysSign(c)
    if (a.cmd === 'plugins-registry-stamp') return await stamp(c)
    // PE-E part 2: the verified snapshot astera.run is built from
    if (a.cmd === 'plugins-registry-snapshot') {
      const keys = c.args.key === undefined ? undefined : keysOf(c.args.key)
      if (typeof keys === 'string') return invalid(keys)
      return await snapshotCommand({ ...c, ...(keys !== undefined ? { keys } : {}) })
    }
  } catch (e) {
    return failed(`${a.cmd.replace('-', ' ')} could not finish: ${e instanceof Error ? e.message : String(e)}`)
  }
  return invalid(`${a.cmd} is not one of the registry commands`)
}

/** The checks an index is held to on its own, short of its artifacts: generatedAt not in the future, and with `official`
 *  the official registry's rules (the 180-day ceiling, publishers owning their ids, a license on every plugin). One list
 *  for registry-validate and publish --registry, so a patch publish hands over is never one the registry's check refuses. */
export function indexProblems(c: Catalog, o: { official: boolean; now: number }): string[] {
  const problems: string[] = []
  const future = generatedAtProblem(c, o.now)
  if (future !== null) problems.push(future)
  if (o.official) {
    problems.push(...officialProblems(c, o.now))
    for (const e of c.plugins) if (e.license === undefined) problems.push(`${e.id}: a plugin in the official catalog needs a license`)
  }
  return problems
}

async function publish(a: Ctx): Promise<Outcome> {
  const { path: folder, artifactUrl, publisher, category = 'development', out, registry, outDir, publisherName } = a.args
  const dryRun = a.args.dryRun === true
  if (typeof folder !== 'string' || folder === '') return invalid('plugins publish needs --path <folder>')
  if (typeof artifactUrl !== 'string' || !(isHttps(artifactUrl) || isBesideIndex(artifactUrl)))
    return invalid('plugins publish needs --artifact-url: the https address, or the path beside the index, the package will be served from')
  if (typeof publisher !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(publisher)) return invalid('plugins publish needs --publisher: lower-case letters, digits and -')
  if (!(CATALOG_CATEGORIES as readonly unknown[]).includes(category)) return invalid(`--category must be one of ${CATALOG_CATEGORIES.join(', ')}`)
  if (registry !== undefined && (typeof registry !== 'string' || registry === '')) return invalid('plugins publish --registry needs the folder of a registry clone, the one with its index.json')
  if (registry === undefined && (dryRun || outDir !== undefined || publisherName !== undefined))
    return invalid('--dry-run, --out-dir and --publisher-name go with --registry <folder>')
  if (publisherName !== undefined && (typeof publisherName !== 'string' || publisherName.trim() === '')) return invalid('--publisher-name needs the name people see')
  if (outDir !== undefined && (typeof outDir !== 'string' || outDir === '')) return invalid('--out-dir needs a folder')
  // A registry submission's package is fetched from where it is released: a path beside the index would need its bytes
  // in the patch
  const clone = typeof registry === 'string' ? path.resolve(a.cwd, registry) : undefined
  if (clone !== undefined && !isHttps(artifactUrl))
    return invalid('with --registry the --artifact-url is the https address the package is released at; a path beside the index would need the package in the patch')
  // The drafts go where --out-dir says, else beside the package; never into the clone (which publish leaves as it is), nor
  // into the plugin folder, whose next package would carry them (final review I6)
  const plugin = path.resolve(a.cwd, folder)
  const chosen = typeof outDir === 'string' ? path.resolve(a.cwd, outDir) : undefined
  if (clone !== undefined && !dryRun && chosen !== undefined && within(clone, chosen))
    return invalid(`--out-dir ${chosen} is inside the registry clone, which publish leaves as it is: give --out-dir a folder outside it`)
  if (clone !== undefined && !dryRun && chosen !== undefined && within(plugin, chosen))
    return invalid(`--out-dir ${chosen} is inside the plugin folder, whose next package would carry the drafts: give --out-dir a folder outside it`)
  if (clone !== undefined && typeof out === 'string' && within(clone, path.resolve(a.cwd, out)))
    return invalid(`--out ${path.resolve(a.cwd, out)} is inside the registry clone, which publish leaves as it is: write the package elsewhere`)
  let indexText: string | undefined
  if (clone !== undefined) {
    indexText = (await fs.readFile(path.join(clone, 'index.json'), 'utf8').catch(() => undefined)) ?? undefined
    if (indexText === undefined) return invalid(`${clone} holds no index.json: --registry is the folder of a registry clone`)
  }

  // The package is made exactly as `plugins pack` makes it, checked the same way. For a registry it is made in a scratch
  // folder first: nothing is written until the drafts pass, and a dry run writes nothing at all
  const pack = (target: string | undefined) =>
    pluginDevCommand({ cmd: 'plugins-pack', args: { path: folder, ...(target !== undefined ? { out: target } : {}) }, cwd: a.cwd, version: a.version })
  const scratch = clone !== undefined ? await fs.mkdtemp(path.join(os.tmpdir(), 'astera-publish-')) : undefined
  try {
    const packed = await pack(scratch !== undefined ? path.join(scratch, 'package.tgz') : typeof out === 'string' ? out : undefined)
    if (!packed.ok) return packed
    const built = await entryOf(a, folder, packed.body.file as string, { publisher, category, artifactUrl })
    if (!built.ok) return built.outcome
    const warnings = packed.body.warnings !== undefined ? { warnings: packed.body.warnings } : {}
    const sha256 = built.entry.versions[0].sha256
    if (clone === undefined || indexText === undefined) return { ok: true, body: { entry: built.entry, file: packed.body.file, sha256, uploaded: false, ...warnings } }
    const d = await registryDrafts(a, { clone, indexText, entry: built.entry, publisherName: typeof publisherName === 'string' ? publisherName.trim() : undefined, warnings })
    if (!d.ok) return d.outcome
    const common = { entry: built.entry, sha256, changes: d.changes, ...(d.namespaceClaim !== undefined ? { namespaceClaim: d.namespaceClaim } : {}), uploaded: false, submitted: false, ...warnings }
    if (dryRun) return { ok: true, body: { ...common, dryRun: true, patch: d.patch, pullRequest: d.pullRequest } }

    // The package where it belongs (the same bytes: pack is deterministic, and a folder changed meanwhile is said so),
    // then the drafts beside each other
    const placed = await pack(typeof out === 'string' ? out : undefined)
    if (!placed.ok) return placed
    if (placed.body.sha256 !== sha256) return failed(`${folder} changed while publish ran: pack it again`)
    const drafts = chosen ?? path.dirname(placed.body.file as string)
    const patchFile = path.join(drafts, 'registry.patch')
    const prFile = path.join(drafts, 'pull-request.md')
    await fs.mkdir(drafts, { recursive: true })
    await fs.writeFile(patchFile, d.patch)
    await fs.writeFile(prFile, d.pullRequest)
    // Double quotes, as cmd, PowerShell and a POSIX shell all take a path (a JSON string's escaped backslashes are not one)
    const q = (p: string): string => `"${p.replace(/"/g, '\\"')}"`
    const branch = `add-${built.entry.id.replace(/^@/, '').replace(/\//g, '-')}-${built.entry.versions[0].version}`
    return {
      ok: true,
      body: {
        ...common,
        file: placed.body.file,
        patch: patchFile,
        pullRequest: prFile,
        next: [
          `git -C ${q(clone)} apply ${q(patchFile)}`,
          `git -C ${q(clone)} switch -c ${branch}`,
          `git -C ${q(clone)} commit -am ${q(d.pullRequest.split('\n')[0])}`,
          `git -C ${q(clone)} push -u origin ${branch}`,
          `open the pull request from ${branch} on the registry, with the first line of ${q(prFile)} as its title and the rest as its body`
        ]
      }
    }
  } finally {
    if (scratch !== undefined) await fs.rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}

/** The registry entry for the folder's package at `file`. */
async function entryOf(
  a: Ctx,
  folder: string,
  file: string,
  o: { publisher: string; category: unknown; artifactUrl: string }
): Promise<{ ok: true; entry: PublishEntry } | { ok: false; outcome: Outcome }> {
  const { publisher, category, artifactUrl } = o
  const pkg = JSON.parse(await fs.readFile(path.join(path.resolve(a.cwd, folder), 'package.json'), 'utf8')) as Record<string, unknown>
  const read = parseManifest(pkg)
  if (!read.ok) return { ok: false, outcome: failed(`the folder's package.json cannot be read: ${read.problems.join('; ')}`) }
  const m = read.manifest
  const repo = typeof pkg.repository === 'string' ? pkg.repository : typeof (pkg.repository as { url?: unknown } | undefined)?.url === 'string' ? (pkg.repository as { url: string }).url : undefined
  const sourceUrl = repo !== undefined ? repo.replace(/^git\+/, '').replace(/\.git$/, '') : undefined
  const bytes = await fs.readFile(file)
  const icon = m.contributes.sidebar?.find((s) => s.icon !== undefined)?.icon
  const entry: PublishEntry = {
    id: m.id,
    publisher,
    name: m.displayName,
    category: category as string,
    trustLevel: m.trust,
    ...(m.description !== undefined ? { description: m.description } : {}),
    ...(typeof pkg.license === 'string' ? { license: pkg.license } : {}),
    ...(sourceUrl !== undefined && isHttps(sourceUrl) ? { sourceUrl } : {}),
    // The icon of its first sidebar view that names one, for the catalog card of a plugin not installed (2026-12-08)
    ...(icon !== undefined ? { icon } : {}),
    versions: [
      {
        version: m.version,
        asteraRange: m.engines ?? `>=${m.minAsteraVersion ?? a.version}`,
        artifactUrl,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: bytes.length,
        permissions: [...m.permissions]
      }
    ]
  }
  return { ok: true, entry }
}

/** A registry's own submission files are where a clone keeps them. */
const TEMPLATE = path.join('.github', 'PULL_REQUEST_TEMPLATE.md')

/** The patch and pull request draft for a registry clone (PE-B part 3, spec publish), refused when the clone's index is
 *  not the registry's own serialisation (the patch would rewrite unrelated lines), when the plugin cannot go into it, or
 *  when the result would not pass the official rules. Computed only: the caller writes them, and never into the clone. */
async function registryDrafts(
  a: Ctx,
  o: { clone: string; indexText: string; entry: PublishEntry; publisherName?: string; warnings: Record<string, unknown> }
): Promise<{ ok: true; patch: string; pullRequest: string; changes: string[]; namespaceClaim?: string } | { ok: false; outcome: Outcome }> {
  const where = path.join(o.clone, 'index.json')
  const refuse = (message: string, details?: Record<string, unknown>) => ({ ok: false as const, outcome: failed(message, details) })
  let index: unknown
  try {
    index = JSON.parse(o.indexText)
  } catch (e) {
    return refuse(`${where} is not JSON: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!isObject(index) || serialise(index) !== o.indexText)
    return refuse(`${where} is not laid out as the registry keeps it (two-space JSON, LF line ends, a final newline), so a patch of it would rewrite lines unrelated to this plugin: lay it out that way first, or use a fresh clone`)
  const added = addToIndex(index, o.entry, { ...(o.publisherName !== undefined ? { publisherName: o.publisherName } : {}) })
  if (!added.ok) return refuse(added.problem)
  const after = serialise(added.index)
  const parsed = parseCatalog(after)
  const problems = parsed.ok ? indexProblems(parsed.catalog, { official: true, now: a.now() }) : parsed.problems
  if (problems.length > 0)
    return refuse(`the index with ${o.entry.id} ${o.entry.versions[0].version} added would not pass the registry's check: ${problems.join('; ')}`, { problems, ...o.warnings })
  const patch = await indexDiff(o.indexText, after)
  const template = await fs.readFile(path.join(o.clone, TEMPLATE), 'utf8').catch(() => undefined)
  const pullRequest = pullRequestDraft({
    ...(template !== undefined ? { template } : {}),
    entry: o.entry,
    changes: added.changes,
    newPermissions: added.newPermissions,
    ...(added.namespaceClaim !== undefined ? { namespaceClaim: added.namespaceClaim } : {})
  })
  return { ok: true, patch, pullRequest, changes: added.changes, ...(added.namespaceClaim !== undefined ? { namespaceClaim: added.namespaceClaim } : {}) }
}

/** `--key id=publicKey[,id=publicKey]` as keys, or why not. */
function keysOf(v: unknown): CatalogKey[] | string {
  const keys = String(v)
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '')
    .map((t) => ({ id: t.slice(0, Math.max(0, t.indexOf('='))), publicKey: t.slice(t.indexOf('=') + 1) }))
  if (keys.length === 0 || keys.some((k) => k.id === '' || !isEd25519PublicKey(k.publicKey))) return '--key needs id=publicKey with an Ed25519 public key, comma separated'
  return keys
}

/** The deployed index `--previous` names, its signature checked: with `--key` for a catalog signed directly, else with the
 *  key list beside it, which the official root keys must have signed (PE-C). */
async function previousIndex(a: Ctx): Promise<{ ok: true; catalog: Catalog } | { ok: false; problem: string }> {
  const name = String(a.args.previous)
  const file = path.resolve(a.cwd, name)
  const bytes = await fs.readFile(file).catch(() => null)
  if (bytes === null) return { ok: false, problem: `the previous index ${name} cannot be read` }
  const sig = await fs.readFile(`${file}.sig`, 'utf8').catch(() => null)
  if (sig === null) return { ok: false, problem: `the previous index has no signature beside it (${name}.sig)` }
  let keys: CatalogKey[]
  if (a.args.key !== undefined) {
    const given = keysOf(a.args.key)
    if (typeof given === 'string') return { ok: false, problem: given }
    keys = given
  } else {
    const listFile = keysUrl(file)
    const listBytes = await fs.readFile(listFile).catch(() => null)
    const listSig = await fs.readFile(`${listFile}.sig`, 'utf8').catch(() => null)
    if (listBytes === null || listSig === null) return { ok: false, problem: 'the previous index has no key list beside it (keys.json and keys.json.sig); give --key for a catalog signed without one' }
    const listed = verifyIndex(listBytes, listSig, a.official.rootKeys, 'the key list')
    if (!listed.ok) return { ok: false, problem: `the previous index’s key list: ${listed.problem}` }
    const list = parseKeyList(listBytes.toString('utf8'))
    if (!list.ok) return { ok: false, problem: `the previous index’s key list cannot be read: ${list.problems.join('; ')}` }
    keys = list.list.catalogKeys
  }
  const verified = verifyIndex(bytes, sig, keys)
  if (!verified.ok) return { ok: false, problem: `the previous index: ${verified.problem}` }
  const parsed = parseCatalog(bytes.toString('utf8'))
  return parsed.ok ? { ok: true, catalog: parsed.catalog } : { ok: false, problem: `the previous index cannot be read: ${parsed.problems.join('; ')}` }
}

/** What changed since the deployed index that a maintainer reads by hand rather than a check refusing it (PE-C). */
function reviewItems(prev: Catalog, next: Catalog): string[] {
  const out: string[] = []
  for (const e of next.plugins) {
    const was = prev.plugins.find((p) => p.id === e.id)
    if (!was) {
      out.push(`new plugin ${e.id}`)
      continue
    }
    if (was.publisher !== e.publisher) out.push(`${e.id}: publisher changed from ${was.publisher} to ${e.publisher}`)
    if (was.trustLevel !== e.trustLevel) out.push(`${e.id}: trust level changed from ${was.trustLevel} to ${e.trustLevel}`)
    if ((was.official === true) !== (e.official === true)) out.push(`${e.id}: official changed from ${was.official === true} to ${e.official === true}`)
    // PE-J: a deprecation is a maintainer's word about a publisher's plugin, so each change of one is read by hand
    if (was.deprecated === undefined && e.deprecated !== undefined) out.push(`${e.id}: deprecated (${e.deprecated.reason})`)
    else if (was.deprecated !== undefined && e.deprecated === undefined) out.push(`${e.id}: deprecation cleared`)
    else if (JSON.stringify(was.deprecated) !== JSON.stringify(e.deprecated)) out.push(`${e.id}: deprecation changed`)
    const before = new Set(was.versions.flatMap((v) => v.permissions))
    for (const v of e.versions) {
      // A published version's bytes never change under it: new bytes are a new version
      const published = was.versions.find((x) => x.version === v.version)
      if (published && (published.sha256 !== v.sha256 || published.artifactUrl !== v.artifactUrl || published.sizeBytes !== v.sizeBytes))
        out.push(`${e.id} ${v.version}: its package changed (sha256, artifactUrl or sizeBytes) since the previous index`)
      const more = v.permissions.filter((p) => !before.has(p))
      if (more.length > 0) out.push(`${e.id} ${v.version} asks for ${more.join(', ')} beyond the previous index`)
    }
  }
  for (const p of next.publishers ?? []) {
    const was = prev.publishers?.find((x) => x.id === p.id)
    if (!was) out.push(`new publisher ${p.id}`)
    else if (JSON.stringify(was.ids) !== JSON.stringify(p.ids)) out.push(`publisher ${p.id}: ids changed from ${was.ids.join(', ')} to ${p.ids.join(', ')}`)
  }
  // Un-revoking a package is never routine
  for (const r of prev.revoked)
    if (!next.revoked.some((x) => x.id === r.id && x.version === r.version)) out.push(`revocation taken back: ${r.id} ${r.version}`)
  return out
}

/** Why the key list `--key-list` names may not be deployed, or null (PE-C review follow-up m10): it must be signed by a
 *  root key Astera trusts, readable, unexpired, with Ed25519 catalog keys, and, beside a `--previous` index, not behind
 *  the deployed list (a lower version, or the same version with other bytes). A rotation brings a higher version. */
async function keyListProblem(a: Ctx): Promise<string | null> {
  const name = String(a.args.keyList)
  const file = path.resolve(a.cwd, name)
  const bytes = await fs.readFile(file).catch(() => null)
  const sig = await fs.readFile(`${file}.sig`, 'utf8').catch(() => null)
  if (bytes === null || sig === null) return `the key list ${name} or its signature (${name}.sig) cannot be read`
  const verified = verifyIndex(bytes, sig, a.official.rootKeys, 'the key list')
  if (!verified.ok) return `the key list: ${verified.problem}`
  const parsed = parseKeyList(bytes.toString('utf8'))
  if (!parsed.ok) return `the key list cannot be read: ${parsed.problems.join('; ')}`
  const notKeys = parsed.list.catalogKeys.filter((k) => !isEd25519PublicKey(k.publicKey)).map((k) => k.id)
  if (notKeys.length > 0) return `the key list: ${notKeys.join(', ')} ${notKeys.length === 1 ? 'is' : 'are'} not an Ed25519 public key`
  if (parsed.list.expires <= a.now()) return 'the key list has expired: sign a renewed one with a root key'
  if (typeof a.args.previous === 'string') {
    const deployedFile = keysUrl(path.resolve(a.cwd, a.args.previous))
    const deployed = await fs.readFile(deployedFile).catch(() => null)
    const before = deployed === null ? null : parseKeyList(deployed.toString('utf8'))
    if (deployed !== null && before !== null && before.ok) {
      const accepted = acceptKeyList(
        { rootEpoch: a.official.rootEpoch, keysVersion: before.list.version, keysSha256: createHash('sha256').update(deployed).digest('hex') },
        a.official.rootEpoch,
        { version: parsed.list.version, sha256: createHash('sha256').update(bytes).digest('hex') }
      )
      if (!accepted.ok) return accepted.problem
    }
  }
  return null
}

/** The problems of each entry's `docsUrl` and `screenshots` (PE-E part 1), read from the raw index since the parser drops
 *  what it cannot read: an https docs address; at most CATALOG_SCREENSHOTS_MAX screenshots, each a `.png` or `.webp` file
 *  beside the index, at most CATALOG_SCREENSHOT_MAX_BYTES, really that image, with the sha256 the index names and alt text
 *  of 1 to CATALOG_SCREENSHOT_ALT_MAX characters. */
async function presentationProblems(text: string, base: string): Promise<string[]> {
  const out: string[] = []
  const raw = JSON.parse(text) as { plugins?: unknown }
  const listed = Array.isArray(raw.plugins) ? raw.plugins : []
  const ids = new Set(listed.map((p) => (typeof p === 'object' && p !== null ? String((p as Record<string, unknown>).id) : '')))
  for (const p of listed) {
    if (typeof p !== 'object' || p === null) continue
    const e = p as Record<string, unknown>
    const id = String(e.id)
    if (e.docsUrl !== undefined && !(typeof e.docsUrl === 'string' && isHttps(e.docsUrl))) out.push(`${id}: docsUrl must be an https address`)
    // What the parser would drop of an icon name (2026-12-08)
    if (e.icon !== undefined && !isSidebarIcon(e.icon)) out.push(`${id}: icon ${String(e.icon)} is not one of Astera’s sidebar icons`)
    // PE-J: what the parser would drop of a deprecation
    if (e.deprecated !== undefined) {
      const d = e.deprecated
      if (typeof d !== 'object' || d === null || Array.isArray(d)) out.push(`${id}: deprecated must be an object with a reason`)
      else {
        const r = d as Record<string, unknown>
        if (catalogText(r.reason, CATALOG_DEPRECATED_REASON_MAX) === null)
          out.push(`${id}: deprecated.reason must be text of 1 to ${CATALOG_DEPRECATED_REASON_MAX} characters, with no line break or control character`)
        if (r.replacement !== undefined) {
          if (r.replacement === id) out.push(`${id}: deprecated.replacement names the entry itself`)
          else if (typeof r.replacement !== 'string' || !ids.has(r.replacement)) out.push(`${id}: deprecated.replacement ${String(r.replacement)} is not an entry of this index`)
        }
      }
    }
    if (e.screenshots === undefined) continue
    if (!Array.isArray(e.screenshots)) {
      out.push(`${id}: screenshots must be a list`)
      continue
    }
    // An empty list is left out by Astera as if absent (final review minor 5)
    if (e.screenshots.length === 0) out.push(`${id}: screenshots is empty; leave it out instead`)
    if (e.screenshots.length > CATALOG_SCREENSHOTS_MAX) out.push(`${id}: at most ${CATALOG_SCREENSHOTS_MAX} screenshots`)
    for (const s of e.screenshots as Record<string, unknown>[]) {
      const at = String(s?.path)
      const kind = /\.png$/i.test(at) ? 'PNG' : /\.webp$/i.test(at) ? 'WebP' : null
      if (typeof s?.path !== 'string' || !isBesideIndex(s.path) || kind === null) {
        out.push(`${id}: screenshot ${at} must be a .png or .webp file beside the index`)
        continue
      }
      // The parser's own rule: text it would drop (with the whole list) is named here (final review minor 5)
      if (catalogText(s.alt, CATALOG_SCREENSHOT_ALT_MAX) === null)
        out.push(`${id}: screenshot ${at} needs alt text of 1 to ${CATALOG_SCREENSHOT_ALT_MAX} characters, with no line break or control character`)
      // Its size first, so a large file is not read whole
      const size = await fs.stat(path.resolve(base, at)).then((st) => (st.isFile() ? st.size : null), () => null)
      if (size === null) {
        out.push(`${id}: screenshot ${at} is missing`)
        continue
      }
      if (size > CATALOG_SCREENSHOT_MAX_BYTES) {
        out.push(`${id}: screenshot ${at} is larger than 1 MiB`)
        continue
      }
      const bytes = await fs.readFile(path.resolve(base, at))
      const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const webp = bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
      if ((kind === 'PNG' && !png) || (kind === 'WebP' && !webp)) out.push(`${id}: screenshot ${at} is not a ${kind}`)
      if (createHash('sha256').update(bytes).digest('hex') !== s.sha256) out.push(`${id}: screenshot ${at} does not have the sha256 the index names`)
    }
  }
  return out
}

async function validate(a: Ctx): Promise<Outcome> {
  if (typeof a.args.path !== 'string' || a.args.path === '') return invalid('plugins registry-validate needs --path <index.json>')
  const file = path.resolve(a.cwd, a.args.path)
  const text = await fs.readFile(file, 'utf8').catch(() => null)
  if (text === null) return invalid(`${a.args.path} cannot be read`)
  const parsed = parseCatalog(text)
  if (!parsed.ok) return failed(`${a.args.path} has problems: ${parsed.problems.join('; ')}`, { problems: parsed.problems })
  // Every package beside the index is the bytes it names, extracts within the Host's limits, and is its entry (the same
  // id, version and trust level, asking for no more than listed), as an install will check (final review m11); an https
  // one is checked when it is installed, or here with --fetch-artifacts (PE-C)
  const problems: string[] = []
  const warnings: string[] = []
  const review: string[] = []
  // generatedAt, and the rules only the official catalog is held to (PE-C): the same list publish --registry holds to
  problems.push(...indexProblems(parsed.catalog, { official: a.args.official === true, now: a.now() }))
  if (a.args.keyList !== undefined) {
    const problem = await keyListProblem(a)
    if (problem !== null) problems.push(problem)
  }
  if (a.args.previous !== undefined) {
    const prev = await previousIndex(a)
    if (!prev.ok) problems.push(prev.problem)
    else {
      const c = parsed.catalog
      const p = prev.catalog
      // A pull request leaves the three fields the signing run sets as they are; the signed index raises the number
      if (a.args.sameStamp === true) {
        if (c.sequence !== p.sequence || c.generatedAt !== p.generatedAt || c.expires !== p.expires)
          problems.push('a pull request does not change sequence, generatedAt or expires: the signing run sets them')
      } else if (c.sequence <= p.sequence) problems.push(`sequence ${c.sequence} is not above the previous index’s ${p.sequence}`)
      review.push(...reviewItems(p, c))
    }
  }
  const download = a.args.fetchArtifacts === true ? createFetcher({ ...(a.fetch ? { fetch: a.fetch } : {}) }) : null
  let checked = 0
  const base = path.dirname(file)
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-registry-'))
  try {
    for (const e of parsed.catalog.plugins) {
      let before: string[] | null = null
      for (const v of e.versions) {
        // A version asking for more than the one before it is for a maintainer to read by hand
        if (before !== null) {
          const more = v.permissions.filter((x) => !(before as string[]).includes(x))
          if (more.length > 0) warnings.push(`${e.id} ${v.version} asks for ${more.join(', ')} beyond the version before it: review it by hand`)
        }
        before = v.permissions
        let at: string
        let bytes: Buffer | null
        if (isHttps(v.artifactUrl)) {
          if (download === null) continue
          checked += 1
          try {
            bytes = await download(v.artifactUrl, v.sizeBytes, v.artifactUrl)
          } catch (err) {
            problems.push(`${e.id} ${v.version}: ${err instanceof Error ? err.message : String(err)}`)
            continue
          }
          at = path.join(work, `${checked}.tgz`)
          await fs.writeFile(at, bytes)
        } else {
          at = path.resolve(base, v.artifactUrl)
          bytes = await fs.readFile(at).catch(() => null)
          checked += 1
        }
        if (bytes === null) problems.push(`${e.id} ${v.version}: ${v.artifactUrl} is missing`)
        else if (bytes.length !== v.sizeBytes) problems.push(`${e.id} ${v.version}: ${v.artifactUrl} is ${bytes.length} bytes, not ${v.sizeBytes}`)
        else if (createHash('sha256').update(bytes).digest('hex') !== v.sha256) problems.push(`${e.id} ${v.version}: ${v.artifactUrl} does not have the sha256 the index names`)
        else {
          const out = path.join(work, `${checked}`)
          try {
            await extractPackage(at, out)
            const read = parseManifest(JSON.parse(await fs.readFile(path.join(out, 'package.json'), 'utf8')))
            if (!read.ok) problems.push(`${e.id} ${v.version}: its package.json has problems: ${read.problems.join('; ')}`)
            else {
              const mismatch = entryMismatch(read.manifest, e, v)
              if (mismatch !== null) problems.push(`${e.id} ${v.version}: ${mismatch}`)
              // PE-J design §4: an SDK copy nothing in the package imports, for the maintainer to hear
              const sdk = await sdkCopyWarning(out)
              if (sdk !== null) warnings.push(`${e.id} ${v.version}: ${sdk.message}`)
            }
          } catch (err) {
            problems.push(`${e.id} ${v.version}: ${err instanceof PackageRefused ? err.message : `the package cannot be read: ${err instanceof Error ? err.message : String(err)}`}`)
          }
        }
      }
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
  // PE-E part 1: the parser drops a docs address or screenshots it cannot read; a maintainer hears each problem
  problems.push(...(await presentationProblems(text, base)))
  const reviewed = a.args.previous !== undefined ? { review } : {}
  if (problems.length > 0) return failed(`${a.args.path} has problems: ${problems.join('; ')}`, { problems, ...(warnings.length > 0 ? { warnings } : {}), ...reviewed })
  return {
    ok: true,
    body: { valid: true, sequence: parsed.catalog.sequence, plugins: parsed.catalog.plugins.length, artifactsChecked: checked, problems: [], ...(warnings.length > 0 ? { warnings } : {}), ...reviewed }
  }
}

/** Why `file` is not the reviewed index plus the three fields the signing run sets, or null (PE-C). */
async function reviewedProblem(index: string, file: string, reviewedFile: string): Promise<string | null> {
  const unstamped = (text: string | null): string | null => {
    const read = text === null ? null : parseStrictJson(text)
    if (read === null || !read.ok || !isObject(read.value)) return null
    const { sequence: _sequence, generatedAt: _generatedAt, expires: _expires, ...rest } = read.value
    return JSON.stringify(rest)
  }
  const theirs = unstamped(await fs.readFile(reviewedFile, 'utf8').catch(() => null))
  if (theirs === null) return `the reviewed index ${reviewedFile} cannot be read`
  const mine = unstamped(await fs.readFile(file, 'utf8').catch(() => null))
  return mine === theirs ? null : `${index} differs from the reviewed index in more than sequence, generatedAt and expires: it was not signed`
}

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/

async function signFile(a: Ctx): Promise<Outcome> {
  const { path: index, keyFile, keyId, reviewed } = a.args
  if (typeof index !== 'string' || typeof keyFile !== 'string' || typeof keyId !== 'string' || !KEY_ID.test(keyId))
    return invalid('plugins registry-sign needs --path <index.json>, --key-file <pem> and --key-id <id>')
  // A gate given with no file must stop the run, not be skipped (final review m6)
  if (reviewed !== undefined && typeof reviewed !== 'string') return invalid('--reviewed needs the reviewed index.json')
  if (a.args.keyList !== undefined && typeof a.args.keyList !== 'string') return invalid('--key-list needs the keys.json that will be deployed')
  const file = path.resolve(a.cwd, index)
  // The signing run signs the reviewed content and nothing else it did not set itself (PE-C)
  if (typeof reviewed === 'string') {
    const problem = await reviewedProblem(index, file, path.resolve(a.cwd, reviewed))
    if (problem !== null) return failed(problem)
  }
  // Only an index that validates is signed: a maintainer never signs what an install would refuse (final review m11),
  // with the same --previous, --key, --official and --fetch-artifacts checks it was given
  const checked = await validate(a)
  if (!checked.ok) return failed(`${index} does not validate, so it was not signed: ${checked.error.message}`, checked.error.details)
  const bytes = await fs.readFile(file)
  const pem = await fs.readFile(path.resolve(a.cwd, keyFile), 'utf8')
  const signed = signIndex(bytes, keyId, pem)
  // An index signed by a key the deployed key list does not name would be refused by every Astera the moment it is
  // deployed: it is not written (PE-C review follow-up m10)
  if (typeof a.args.keyList === 'string') {
    const list = parseKeyList(await fs.readFile(path.resolve(a.cwd, a.args.keyList), 'utf8'))
    const trusted = list.ok ? verifyIndex(bytes, signed, list.list.catalogKeys) : { ok: false as const, problem: 'the key list cannot be read' }
    if (!trusted.ok) return failed(`${index} was not signed: ${trusted.problem}`)
  }
  const signature = `${file}.sig`
  await fs.writeFile(signature, signed)
  return { ok: true, body: { signature, keyId, sha256: createHash('sha256').update(bytes).digest('hex') } }
}

async function keygen(a: Ctx): Promise<Outcome> {
  const { out, keyId, role } = a.args
  if (typeof out !== 'string' || typeof keyId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) return invalid('plugins registry-keygen needs --out <folder> and --key-id <id>')
  // The official catalog's two roles (PE-C): an offline root key signs the key list, a catalog key signs the index
  if (role !== undefined && role !== 'root' && role !== 'catalog') return invalid('--role must be root or catalog')
  const folder = path.resolve(a.cwd, out)
  const privateKeyFile = path.join(folder, role === undefined ? `${keyId}.pem` : `${keyId}.${role}.pem`)
  if (await fs.stat(privateKeyFile).then(() => true, () => false)) return invalid(`${privateKeyFile} already exists; a key is never written over`)
  const k = generateCatalogKey()
  await fs.mkdir(folder, { recursive: true })
  // Only its owner may read the private half, where the platform has modes
  await fs.writeFile(privateKeyFile, k.privateKeyPem, { mode: 0o600, flag: 'wx' })
  return { ok: true, body: { keyId, ...(role !== undefined ? { role } : {}), publicKey: k.publicKey, privateKeyFile } }
}

/** Signs the official catalog's key list with a root key (PE-C): only a list Astera would read, with Ed25519 catalog
 *  keys, not yet expired, and above the previous version when `--previous` names it. */
async function keysSign(a: Ctx): Promise<Outcome> {
  const { path: list, keyFile, keyId, previous } = a.args
  if (typeof list !== 'string' || typeof keyFile !== 'string' || typeof keyId !== 'string' || !KEY_ID.test(keyId))
    return invalid('plugins registry-keys-sign needs --path <keys.json>, --key-file <root key pem> and --key-id <id>')
  if (previous !== undefined && typeof previous !== 'string') return invalid('--previous needs the key list it replaces')
  const file = path.resolve(a.cwd, list)
  const bytes = await fs.readFile(file).catch(() => null)
  if (bytes === null) return invalid(`${list} cannot be read`)
  const parsed = parseKeyList(bytes.toString('utf8'))
  if (!parsed.ok) return failed(`${list} has problems: ${parsed.problems.join('; ')}`, { problems: parsed.problems })
  const notKeys = parsed.list.catalogKeys.filter((k) => !isEd25519PublicKey(k.publicKey)).map((k) => k.id)
  if (notKeys.length > 0) return failed(`${list}: ${notKeys.join(', ')} ${notKeys.length === 1 ? 'is' : 'are'} not an Ed25519 public key`)
  if (parsed.list.expires <= a.now()) return failed(`${list} has already expired: give it an expires in the future`)
  if (typeof previous === 'string') {
    const before = await fs.readFile(path.resolve(a.cwd, previous), 'utf8').catch(() => null)
    const read = before === null ? null : parseKeyList(before)
    if (read === null || !read.ok) return invalid(`${previous} cannot be read as a key list`)
    if (parsed.list.version <= read.list.version) return failed(`${list} is version ${parsed.list.version}: a new key list must be above the previous version ${read.list.version}`)
  }
  const pem = await fs.readFile(path.resolve(a.cwd, keyFile), 'utf8')
  const signature = `${file}.sig`
  await fs.writeFile(signature, signIndex(bytes, keyId, pem))
  return { ok: true, body: { signature, keyId, version: parsed.list.version } }
}

/** Sets the three fields the signing run owns (PE-C): `sequence` one above the higher of the deployed index's and the
 *  file's own (the index committed on main carries the last signed number, so a deployed index that cannot be read
 *  never makes the run sign number 1), `generatedAt` now, `expires` `--days` ahead (by default and at most the official
 *  ceiling, 180). */
async function stamp(a: Ctx): Promise<Outcome> {
  const { path: index, previous } = a.args
  if (typeof index !== 'string' || (previous !== undefined && typeof previous !== 'string'))
    return invalid('plugins registry-stamp needs --path <index.json>, and --previous <the deployed index.json> once one is deployed')
  const days = a.args.days === undefined ? STAMP_DAYS : Number(a.args.days)
  if (!Number.isInteger(days) || days < 1 || days > CATALOG_EXPIRES_CEILING_DAYS) return invalid(`--days must be a whole number from 1 to ${CATALOG_EXPIRES_CEILING_DAYS}`)
  const file = path.resolve(a.cwd, index)
  const read = parseStrictJson((await fs.readFile(file, 'utf8').catch(() => null)) ?? '')
  if (!read.ok || !isObject(read.value)) return invalid(`${index} cannot be read as an index`)
  const own = read.value.sequence
  let last = typeof own === 'number' && Number.isSafeInteger(own) && own >= 1 ? own : 0
  if (typeof previous === 'string') {
    const before = parseCatalog((await fs.readFile(path.resolve(a.cwd, previous), 'utf8').catch(() => null)) ?? '')
    if (!before.ok) return invalid(`${previous} cannot be read as an index: ${before.problems.slice(0, 3).join('; ')}`)
    last = Math.max(last, before.catalog.sequence)
  }
  const sequence = last + 1
  const now = Math.floor(a.now() / 1000) * 1000
  const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z')
  const v = read.value
  v.sequence = sequence
  v.generatedAt = iso(now)
  v.expires = iso(now + days * DAY_MS)
  await fs.writeFile(file, `${JSON.stringify(v, null, 2)}\n`)
  return { ok: true, body: { sequence, generatedAt: v.generatedAt, expires: v.expires } }
}
