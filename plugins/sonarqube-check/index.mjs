// @ts-check
// SonarQube Quality Gate: an Astera completion check that passes a Task when SonarQube's quality gate passes for the
// analysis of the Task's commit. The project's CI (or the person) runs the scanner on the pushed commit; this check
// waits for that analysis and reads its gate, read-only, reaching only the server URL the person set.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the provider
// `defineCompletionCheckProvider` would have returned.

import { readFile } from 'node:fs/promises'
import { runSonarCheck } from './lib/check.mjs'
import { branchOf } from './lib/git.mjs'

/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckProvider} CompletionCheckProvider */

/** @type {CompletionCheckProvider} */
export default {
  async runCheck(input, ctx) {
    return runSonarCheck(input, {
      settings: ctx.settings,
      fetch,
      readFile: (p) => readFile(p, 'utf8'),
      branchOf: (root) => branchOf(root),
      now: Date.now,
      signal: ctx.signal
    })
  }
}
