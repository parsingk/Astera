// Enforce's hook as one file (enforce design §5): the main build (and vitest) serve `virtual:astera-enforce-hook`, the
// text of src/core/audit/hook/enforceMain.ts bundled with what it imports into one CommonJS file. The app and the Host
// write that text into the profile beside the Rules, the way the capture scripts are written, so a CLI's hook runs it with
// Astera's own node and no chunk of the app beside it. Bundled with vite's own build (a direct dependency), once per
// process.
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'vite'

const ID = 'virtual:astera-enforce-hook'
/** The hook's text as a module of whoever imports it. */
export const ENFORCE_HOOK_MODULE = `\0${ID}`
const RESOLVED = ENFORCE_HOOK_MODULE
const ENTRY = fileURLToPath(new URL('./src/core/audit/hook/enforceMain.ts', import.meta.url))

let built: Promise<string> | null = null
let modules: string[] = []

/** The files compiled into the hook, once it is built: a package among them does not show in
 *  main's own modules, so electron.vite.bundled.ts adds these to the file that carries the text. */
export const enforceHookModules = (): string[] => [...modules]

/** The bundled hook's text. */
export function buildEnforceHook(): Promise<string> {
  built ??= (async () => {
    const out = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        ssr: ENTRY,
        target: 'node18',
        minify: false,
        emptyOutDir: false,
        rollupOptions: { output: { format: 'cjs', entryFileNames: 'astera-enforce-hook.cjs', inlineDynamicImports: true } }
      },
      ssr: { noExternal: true }
    })
    const outputs = Array.isArray(out) ? out : [out]
    for (const o of outputs) {
      if (!('output' in o)) continue
      const chunk = o.output.find((c) => c.type === 'chunk' && c.isEntry)
      if (chunk && chunk.type === 'chunk') {
        modules = [...chunk.moduleIds]
        return chunk.code
      }
    }
    throw new Error('the enforce hook bundle has no entry chunk')
  })()
  return built
}

export function enforceHookPlugin(): Plugin {
  return {
    name: 'astera-enforce-hook',
    resolveId: (id) => (id === ID ? RESOLVED : null),
    load: async (id) => (id === RESOLVED ? `export default ${JSON.stringify(await buildEnforceHook())}` : null)
  }
}
