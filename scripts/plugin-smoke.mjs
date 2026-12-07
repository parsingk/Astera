// The official plugins' compatibility smoke (PE-J design §3, docs/releasing.md "Plugin compatibility"): each packed
// plugin is installed into a scratch Host with the shipped CLI, waited on until it runs, tested in Astera's plugin
// runtime as its package ships, and removed; the scratch Host is always stopped after. Run with the Electron binary as
// node, as CI's "Official plugins" step runs the CLI:
//
//   ELECTRON_RUN_AS_NODE=1 <electron> scripts/plugin-smoke.mjs --cli out/main/cli.js --packages <folder>
//       [--plugins <dir,...>] [--summary <file>]
//
//   node scripts/plugin-smoke.mjs --plan [--plugin <dir>]
//       prints min=<version> and cells=<json>: the Asteras a run installs into (compatCells), for GITHUB_OUTPUT
//
// The script imports nothing of the repository, so the workflow carries it beside the packages and runs it in a
// checkout of an older release too. <folder> holds, per plugin, <dir>.tgz (what `plugins pack` made), <dir>/ (that package extracted), <dir>.fixtures.json
// when its `plugins test` needs answers from a Host, and <dir>.settings.json when it needs settings to start (the
// plugin's test/smoke-settings.json: placeholders, never a secret). Exits 1 when a plugin fails, naming why.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Whether this file is the one node was started with (build-packages.mjs has the same; this script imports nothing of
 *  the repository, so it keeps its own). */
function isMain(argv1, metaUrl) {
  if (!argv1) return false
  const real = (p) => {
    try {
      return realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  return real(argv1) === real(fileURLToPath(metaUrl))
}

const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map((n) => Number.parseInt(n, 10) || 0))
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/** The Asteras a run installs into (PE-J design §3, decision 4): this commit's own build, raised to the highest
 *  minimum the plugins name (the next release is this commit), and each release a plugin names as its minimum, with
 *  the plugins that run on it. `only` narrows it to one plugin folder. */
export function compatCells(plugins, only) {
  const chosen = only ? plugins.filter((p) => p.dir === only) : plugins
  if (only && chosen.length === 0) throw new Error(`no official plugin ${only}`)
  const mins = [...new Set(chosen.map((p) => p.min))].sort(compareVersions)
  return {
    min: mins.at(-1),
    cells: [
      { astera: 'develop', plugins: '' },
      ...mins.map((m) => ({ astera: `v${m}`, plugins: chosen.filter((p) => compareVersions(p.min, m) <= 0).map((p) => p.dir).join(',') }))
    ]
  }
}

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

/** One plugin: install the package, give it its settings, wait for it to run, test the extracted package, read what the
 *  Host recorded of it (after the test, so a crash during it counts), then remove it whatever happened once it was
 *  installed. A step it could not do fails it, the remove included. `run(args)` is one CLI call answering
 *  `{ code, data, error, details }`. */
export async function smokeOne(plugin, run, o = {}) {
  if (plugin.missing) return { dir: plugin.dir, ok: false, why: 'not in the packages folder' }
  const waitMs = o.waitMs ?? WAIT_MS
  const pollMs = o.pollMs ?? POLL_MS
  const sleep = o.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  let installed = false
  let why = null
  try {
    why = await (async () => {
      const install = await run(['plugins', 'install', '--file', plugin.tgz, '--yes'])
      if (install.code !== 0) return `install: ${message(install)}`
      installed = true
      // A plugin that needs a setting is held back until it has one (SonarQube's server): the placeholders it starts with
      const sets = Object.entries(plugin.settings ?? {}).flatMap(([k, v]) => ['--set', `${k}=${v}`])
      if (sets.length > 0) {
        const configured = await run(['plugins', 'configure', '--id', plugin.id, ...sets])
        if (configured.code !== 0) return `configure: ${message(configured)}`
      }
      const until = Date.now() + waitMs
      for (;;) {
        const list = await run(['plugins', 'list'])
        if (list.code !== 0) return `list: ${message(list)}`
        const last = (list.data?.plugins ?? []).find((p) => p.id === plugin.id)
        const judged = judgeRow(last)
        if (judged.ok === true) break
        if (judged.ok === false) return judged.why
        if (Date.now() >= until) return `did not run within ${Math.round(waitMs / 1000)} s; last ${last ? last.status : 'not listed'}`
        await sleep(pollMs)
      }
      const test = await run(['plugins', 'test', '--path', plugin.folder, ...(plugin.fixtures ? ['--fixtures', plugin.fixtures] : []), ...sets])
      if (test.code !== 0) {
        // A failed check is exit 1 with the checks in the error's details
        const checks = test.details?.checks ?? test.data?.checks ?? []
        const failed = checks.filter((c) => c.ok !== true).map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ''}`)
        return `plugins test failed: ${failed.length > 0 ? failed.join(', ') : message(test)}`
      }
      const audit = await run(['plugins', 'audit', '--id', plugin.id])
      if (audit.code !== 0) return `audit: ${message(audit)}`
      const crash = (audit.data?.entries ?? []).find((e) => e.plugin === plugin.id && (e.event === 'exited' || e.event === 'failed'))
      if (crash) return `the Host recorded ${crash.event}${typeof crash.detail === 'string' ? ` (${crash.detail})` : ''}`
      return null
    })()
  } catch (e) {
    why = e instanceof Error ? e.message : String(e)
  }
  if (installed) {
    const removed = await run(['plugins', 'remove', '--id', plugin.id, '--delete-data']).catch((e) => ({ code: 1, error: e instanceof Error ? e.message : String(e) }))
    if (removed.code !== 0) why = [why, `remove: ${message(removed)}`].filter((w) => w !== null).join('; ')
  }
  return why === null ? { dir: plugin.dir, ok: true } : { dir: plugin.dir, ok: false, why }
}

/** Every plugin in turn on one scratch Host, its catalog check off (no network, nothing from the live catalog), the Host
 *  stopped at the end whatever happened. A Host that does not start, or a check that cannot be turned off, fails every
 *  plugin with why; a Host that does not stop fails the run as one more line. */
export async function smokeAll(plugins, run, o = {}) {
  const all = (why) => plugins.map((p) => ({ dir: p.dir, ok: false, why }))
  let results
  try {
    const start = await run(['host', 'start'])
    if (start.code !== 0) results = all(`the scratch Host did not start: ${message(start)}`)
    else {
      const off = await run(['plugins', 'catalog-configure', '--auto-check', 'off'])
      if (off.code !== 0) results = all(`the catalog check could not be turned off: ${message(off)}`)
      else {
        results = []
        for (const p of plugins) results.push(await smokeOne(p, run, o))
      }
    }
  } catch (e) {
    results = all(e instanceof Error ? e.message : String(e))
  }
  const stop = await run(['host', 'stop']).catch((e) => ({ code: 1, error: e instanceof Error ? e.message : String(e) }))
  if (stop.code !== 0) results.push({ dir: 'scratch Host', ok: false, why: `host stop: ${message(stop)}` })
  return results
}

/** One Markdown line per plugin, the failed ones first. */
export function summaryLines(results) {
  return [...results.filter((r) => !r.ok).map((r) => `- FAIL ${r.dir}: ${r.why}`), ...results.filter((r) => r.ok).map((r) => `- ok ${r.dir}`)]
}

/** The plugins in a packages folder: each <dir>/ with a package.json beside <dir>.tgz, with its fixtures and settings
 *  when present. A plugin `only` names that is not there comes back marked missing, so it fails rather than being
 *  skipped. */
export function packagesIn(folder, only) {
  const found = readdirSync(folder)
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
  const missing = (only ?? []).filter((dir) => !found.some((p) => p.dir === dir)).map((dir) => ({ dir, missing: true }))
  return [...found, ...missing]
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
        resolve({
          code: code ?? 1,
          data: read?.data,
          error: read?.error?.message ?? (code === 0 ? undefined : err.trim().split('\n').at(-1) || undefined),
          details: read?.error?.details
        })
      })
    })
}

if (isMain(process.argv[1], import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = (name) => {
    const at = args.indexOf(`--${name}`)
    return at === -1 ? undefined : args[at + 1]
  }
  if (args.includes('--plan')) {
    // The official plugins of the checkout it runs in, each with the minimum Astera its manifest names
    const plugins = readdirSync('plugins')
      .filter((dir) => existsSync(path.join('plugins', dir, 'package.json')))
      .sort()
      .map((dir) => ({ dir, min: JSON.parse(readFileSync(path.join('plugins', dir, 'package.json'), 'utf8')).astera?.minAsteraVersion }))
      .filter((p) => typeof p.min === 'string')
    const plan = compatCells(plugins, flag('plugin') || undefined)
    console.log(`min=${plan.min}`)
    console.log(`cells=${JSON.stringify(plan.cells)}`)
    process.exit(0)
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
