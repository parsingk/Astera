// @ts-check
// The panel's own DOM-free scripts, run by the Host code (batch D design §2): how a Jira request's address, its JQL and
// its document text are built, so the Host code and the panel agree on them. The scripts are classic scripts that add
// themselves to `jira`; they run here in one vm context, in the order the page loads them, with the web APIs they use.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

/** The scripts the Host code runs, in the page's order (ui/index.html). */
export const UI_SCRIPTS = ['lib/jira.js']

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')

/** @typedef {{ normalizeSite: (s: unknown) => any, apiBase: (c: any) => string, goodProjectKey: (k: string) => boolean, quote: (v: string) => string, buildJql: (f: any) => string, classify: (status: number, headers: Record<string, string>, now: number) => { kind: string, waitMs?: number }, jqlDate: (ms: number, zone: string) => string, adfToText: (doc: unknown, max?: number) => string, textToAdf: (text: string) => object, transitionLabel: (x: { name: string, to?: string }) => string, knownZone: (zone: unknown) => boolean }} Jira */

/** @type {Jira | null} */
let loaded = null

/** The panel's modules, loaded once. @returns {Jira} */
export function loadUi() {
  if (loaded !== null) return loaded
  const context = vm.createContext({ URL, URLSearchParams, TextEncoder, TextDecoder, Intl })
  for (const file of UI_SCRIPTS) vm.runInContext(readFileSync(path.join(UI_DIR, file), 'utf8'), context, { filename: file })
  loaded = /** @type {Jira} */ (/** @type {{ jira: Jira }} */ (context).jira)
  return loaded
}
