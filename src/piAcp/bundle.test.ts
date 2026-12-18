import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { build } from 'vite'
import { parse } from 'yaml'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pi-acp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

/** A Pi that writes down how it was started (not how its version was asked for), then answers every question of its RPC mode
 *  with the state of a new session. */
const FAKE_PI = (out: string): string => `
if (process.argv.includes('--version')) { console.log('1.10.0'); process.exit(0) }
require('fs').writeFileSync(${JSON.stringify(`${out}.pid`)}, String(process.pid))
require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(2), node: process.env.ELECTRON_RUN_AS_NODE ?? null, bash: process.env.ASTERA_PI_BASH ?? null, path: process.env.PATH.split(';')[0] }))
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const q = JSON.parse(l)
  console.log(JSON.stringify({ type: 'response', id: q.id, command: q.type, success: true, data: { sessionId: 's1', sessionFile: ${JSON.stringify(out + '.jsonl')}, thinkingLevel: 'off', levels: ['off'], model: { id: 'm', provider: 'p', name: 'm' }, models: [{ id: 'm', provider: 'p', name: 'm' }], commands: [] } }))
})`

/** Resolves once the process whose id `file` holds has ended, at most 10 s on; at once when it never started. */
async function endOf(file: string): Promise<void> {
  if (!existsSync(file)) return
  const pid = Number(readFileSync(file, 'utf8'))
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe('the program a chat with Pi runs', () => {
  it('starts Pi with the arguments Astera gives it and its Git Bash first on the PATH, without the word that makes Electron node, and says nothing before it is asked', async () => {
    await build({ root, configFile: false, logLevel: 'silent', build: { ssr: 'src/piAcp/index.ts', outDir: dir, emptyOutDir: false, rollupOptions: { output: { format: 'cjs', entryFileNames: 'pi-acp.cjs' } } }, ssr: { noExternal: true } })
    const seen = path.join(dir, 'seen.json')
    const script = path.join(dir, 'pi.cjs')
    writeFileSync(script, FAKE_PI(seen))
    const win = process.platform === 'win32'
    const pi = path.join(dir, win ? 'pi.cmd' : 'pi')
    writeFileSync(pi, win ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
    const child = spawn(process.execPath, [path.join(dir, 'pi-acp.cjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PI_ACP_PI_COMMAND: pi, ASTERA_PI_ARGS: JSON.stringify(['-e', 'C:/a b/ask.js']), ASTERA_PI_BASH: 'C:\\a b\\Git\\bin', PI_SKIP_VERSION_CHECK: '1', PI_CODING_AGENT_DIR: dir, HOME: dir, USERPROFILE: dir },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    })
    try {
      let out = ''
      const answer = (id: number): Promise<{ result?: unknown; error?: unknown }> =>
        new Promise((resolve) => {
          const look = (): void => {
            for (const l of out.split('\n')) if (l.includes(`"id":${id}`)) return resolve(JSON.parse(l) as { result?: unknown })
            child.stdout.once('data', look)
          }
          look()
        })
      child.stdout.on('data', (d) => (out += String(d)))
      const send = (id: number, method: string, params: unknown): boolean => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
      expect((await answer(1)).result).toMatchObject({ protocolVersion: 1, agentInfo: { name: 'pi-acp', version: '0.0.36' } })
      send(2, 'session/new', { cwd: dir, mcpServers: [] })
      // The adapter would list Pi's version and the files it read here, and send the same as the agent's first message
      expect((await answer(2)).result).toMatchObject({ sessionId: 's1', _meta: { piAcp: { startupInfo: null } } })
      expect(JSON.parse(readFileSync(seen, 'utf8'))).toEqual({ args: ['--mode', 'rpc', '--no-themes', '-e', 'C:/a b/ask.js'], node: null, bash: null, path: 'C:\\a b\\Git\\bin' })
    } finally {
      child.kill()
      // Pi works in `dir`, which Windows does not remove while it runs (CI, EBUSY): it ends once the adapter it answered is gone
      await endOf(`${seen}.pid`)
    }
  }, 60_000)

  it('is built beside the main bundle, at exactly the version it was measured and patched at', () => {
    expect(read('electron.vite.config.ts')).toContain("'pi-acp': 'src/piAcp/index.ts'")
    expect((JSON.parse(read('package.json')) as { devDependencies: Record<string, string> }).devDependencies['pi-acp']).toBe('0.0.36')
    expect(read('patches/pi-acp+0.0.36.patch')).toContain('ASTERA_PI_ARGS')
  })

  it('is what the app and the Host are told to run, from beside their own bundles', () => {
    expect(read('src/host/index.ts')).toContain("usePiAdapter({ script: path.join(__dirname, 'pi-acp.js'), dir: profilePaths(profileDir).agentTerminals, gitBash: defaultSpawnChecks((m) => log.write(m)).gitBash })")
    expect(read('src/main/index.ts')).toContain("piAcp: path.join(__dirname, 'pi-acp.js')")
    expect(read('src/main/core.ts')).toContain('usePiAdapter({ script: paths.piAcp, dir: profilePaths(userDataDir).agentTerminals, gitBash: defaultSpawnChecks(sessionsLog).gitBash })')
  })

  it('ships with the licences of what is in it', () => {
    const { extraResources } = parse(read('electron-builder.yml')) as { extraResources: Array<string | { from: string; to: string }> }
    const shipped = extraResources.flatMap((r) => (typeof r === 'string' ? [] : [r.from]))
    for (const p of ['pi-acp', '@agentclientprotocol/sdk', 'cross-spawn', 'zod']) expect(shipped, p).toContain(`node_modules/${p}/LICENSE`)
  })
})
