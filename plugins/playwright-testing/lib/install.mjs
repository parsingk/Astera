// @ts-check
// The browser install (PE-06): Playwright's own `install`, Chromium only, after the person has seen what its dry run
// says it would download and where. The dry run gives no size; the README gives the measured one.
import { stripAnsi } from './report.mjs'

/**
 * Each browser the dry run lists: a block's first line as its title, its `Install location:` as its folder.
 * @param {string} stdout
 * @returns {Array<{ title: string, folder: string }>}
 */
export function readDryRun(stdout) {
  /** @type {Array<{ title: string, folder: string }>} */
  const out = []
  for (const block of stripAnsi(stdout).split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim() !== '')
    if (lines.length === 0) continue
    const at = lines.map((l) => /^\s*Install location:\s*(.+?)\s*$/.exec(l)).find((m) => m !== null)
    if (at) out.push({ title: lines[0].trim(), folder: at[1] })
  }
  return out
}

/**
 * @param {string} cli the project's @playwright/test cli.js
 * @param {boolean} dryRun
 */
export const installArgs = (cli, dryRun) => [cli, 'install', ...(dryRun ? ['--dry-run'] : []), 'chromium']
