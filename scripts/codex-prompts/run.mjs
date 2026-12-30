// See README.md: node scripts/codex-prompts/run.mjs
import { build } from 'esbuild' // it comes with Vite
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const HERE = import.meta.dirname
const outfile = join(HERE, '../../out/codex-prompts/drive.mjs')
await build({
  entryPoints: [join(HERE, 'drive.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['electron', 'node-pty', '*.node'], logLevel: 'error',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" },
  plugins: [{
    name: 'none',
    setup(b) {
      // What electron-vite makes while it builds the app: nothing here asks for it
      b.onResolve({ filter: /^virtual:/ }, (a) => ({ path: a.path, namespace: 'none' }))
      b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'export default ""' }))
    }
  }]
})
process.exit(spawnSync(process.execPath, [outfile], { stdio: 'inherit', windowsHide: true }).status ?? 1)
