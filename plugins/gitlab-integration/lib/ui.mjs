// @ts-check
// The panel's own DOM-free scripts, run by the Host code (batch C design §2): how a GitLab request is built, what a
// connection and a watch are, so the Host code and the panel agree on both. The scripts are classic scripts that add
// themselves to `gitlab`; they run here in one vm context, in the order the page loads them, with the web APIs they use.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

/** The scripts the Host code runs, in the page's order (ui/index.html). */
export const UI_SCRIPTS = ['lib/gitlab.js']

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')

/** @typedef {{ api: any }} Ui */

/** @type {Ui | null} */
let loaded = null

/** The panel's modules, loaded once. @returns {Ui} */
export function loadUi() {
  if (loaded !== null) return loaded
  const context = vm.createContext({ URL, URLSearchParams, TextEncoder, TextDecoder })
  for (const file of UI_SCRIPTS) vm.runInContext(readFileSync(path.join(UI_DIR, file), 'utf8'), context, { filename: file })
  loaded = /** @type {Ui} */ (/** @type {{ gitlab: Ui }} */ (context).gitlab)
  return loaded
}
