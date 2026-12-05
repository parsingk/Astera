// Loads the panel's DOM-free modules (ui/lib/*.js) as the page loads them: classic scripts, in order, in one global
// scope, each adding itself to `httpClient`. A fresh vm context per call, so no test sees another's state.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function loadUi(files: string[], globals: Record<string, unknown> = {}): any {
  // The web APIs a page has and a bare vm context lacks: the modules use them as the browser gives them
  const context = vm.createContext({ URL, TextEncoder, TextDecoder, atob, btoa, ...globals })
  for (const file of files) vm.runInContext(readFileSync(path.join(ui, file), 'utf8'), context, { filename: file })
  return (context as { httpClient?: unknown }).httpClient
}
