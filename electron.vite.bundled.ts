// Which packages each of main's output files holds, for the Host package's SBOM (release checks design §5.8). A
// devDependency is compiled into the file that uses it (externalizeDepsPlugin leaves only dependencies as requires), so no
// folder of the package shows it. Written as out/main/bundled-packages.json by every build; scripts/host-package-linux.mjs
// reads it, and neither the app nor the Host package ships it (electron-builder.yml `files`).
import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'
import { ENFORCE_HOOK_MODULE, enforceHookModules } from './electron.vite.enforceHook'

export const BUNDLED_PACKAGES = 'bundled-packages.json'

const readPackage = (p: string): object | null => {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as object
  } catch {
    return null
  }
}

/** `name@version` of the package a module id is of, or null for a file of this repository and for rollup's own helpers.
 *  Throws for a package whose package.json gives no version: the SBOM would be wrong without a word. */
export function packageOfModule(id: string, readJson: (p: string) => object | null = readPackage): string | null {
  // Rollup names a CommonJS module's halves `\0<path>?commonjs-…`
  const file = id.split('\0').join('').split('?')[0].replace(/\\/g, '/')
  const m = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(file)
  if (m === null) return null
  const json = readJson(`${m[1]}/package.json`) as { name?: unknown; version?: unknown } | null
  if (typeof json?.version !== 'string') throw new Error(`${m[2]} is compiled into the build and its package.json gives no version (${m[1]})`)
  return `${typeof json.name === 'string' ? json.name : m[2]}@${json.version}`
}

export function bundledPackagesPlugin(): Plugin {
  return {
    name: 'astera-bundled-packages',
    generateBundle(_options, bundle) {
      const files: Record<string, string[]> = {}
      for (const [name, o] of Object.entries(bundle))
        if (o.type === 'chunk') {
          // The hook's text holds a bundle of its own
          const modules = o.moduleIds.includes(ENFORCE_HOOK_MODULE) ? [...o.moduleIds, ...enforceHookModules()] : o.moduleIds
          files[name] = [...new Set(modules.map((id) => packageOfModule(id)).filter((p): p is string => p !== null))].sort()
        }
      this.emitFile({ type: 'asset', fileName: BUNDLED_PACKAGES, source: `${JSON.stringify(files, null, 2)}\n` })
    }
  }
}
