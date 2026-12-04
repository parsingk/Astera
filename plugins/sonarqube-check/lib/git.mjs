// @ts-check
// The branch a folder's git checkout is on, for a SonarQube edition that analyses branches.

import { spawn } from 'node:child_process'

/** How long git may take to name the branch. */
const GIT_TIMEOUT_MS = 10_000

/**
 * The branch checked out in `root`; null on a detached HEAD, outside a git checkout, or when git fails or is not there.
 * @param {string} root
 * @param {string} [gitPath]
 * @returns {Promise<string | null>}
 */
export function branchOf(root, gitPath = 'git') {
  return new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawn(gitPath, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, windowsHide: true, timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve(null)
      return
    }
    let out = ''
    child.stdout?.setEncoding('utf8').on('data', (/** @type {string} */ c) => (out += c))
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
      const name = out.trim()
      resolve(code === 0 && name !== '' && name !== 'HEAD' ? name : null)
    })
  })
}
