// Starts the made-up computers (stage.ts) and tells them what to do.
//   node stage/index.mjs up [<folder>]          they run until told `end`, and find their phones again in the same folder
//   node stage/index.mjs <command> [key=value …]
import { build } from 'esbuild' // it comes with Vite, in the repository's own node_modules
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = 47_940
const HERE = import.meta.dirname

export const say = async (command, q = {}, port = PORT) => (await fetch(`http://127.0.0.1:${port}/${command}?${new URLSearchParams(q)}`)).json()

/** `folder` holds all they keep. */
export async function start(folder, port = PORT) {
  const outfile = join(HERE, '../../../out/stage/stage.mjs')
  await build({
    entryPoints: [join(HERE, 'stage.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['electron', 'node-pty', '*.node'], logLevel: 'error',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" },
    plugins: [{
      name: 'stage',
      setup(b) {
        b.onResolve({ filter: /^vitest$/ }, () => ({ path: join(HERE, 'vitest.ts') }))
        // What electron-vite makes while it builds the app: nothing here asks for it
        b.onResolve({ filter: /^virtual:/ }, (a) => ({ path: a.path, namespace: 'none' }))
        b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'export default ""' }))
      }
    }]
  })
  const child = spawn(process.execPath, [outfile, folder, String(port), join(HERE, 'media')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  const ended = new Promise((r) => child.once('exit', r))
  await new Promise((ready, fail) => {
    child.stdout.on('data', (d) => String(d).includes('ready') && ready())
    void ended.then((code) => fail(new Error(`the made-up computers did not start: ${code}`)))
  })
  return { say: (command, q) => say(command, q, port), ended, end: () => say('end', {}, port).then(() => ended) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'up') {
    const { ended } = await start(rest[0] ?? join(tmpdir(), 'astera-stage'))
    console.log('ready')
    await ended
  } else {
    console.log(JSON.stringify(await say(command, Object.fromEntries(rest.map((a) => a.split(/=(.*)/s).slice(0, 2))))))
  }
}
