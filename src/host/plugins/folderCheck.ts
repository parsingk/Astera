// A plugin folder checked the way an install checks it (Plugin Platform V2, Phase 2 step 4a, spec E4 validate), every
// problem named by a code a program can read, the manifest field it is about, and the install's own sentence. Used by
// `astera plugins validate`, which answers it, and `astera plugins pack`, which archives the copy it checked.
//
// The checks are the install's: the manifest (core/plugins/manifest.ts), the install's own copier (copyFolder.ts: linked
// layouts, links that leave the folder, what is not a file or a folder), walked without copying unless a copy is kept,
// and the entry and ui as files. Only what an install would refuse is a problem; that this Astera would not run it, which
// an install still takes and says, is a warning.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { licenseProblem, reservedName } from '../../core/plugins/licenseIds'
import { incompatibility, parseManifest, type PluginManifest } from '../../core/plugins/manifest'
import { SIDEBAR_ICONS, isSidebarIcon } from '../../core/plugins/sidebarIcons'
import { PluginCopyRefused, checkPluginTree, copyPluginFolder, layoutProblem } from './copyFolder'
import { readPackage } from './packageFile'

export type FolderProblemCode =
  | 'NOT_A_FOLDER'
  | 'MANIFEST_UNREADABLE'
  | 'MANIFEST_INVALID'
  | 'INCOMPATIBLE'
  | 'LAYOUT_REFUSED'
  | 'COPY_REFUSED'
  | 'ENTRY_MISSING'
  | 'UI_MISSING'
  /** A declared agent's script is not a file in the plugin (provider plugin SDK design §4). */
  | 'SCRIPT_MISSING'
  /** `plugins pack` only: the package it made would be refused by `install --file` (tarball.ts's limits and names). */
  | 'PACKAGE_REFUSED'
  /** `plugins pack` only: a dependency the package would not carry, which `install --file` would not fetch. */
  | 'DEPENDENCIES_NOT_PACKED'
  /** Warnings only (PE-B part 3): no license named, one core/plugins/licenseIds.ts does not know, no LICENSE file at the
   *  top, a name the official registry keeps for Astera's own plugins. An install takes each of them. */
  | 'LICENSE_MISSING'
  | 'LICENSE_UNKNOWN'
  | 'LICENSE_FILE_MISSING'
  | 'NAME_RESERVED'
  /** `plugins pack` only, a warning: it bundles dependencies with no package-lock.json to record their versions. */
  | 'LOCKFILE_MISSING'
  /** A warning (PE-J design §4): the package carries @astera-app/plugin-sdk and no script it ships seems to load it. */
  | 'SDK_UNUSED'
  /** A warning (plugin rail icons): a sidebar view names an icon Astera does not draw, so its rail button shows the puzzle. */
  | 'SIDEBAR_ICON_UNKNOWN'

export interface FolderProblem {
  code: FolderProblemCode
  /** The manifest field a MANIFEST_INVALID problem is about, when its sentence names one. */
  field?: string
  message: string
}

export interface FolderCheck {
  /** The plugin the folder holds, once its manifest reads. */
  plugin?: { id: string; name: string; version: string; trust: PluginManifest['trust'] }
  problems: FolderProblem[]
  /** What an install takes but is worth saying: INCOMPATIBLE (this Astera would not run it), then the license and
   *  reserved name warnings. */
  warnings: FolderProblem[]
  /** Where the checked copy was kept (opts.keepCopy), when it was made and kept. */
  copy?: string
}

/** The manifest field a parseManifest sentence starts with: `astera.contributes.commands: ...`, `version "x" ...`. */
const FIELD = /^(astera(?:\.[A-Za-z0-9_]+)*|name|version|displayName|description|engines\.astera)\b/

const problemOf = (code: FolderProblemCode, message: string): FolderProblem => ({ code, message })

/** Checks `folder` as an install would for an Astera at `host`. With `keepCopy`, the copy is made there and checked and
 *  kept (pack archives it); otherwise the folder is walked by the copier's rules and nothing is copied. */
export async function checkPluginFolder(
  folder: string,
  host: { version: string; capabilities: readonly string[] },
  opts: { keepCopy?: string } = {}
): Promise<FolderCheck> {
  const isFolder = await fs.stat(folder).then((s) => s.isDirectory(), () => false)
  if (!isFolder) return { problems: [problemOf('NOT_A_FOLDER', `${folder} is not a folder`)], warnings: [] }

  const pkg = await readPackage(folder)
  if (!pkg.ok) return { problems: [problemOf('MANIFEST_UNREADABLE', pkg.error)], warnings: [] }
  const parsed = parseManifest(pkg.pkg)
  if (!parsed.ok) {
    return {
      problems: parsed.problems.map((message) => {
        const field = FIELD.exec(message)?.[1]
        return { code: 'MANIFEST_INVALID', ...(field !== undefined ? { field } : {}), message }
      }),
      warnings: []
    }
  }
  const m = parsed.manifest
  const plugin = { id: m.id, name: m.name, version: m.version, trust: m.trust }
  const problems: FolderProblem[] = []
  const incompatible = incompatibility(m, host)
  const sdk = await sdkCopyWarning(folder)
  const warnings = [
    ...(incompatible !== null ? [problemOf('INCOMPATIBLE', incompatible)] : []),
    ...(await namingWarnings(folder, pkg.pkg, m.name)),
    ...(sdk !== null ? [sdk] : []),
    ...sidebarIconWarnings(pkg.pkg)
  ]

  const layout = await layoutProblem(folder)
  if (layout !== null) return { plugin, problems: [problemOf('LAYOUT_REFUSED', layout)], warnings }

  // The copy that will be packed, or, for a check alone, the folder walked by the copier's rules
  const at = opts.keepCopy ?? folder
  let walked = false
  try {
    if (opts.keepCopy !== undefined) await copyPluginFolder(folder, opts.keepCopy)
    else await checkPluginTree(folder)
    walked = true
  } catch (e) {
    if (!(e instanceof PluginCopyRefused)) throw e
    problems.push(problemOf('COPY_REFUSED', e.message))
  }
  if (walked) {
    const isFile = (rel: string): Promise<boolean> => fs.stat(path.join(at, rel)).then((s) => s.isFile(), () => false)
    if (m.entry !== undefined && !(await isFile(m.entry))) problems.push(problemOf('ENTRY_MISSING', `the entry ${m.entry} is not a file in the plugin`))
    if (m.ui !== undefined && !(await isFile(m.ui))) problems.push(problemOf('UI_MISSING', `the ui ${m.ui} is not a file in the plugin`))
    for (const agent of m.contributes.agents ?? [])
      if (agent.script !== undefined && !(await isFile(agent.script)))
        problems.push(problemOf('SCRIPT_MISSING', `the script ${agent.script} of agent ${agent.id} is not a file in the plugin`))
  }
  return { plugin, problems, warnings, ...(opts.keepCopy !== undefined && walked ? { copy: opts.keepCopy } : {}) }
}

const SDK_NAME = '@astera-app/plugin-sdk'
/** A load of the SDK or one of its parts: `from '…'`, `import('…')`, `require('…')`, a bare `import '…'`, or a page's
 *  `src="…"`, by its name or by a path through node_modules (a panel page loads it so; final review M2). */
const SDK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|\bsrc\s*=\s*)(['"`])(?:[^'"`\n]*node_modules\/)?@astera-app\/plugin-sdk(?:\/[^'"`]*)?\1/
/** What may load it: scripts, TypeScript an entry may be, and pages with their inline scripts. */
const SCRIPT = /\.(?:js|mjs|cjs|ts|mts|cts|html?)$/i

/** A script with its comments taken out, in one pass (final review M2: a `//` or `/*` inside a string is not a comment,
 *  and an unclosed `/*` costs one scan): strings are kept as they are, since an import's name is one. A regular
 *  expression literal holding `//` can still read as a comment, which errs toward the warning. */
function withoutComments(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      const end = src.indexOf('\n', i)
      i = end === -1 ? src.length : end
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2)
      out += ' '
      i = end === -1 ? src.length : end + 2
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < src.length && src[j] !== c && !(c !== '`' && src[j] === '\n')) j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, j + 1)
      i = j + 1
    } else {
      out += c
      i += 1
    }
  }
  return out
}

/** The SDK copy nothing runs (PE-J design §4): when the package at `root` carries @astera-app/plugin-sdk (its
 *  bundleDependencies name it, or are `true` while its dependencies list it) and no script or page it ships outside
 *  node_modules loads it, a warning: the SDK's types are for an editor, and its runtime code only for a script that
 *  imports it. Null otherwise, and for a package.json that does not read. `plugins pack` and `registry-validate` run it
 *  on the package; `validate`, which has none, on the folder. */
export async function sdkCopyWarning(root: string): Promise<FolderProblem | null> {
  let pkg: Record<string, unknown>
  try {
    const read = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as unknown
    if (typeof read !== 'object' || read === null) return null
    pkg = read as Record<string, unknown>
  } catch {
    return null
  }
  const deps = typeof pkg.dependencies === 'object' && pkg.dependencies !== null ? (pkg.dependencies as Record<string, unknown>) : {}
  const bundled = pkg.bundleDependencies ?? pkg.bundledDependencies
  const carried = Array.isArray(bundled) ? bundled.includes(SDK_NAME) : bundled === true && SDK_NAME in deps
  if (!carried) return null
  const scripts: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.git') await walk(path.join(dir, e.name))
      } else if (e.isFile() && SCRIPT.test(e.name)) scripts.push(path.join(dir, e.name))
    }
  }
  await walk(root)
  for (const file of scripts) {
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    if (SDK_IMPORT.test(withoutComments(text))) return null
  }
  return {
    code: 'SDK_UNUSED',
    message: `the package carries ${SDK_NAME}, and no script it ships seems to load it: if nothing loads it at run time, list it in devDependencies instead, or drop it from bundleDependencies`
  }
}

/** A sidebar view naming an icon Astera does not draw (plugin rail icons): it installs, and its rail button is the puzzle. */
function sidebarIconWarnings(pkg: unknown): FolderProblem[] {
  const astera = typeof pkg === 'object' && pkg !== null ? (pkg as Record<string, unknown>).astera : undefined
  const contributes = typeof astera === 'object' && astera !== null ? (astera as Record<string, unknown>).contributes : undefined
  const sidebar = typeof contributes === 'object' && contributes !== null ? (contributes as Record<string, unknown>).sidebar : undefined
  if (!Array.isArray(sidebar)) return []
  return sidebar
    .filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && v.icon !== undefined && !isSidebarIcon(v.icon))
    .map((v) => ({
      code: 'SIDEBAR_ICON_UNKNOWN' as const,
      field: 'astera.contributes.sidebar',
      message: `${String(v.id)} names the icon ${JSON.stringify(v.icon)}, which Astera does not draw, so its rail button shows the puzzle: name one of ${SIDEBAR_ICONS.join(', ')}`
    }))
}

/** A LICENSE or LICENCE file at the folder's top, with any extension (what pack always carries). */
const LICENSE_FILE = /^licen[cs]e(?:\..*)?$/i

/** The license and name warnings (PE-B part 3, spec validate), in that order. */
async function namingWarnings(folder: string, pkg: unknown, name: string): Promise<FolderProblem[]> {
  const license = typeof pkg === 'object' && pkg !== null ? (pkg as Record<string, unknown>).license : undefined
  const out: FolderProblem[] = []
  const problem = licenseProblem(license)
  if (problem === 'missing')
    out.push({ code: 'LICENSE_MISSING', field: 'license', message: 'package.json names no license; the official registry lists only a plugin that names one, such as Apache-2.0 or MIT' })
  if (problem === 'unknown')
    out.push({
      code: 'LICENSE_UNKNOWN',
      field: 'license',
      message: `the license ${JSON.stringify(license)} is not an SPDX id Astera knows; name one such as MIT or Apache-2.0, an expression of them, LicenseRef-<name>, UNLICENSED or SEE LICENSE IN <file>`
    })
  // SEE LICENSE IN <file> names the file that holds the text, whatever its name (final review minor)
  const named = typeof license === 'string' ? /^SEE LICEN[CS]E IN (.+)$/.exec(license.trim())?.[1]?.trim() : undefined
  if (named !== undefined) {
    const at = path.resolve(folder, named)
    const inside = !path.relative(folder, at).startsWith('..') && !path.isAbsolute(path.relative(folder, at))
    if (!inside || !(await fs.stat(at).then((s) => s.isFile(), () => false)))
      out.push({ code: 'LICENSE_FILE_MISSING', message: `${named}, the file the license names, is not a file in the folder, so a package of it carries no license text` })
  } else if (license !== 'UNLICENSED') {
    const top = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
    if (!top.some((e) => e.isFile() && LICENSE_FILE.test(e.name)))
      out.push({ code: 'LICENSE_FILE_MISSING', message: 'there is no LICENSE file at the top of the folder, so a package of it carries no license text' })
  }
  if (reservedName(name))
    out.push({ code: 'NAME_RESERVED', field: 'name', message: `${name} is a name the official registry keeps for Astera's own plugins: the @astera-app/ scope and the astera. prefix` })
  return out
}
