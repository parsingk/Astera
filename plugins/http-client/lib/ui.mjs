// @ts-check
// The panel's own DOM-free scripts, run by the Host code (HTTP Client agent tools design §2): composing a request,
// masking credentials and the storage keys of a project are the panel's, so an agent's request is composed and masked
// exactly as the person's is, and finds the collections and environments where the panel keeps them. The scripts are
// classic scripts that add themselves to `httpClient`; they run here in one vm context, in the order the page loads them,
// with the web APIs they use.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

/** The scripts the Host code runs, in the page's order (ui/index.html). */
export const UI_SCRIPTS = ['lib/request.js', 'lib/mask.js', 'lib/store.js']

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')

/** @typedef {{ request: any, mask: any, store: any }} Ui */

/** @type {Ui | null} */
let loaded = null

/** The panel's request, mask and store modules, loaded once. @returns {Ui} */
export function loadUi() {
  if (loaded !== null) return loaded
  const context = vm.createContext({ URL, TextEncoder, TextDecoder, atob, btoa })
  for (const file of UI_SCRIPTS) vm.runInContext(readFileSync(path.join(UI_DIR, file), 'utf8'), context, { filename: file })
  loaded = /** @type {Ui} */ (/** @type {{ httpClient: Ui }} */ (context).httpClient)
  return loaded
}
