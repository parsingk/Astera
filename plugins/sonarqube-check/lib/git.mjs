// @ts-check
// The branch a folder's git checkout is on: the branch to ask a SonarQube edition that analyses branches about, and the
// one a note on Community edition names.

import { spawn } from 'node:child_process'

/** How long git may take to name the branch. */
const GIT_TIMEOUT_MS = 10_000

/**
 * The branch checked out in `root`, a branch with no commit yet included; null on a detached HEAD, outside a git
 * checkout, or when git fails or is not there. `symbolic-ref` names the branch HEAD points at as `refs/heads/<name>`,
 * where `rev-parse --abbrev-ref` answers `heads/main` when a tag is named `main` too.
 * @param {string} root
 * @param {string} [gitPath]
 * @returns {Promise<string | null>}
 */
export function branchOf(root, gitPath = 'git') {
  return new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child
    try {
      child = spawn(gitPath, ['symbolic-ref', '-q', 'HEAD'], { cwd: root, windowsHide: true, timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve(null)
      return
    }
    let out = ''
    child.stdout?.setEncoding('utf8').on('data', (/** @type {string} */ c) => (out += c))
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
      const ref = out.trim()
      resolve(code === 0 && ref.startsWith('refs/heads/') && ref.length > 'refs/heads/'.length ? ref.slice('refs/heads/'.length) : null)
    })
  })
}
