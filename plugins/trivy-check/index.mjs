// @ts-check
// Trivy Security Scanner: an Astera completion check that fails a Task only on the vulnerable dependencies it brought,
// scanned by the person's own Trivy against a vulnerability database updated only when they press Update (batch D
// design §9 to §12). The check never downloads anything and never changes the repository.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

import { statSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runTrivyCheck } from './lib/check.mjs'
import { tarProgram } from './lib/git.mjs'
import { childEnv, createRunner } from './lib/process.mjs'
import { createServer } from './lib/server.mjs'
import { findTrivy } from './lib/trivy.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').CompletionCheckProvider} PluginDefinition */
/** @typedef {import('./lib/check.mjs').CheckDeps} CheckDeps */

const env = childEnv(process.env)
const git = createRunner({ program: 'git', env })
const tar = createRunner({ program: tarProgram(process.platform, process.env), env })

/** Whether `p` is a file this computer can run. @param {string} p */
function isExecutable(p) {
  try {
    const s = statSync(p)
    return s.isFile() && (process.platform === 'win32' || (s.mode & 0o111) !== 0)
  } catch {
    return false
  }
}

/** The trivy program to run, by the setting or PATH. @param {string | undefined} setting */
const findTheTrivy = (setting) => findTrivy(setting, { platform: process.platform, env: process.env, isExecutable })

/** What the check and the panel run with, the person's settings as they are now.
 *  @param {Readonly<Record<string, string | number | boolean>>} settings @param {AbortSignal} [signal] @returns {CheckDeps} */
const depsOf = (settings, signal) => ({
  settings,
  findTrivy: findTheTrivy,
  trivy: (program) => createRunner({ program, env }),
  git,
  tar,
  now: Date.now,
  tmpdir: () => mkdtemp(path.join(os.tmpdir(), 'astera-trivy-')),
  rm: (dir) => rm(dir, { recursive: true, force: true }),
  writeFile: (p, text) => writeFile(p, text, 'utf8'),
  readFile: (p) => readFile(p, 'utf8').catch(() => null),
  isFolder: (p) =>
    stat(p)
      .then((s) => s.isDirectory())
      .catch(() => false),
  ...(signal ? { signal } : {})
})

/** @type {ReturnType<typeof createServer> | null} */
let server = null

/** @type {PluginDefinition} */
export default {
  activate(ctx) {
    server = createServer({
      deps: (signal) => depsOf(ctx.settings, signal),
      post: (m) => void ctx.panels.post(/** @type {object} */ (m)).catch(() => {}),
      now: Date.now,
      log: (line) => ctx.log.warn(line)
    })
    ctx.signal.addEventListener('abort', () => server?.stopAll(), { once: true })
  },
  deactivate() {
    server?.stopAll()
    server = null
  },
  async runCheck(input, ctx) {
    return runTrivyCheck(input, depsOf(ctx.settings, ctx.signal))
  },
  async onPanelMessage(message) {
    if (server === null) return { v: 1, ok: false, problem: 'not-running', detail: 'Trivy Security Scanner is not running' }
    return server.handle(message)
  }
}
