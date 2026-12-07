// The official plugins' compatibility smoke (PE-J design §3, docs/releasing.md "Plugin compatibility"): each packed
// plugin is installed into a scratch Host with the shipped CLI, waited on until it runs, tested in Astera's plugin
// runtime as its package ships, and removed; the scratch Host is always stopped after. Run with the Electron binary as
// node, as CI's "Official plugins" step runs the CLI:
//
//   ELECTRON_RUN_AS_NODE=1 <electron> scripts/plugin-smoke.mjs --cli out/main/cli.js --packages <folder>
//       [--plugins <dir,...>] [--summary <file>]
//
// <folder> holds, per plugin, <dir>.tgz (what `plugins pack` made), <dir>/ (that package extracted), <dir>.fixtures.json
// when its `plugins test` needs answers from a Host, and <dir>.settings.json when it needs settings to start (the
// plugin's test/smoke-settings.json: placeholders, never a secret). Exits 1 when a plugin fails, naming why.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMain } from './build-packages.mjs'

/** How long a plugin may take to run after its install, and how often its row is read. */
export const WAIT_MS = 60_000
export const POLL_MS = 1_000

/** What a plugin row says for the smoke: running and ready pass; a status with a reason that will not change by itself
 *  (stopped, failed, incompatible, disabled) fails at once; anything else, a row not there yet included, is waited on. */
export function judgeRow(row) {
  if (!row || typeof row !== 'object') return { wait: true }
  if (row.status === 'running' || row.status === 'ready') return { ok: true }
  const why = typeof row.reason === 'string' && row.reason !== '' ? `${row.status}: ${row.reason}` : null
  if (row.status === 'disabled') return { ok: false, why: why ?? 'disabled' }
  if ((row.status === 'stopped' || row.status === 'failed' || row.status === 'incompatible') && why !== null) return { ok: false, why }
  return { wait: true }
}

const message = (r) => (typeof r.error === 'string' ? r.error : `exit ${r.code}`)

/** One plugin: install the package, wait for it to run, read what the Host recorded of it, test the extracted package,
 *  then remove it whatever happened once it was installed. `run(args)` is one CLI call answering `{ code, data, error }`. */
export async function smokeOne(plugin, run, o = {}) {
  const waitMs = o.waitMs ?? WAIT_MS
  const pollMs = o.pollMs ?? POLL_MS
  const sleep = o.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const fail = (why) => ({ dir: plugin.dir, ok: false, why })
  let installed = false
  try {
    const install = await run(['plugins', 'install', '--file', plugin.tgz, '--yes'])
    if (install.code !== 0) return fail(`install: ${message(install)}`)
    installed = true
    // A plugin that needs a setting is held back until it has one (SonarQube's server): the placeholders it starts with
    const sets = Object.entries(plugin.settings ?? {}).flatMap(([k, v]) => ['--set', `${k}=${v}`])
    if (sets.length > 0) {
      const configured = await run(['plugins', 'configure', '--id', plugin.id, ...sets])
      if (configured.code !== 0) return fail(`configure: ${message(configured)}`)
    }
    const until = Date.now() + waitMs
    let last = null
    for (;;) {
      const list = await run(['plugins', 'list'])
      last = (list.data?.plugins ?? []).find((p) => p.id === plugin.id)
      const judged = judgeRow(last)
      if (judged.ok === true) break
      if (judged.ok === false) return fail(judged.why)
      if (Date.now() >= until) return fail(`did not run within ${Math.round(waitMs / 1000)} s; last ${last ? last.status : 'not listed'}`)
      await sleep(pollMs)
    }
    const audit = await run(['plugins', 'audit', '--id', plugin.id])
    const crash = (audit.data?.entries ?? []).find((e) => e.plugin === plugin.id && (e.event === 'exited' || e.event === 'failed'))
    if (crash) return fail(`the Host recorded ${crash.event}${typeof crash.detail === 'string' ? ` (${crash.detail})` : ''}`)
    const test = await run(['plugins', 'test', '--path', plugin.folder, ...(plugin.fixtures ? ['--fixtures', plugin.fixtures] : []), ...sets])
    if (test.code !== 0) {
      const failed = (test.data?.checks ?? []).filter((c) => c.ok !== true).map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ''}`)
      return fail(`plugins test failed: ${failed.length > 0 ? failed.join(', ') : message(test)}`)
    }
    return { dir: plugin.dir, ok: true }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  } finally {
    if (installed) await run(['plugins', 'remove', '--id', plugin.id, '--delete-data']).catch(() => {})
  }
}

/** Every plugin in turn on one scratch Host, its catalog check off (no network), the Host stopped at the end whatever
 *  happened. A Host that does not start fails every plugin with why. */
export async function smokeAll(plugins, run, o = {}) {
  try {
    const start = await run(['host', 'start'])
    if (start.code !== 0) return plugins.map((p) => ({ dir: p.dir, ok: false, why: `the scratch Host did not start: ${message(start)}` }))
    await run(['plugins', 'catalog-configure', '--auto-check', 'off'])
    const results = []
    for (const p of plugins) results.push(await smokeOne(p, run, o))
    return results
  } catch (e) {
    return plugins.map((p) => ({ dir: p.dir, ok: false, why: e instanceof Error ? e.message : String(e) }))
  } finally {
    await run(['host', 'stop']).catch(() => {})
  }
}

/** One Markdown line per plugin, the failed ones first. */
export function summaryLines(results) {
  return [...results.filter((r) => !r.ok).map((r) => `- FAIL ${r.dir}: ${r.why}`), ...results.filter((r) => r.ok).map((r) => `- ok ${r.dir}`)]
}

/** The plugins in a packages folder: each <dir>/ with a package.json beside <dir>.tgz, with its fixtures and settings
 *  when present. */
export function packagesIn(folder, only) {
  return readdirSync(folder)
    .filter((dir) => statSync(path.join(folder, dir)).isDirectory() && existsSync(path.join(folder, dir, 'package.json')) && existsSync(path.join(folder, `${dir}.tgz`)))
    .filter((dir) => !only || only.includes(dir))
    .sort()
    .map((dir) => {
      const fixtures = path.join(folder, `${dir}.fixtures.json`)
      const settings = path.join(folder, `${dir}.settings.json`)
      return {
        dir,
        id: JSON.parse(readFileSync(path.join(folder, dir, 'package.json'), 'utf8')).name,
        tgz: path.join(folder, `${dir}.tgz`),
        folder: path.join(folder, dir),
        ...(existsSync(fixtures) ? { fixtures } : {}),
        ...(existsSync(settings) ? { settings: JSON.parse(readFileSync(settings, 'utf8')) } : {})
      }
    })
}

/** One call of the CLI at `cli` for the profile `profileDir`, with none of the caller's Astera, Claude or Codex
 *  variables, its answer read from the JSON it prints. */
function cliRunner(cli, profileDir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTERA_|CLAUDE_|CODEX_|CLAUDECODE)/.test(k) || k === 'CLAUDE_CODE_GIT_BASH_PATH'))
  env.ASTERA_PROFILE_DIR = profileDir
  env.ELECTRON_RUN_AS_NODE = '1'
  return (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args, '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      let out = ''
      let err = ''
      child.stdout.on('data', (b) => (out += b))
      child.stderr.on('data', (b) => (err += b))
      child.on('error', reject)
      child.on('close', (code) => {
        const line = out.trim().split('\n').at(-1) ?? ''
        let read = null
        try {
          read = JSON.parse(line)
        } catch {
          read = null
        }
        resolve({ code: code ?? 1, data: read?.data, error: read?.error?.message ?? (code === 0 ? undefined : (err.trim().split('\n').at(-1) || undefined)) })
      })
    })
}

if (isMain(process.argv[1], import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = (name) => {
    const at = args.indexOf(`--${name}`)
    return at === -1 ? undefined : args[at + 1]
  }
  const cli = flag('cli')
  const folder = flag('packages')
  if (!cli || !folder) {
    console.error('usage: plugin-smoke.mjs --cli <out/main/cli.js> --packages <folder> [--plugins <dir,...>] [--summary <file>]')
    process.exit(2)
  }
  const only = flag('plugins')?.split(',').filter((d) => d !== '')
  const plugins = packagesIn(path.resolve(folder), only)
  if (plugins.length === 0) {
    console.error(`no plugin package in ${folder}`)
    process.exit(1)
  }
  const profileDir = mkdtempSync(path.join(os.tmpdir(), 'astera-plugin-smoke-'))
  const results = await smokeAll(plugins, cliRunner(path.resolve(cli), profileDir))
  const lines = summaryLines(results)
  console.log(lines.join('\n'))
  const summary = flag('summary')
  if (summary) appendFileSync(summary, `${lines.join('\n')}\n`)
  // On Windows the folder can stay held for a while after the Host stopped (measured: another program, not the Host;
  // deletable seconds after this exits); a temporary folder left is no failure
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  } catch (e) {
    console.error(`left ${profileDir}: ${e instanceof Error ? e.message : String(e)}`)
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1)
}
