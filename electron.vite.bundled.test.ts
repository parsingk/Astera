// What the SBOM of the Host package is made from where no folder shows it (release checks design §5.8): the packages
// compiled into each of main's output files.
import { describe, it, expect } from 'vitest'
import { build } from 'vite'
import path from 'node:path'
import { buildEnforceHook, enforceHookModules, enforceHookPlugin } from './electron.vite.enforceHook'
import { bundledPackagesPlugin, packageOfModule } from './electron.vite.bundled'

const versions: Record<string, object> = {
  '/r/node_modules/zod/package.json': { name: 'zod', version: '4.6.7' },
  '/r/node_modules/@scope/a/package.json': { name: '@scope/a', version: '1.0.0' },
  '/r/node_modules/pi-acp/node_modules/zod/package.json': { name: 'zod', version: '3.25.76' }
}
const readJson = (p: string): object | null => versions[p.replace(/\\/g, '/')] ?? null

describe('packageOfModule', () => {
  it('names the package a module is of: a plain one, a scoped one, one nested in another', () => {
    expect(packageOfModule('/r/node_modules/zod/lib/index.mjs', readJson)).toBe('zod@4.6.7')
    expect(packageOfModule('/r/node_modules/@scope/a/dist/x.js?commonjs-proxy', readJson)).toBe('@scope/a@1.0.0')
    expect(packageOfModule('/r/node_modules/pi-acp/node_modules/zod/index.js', readJson)).toBe('zod@3.25.76')
    expect(packageOfModule('\\r\\node_modules\\zod\\index.js'.replace(/^\\r/, '/r'), readJson)).toBe('zod@4.6.7')
  })
  // Rollup's own names for a package's CommonJS halves start with a NUL and still carry the path
  it('reads through the names rollup gives a CommonJS module, and has none for a virtual one or a file of this repository', () => {
    expect(packageOfModule('\0/r/node_modules/zod/lib/index.js?commonjs-module', readJson)).toBe('zod@4.6.7')
    expect(packageOfModule('\0commonjsHelpers.js', readJson)).toBeNull()
    expect(packageOfModule('/r/src/cli/index.ts', readJson)).toBeNull()
  })
  it('a package whose version cannot be read is an error, not left out', () => {
    expect(() => packageOfModule('/r/node_modules/ghost/index.js', readJson)).toThrow(/ghost/)
  })
})

describe('bundledPackagesPlugin', () => {
  it('writes, for each output file, the packages compiled into it', async () => {
    const out = await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [bundledPackagesPlugin()],
      build: { write: false, ssr: path.join(__dirname, 'packages/client/src/protocol.ts'), rollupOptions: { output: { entryFileNames: 'cli.js' } } },
      ssr: { noExternal: true }
    })
    const files = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : []))
    const list = files.find((f) => f.fileName === 'bundled-packages.json')
    expect(list?.type).toBe('asset')
    expect(JSON.parse(String((list as { source: unknown }).source))).toEqual({ 'cli.js': [] })
  }, 60_000)
})

// Enforce's hook is built apart and reaches main as text, so main's own modules do not show the packages in it
describe('the enforce hook', () => {
  it('its packages are listed with the file that carries its text', async () => {
    await buildEnforceHook()
    const inHook = [...new Set(enforceHookModules().map((m) => packageOfModule(m)).filter((p) => p !== null))].sort()
    expect(inHook.length).toBeGreaterThan(0)
    const out = await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        enforceHookPlugin(),
        bundledPackagesPlugin(),
        { name: 'entry', resolveId: (id) => (id === 'an-entry' ? '\0an-entry' : null), load: (id) => (id === '\0an-entry' ? "import hook from 'virtual:astera-enforce-hook'\nexport default hook" : null) }
      ],
      build: { write: false, ssr: true, rollupOptions: { input: 'an-entry', output: { entryFileNames: 'host.js' } } },
      ssr: { noExternal: true }
    })
    const files = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : []))
    const list = files.find((f) => f.fileName === 'bundled-packages.json') as { source: unknown }
    expect(JSON.parse(String(list.source))).toEqual({ 'host.js': inHook })
  }, 60_000)
})
