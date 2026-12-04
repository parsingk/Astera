// Which official plugin a release names (docs/releasing.md, "Releasing an official plugin"): the tag
// `plugin-sonarqube-check-v0.1.0` is plugins/sonarqube-check at 0.1.0, and the version must be the one its package.json
// holds. .github/workflows/plugin-release.yml runs it and reads what it writes:
//
//   node scripts/plugin-release-target.mjs --tag plugin-sonarqube-check-v0.1.0 --notes-out notes.md
//       dir=sonarqube-check, name=@astera-app/sonarqube-check, version=0.1.0, asset=sonarqube-check-0.1.0.tgz,
//       and the CHANGELOG's section for 0.1.0 in notes.md
//   node scripts/plugin-release-target.mjs --plugin sonarqube-check --notes-out notes.md
//       the same for a dry run, at the version it holds
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './build-packages.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** A plugin folder's name: what `plugins/` holds, never a path. */
const FOLDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** The name and version plugins/<dir>/package.json holds; null when there is no such plugin. */
function readManifest(dir) {
  const file = path.join(root, 'plugins', dir, 'package.json')
  if (!existsSync(file)) return null
  const m = JSON.parse(readFileSync(file, 'utf8'))
  return { name: m.name, version: m.version }
}

/** What a release of the folder holds; its package must be the official one of that folder (`@astera-app/<folder>`), so a
 *  mistyped name never reaches the release title or the catalog. */
function target(dir, m) {
  if (m.name !== `@astera-app/${dir}`) throw new Error(`plugins/${dir}/package.json names ${m.name}: an official plugin is @astera-app/${dir}`)
  return { dir, name: m.name, version: m.version, asset: `${dir}-${m.version}.tgz` }
}

/** The plugin a tag releases. Throws, saying what to push, when the tag names none or another version. */
export function pluginReleaseTarget(tag, read = readManifest) {
  const m = /^plugin-(.+)-v(\d+\.\d+\.\d+)$/.exec(tag)
  const dir = m?.[1]
  // plugin-sdk-vX.Y.Z publishes the SDK to npm (publish-packages.yml), never a plugin
  const pkg = m && dir !== 'sdk' && FOLDER.test(dir) ? read(dir) : null
  if (!m || pkg === null) throw new Error(`${tag} names no plugin under plugins/: a plugin release tag is plugin-<folder>-vX.Y.Z`)
  if (pkg.version !== m[2]) throw new Error(`${tag} does not match plugins/${dir}/package.json (${pkg.version}): push plugin-${dir}-v${pkg.version}, or change its version first`)
  return target(dir, pkg)
}

/** A plugin by its folder, at the version it holds: what a dry run builds. */
export function pluginDryRunTarget(dir, read = readManifest) {
  const pkg = FOLDER.test(dir) ? read(dir) : null
  if (pkg === null) throw new Error(`${dir} is not a plugin under plugins/`)
  return target(dir, pkg)
}

/** The release notes of a version: its CHANGELOG section's text, under a heading that is the version alone. */
export function pluginNotes(changelog, version) {
  const lines = changelog.split(/\r\n|\r|\n/)
  const start = lines.findIndex((l) => l.trim() === `## ${version}`)
  if (start < 0) throw new Error(`the CHANGELOG has no section "## ${version}": add the version's release notes under that heading`)
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  const text = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim()
  if (text === '') throw new Error(`the CHANGELOG's section "## ${version}" is empty: write the version's release notes there`)
  return text
}

if (isMain(process.argv[1], import.meta.url)) {
  const args = process.argv.slice(2)
  const value = (flag) => {
    const i = args.indexOf(flag)
    return i >= 0 ? args[i + 1] : undefined
  }
  try {
    const tag = value('--tag')
    const plugin = value('--plugin')
    const notesOut = value('--notes-out')
    if ((tag === undefined) === (plugin === undefined) || notesOut === undefined) {
      throw new Error('usage: plugin-release-target.mjs (--tag <tag> | --plugin <folder>) --notes-out <file>')
    }
    const t = tag !== undefined ? pluginReleaseTarget(tag) : pluginDryRunTarget(plugin)
    const notes = pluginNotes(readFileSync(path.join(root, 'plugins', t.dir, 'CHANGELOG.md'), 'utf8'), t.version)
    writeFileSync(notesOut, `${notes}\n`)
    process.stdout.write(`dir=${t.dir}\nname=${t.name}\nversion=${t.version}\nasset=${t.asset}\n`)
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 1
  }
}
