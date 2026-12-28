// A real language server and a real test run on a remote (remote verification design §6, RW-20). The unit tests play a
// scripted server and read a report from a fixture; here this build's Host runs in a profile of the test's own, fetches
// Astera's pinned TypeScript server with npm as a person's press of Install does, and runs this repository's vitest; and
// what it finds comes through a real Gateway to the client the app has, by project and by path within it. Gated on
// ASTERA_LSP_E2E=1 and Linux, so `npm test` collects and skips it; CI runs it after the build and fails unless both
// passed (.github/workflows/ci.yml, "Language server and test run on a remote (Linux)"). Locally, in a Linux clone:
// `npx electron-vite build`, then `ASTERA_LSP_E2E=1 npx vitest run src/main/remote/serverTools.e2e.test.ts`.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connectRuntime } from '../../core/remote/client'
import type { TestRunResult } from '../../core/tests/model'
import type { LspProblem, LspServerStatus } from '../../core/lsp/model'
import { controllerRegistry, runRuntimesCommand } from '../../cli/runtimes'
import { createRemoteRuntimes, type RemoteRuntimes } from './runtimes'

const gate = process.env.ASTERA_LSP_E2E === '1' && process.platform === 'linux'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const cliBundle = path.join(repo, 'out', 'main', 'cli.js')

/** Electron's binary when it is installed here, else this node: whichever node-pty was built for. */
const executable = (): string => {
  const req = createRequire(import.meta.url)
  try {
    if (!existsSync(path.join(path.dirname(req.resolve('electron')), 'path.txt'))) return process.execPath
    const e = req('electron') as unknown
    return typeof e === 'string' && existsSync(e) ? e : process.execPath
  } catch {
    return process.execPath
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

describe.runIf(gate)('a language server and a test run on a remote (RW-20)', () => {
  let tmp = ''
  let runtimes: RemoteRuntimes | undefined
  let runtimeId = ''
  let env: NodeJS.ProcessEnv = {}
  const exec = executable()

  /** The remote's own `astera`, as a person there runs it. */
  const there = (args: string[]): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      execFile(exec, [cliBundle, ...args, '--json'], { env, timeout: 90_000 }, (_e, stdout, stderr) => {
        try {
          const a = JSON.parse(stdout) as { ok: boolean; data: Record<string, unknown> }
          if (a.ok) return resolve(a.data)
        } catch {
          // said below
        }
        reject(new Error(`astera ${args.join(' ')}: ${stdout}${stderr}`))
      })
    })

  /** What the app asks of it. */
  const ask = async <T,>(cmd: string, args: Record<string, unknown>): Promise<T> => {
    const c = await runtimes!.client(runtimeId)
    if ('code' in c) throw new Error(`${c.code}: ${c.message}`)
    const r = await c.command(cmd, args)
    if (r.status >= 300) throw new Error(`${cmd}: ${r.status} ${JSON.stringify(r.body)}`)
    return r.body as T
  }

  const project = async (name: string, files: Record<string, string>): Promise<{ id: string; dir: string }> => {
    const dir = path.join(tmp, '작업 공간', name)
    for (const [rel, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
      await fs.writeFile(path.join(dir, rel), text)
    }
    const added = (await there(['projects', 'add', '--path', dir])) as { id?: string }
    if (typeof added.id !== 'string') throw new Error(`projects add: ${JSON.stringify(added)}`)
    return { id: added.id, dir }
  }

  beforeAll(async () => {
    if (!existsSync(cliBundle)) throw new Error(`${cliBundle} is missing: run npx electron-vite build first`)
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-tools-e2e-'))
    for (const d of ['home', 'laptop']) await fs.mkdir(path.join(tmp, d))
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ASTERA_|CLAUDE|CODEX_|ELECTRON_|VITEST)/.test(k)) env[k] = v
    env = { ...env, HOME: path.join(tmp, 'home'), ASTERA_PROFILE_DIR: path.join(tmp, 'remote'), ...(exec !== process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
    await there(['runtime', 'start', '--listen', '127.0.0.1', '--port', String(await freePort())])
    const { pairing } = (await there(['runtime', 'pair', '--full-control'])) as { pairing: string }
    const profileDir = path.join(tmp, 'laptop')
    const paired = await runRuntimesCommand('runtimes-add', { pair: pairing, name: 'box' }, {
      registry: () => controllerRegistry(profileDir),
      profileDir,
      connect: (o) => connectRuntime(o),
      hostname: () => 'laptop',
      now: () => new Date().toISOString(),
      version: '9.9.9',
      agent: false
    })
    runtimes = createRemoteRuntimes({ profileDir, version: '9.9.9' })
    const [one] = await runtimes.list()
    if (!one) throw new Error(`not paired: ${JSON.stringify(paired)}`)
    runtimeId = one.runtimeId
  }, 120_000)

  afterAll(async () => {
    runtimes?.close()
    if (tmp === '') return
    await there(['runtime', 'stop']).catch(() => {})
    await there(['host', 'stop']).catch(() => {})
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }, 60_000)

  it('Astera’s own TypeScript server finds the error of a file there, and says so by the project and the path', { timeout: 300_000 }, async () => {
    const p = await project('typed', {
      'tsconfig.json': '{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }\n',
      'src/값.ts': '// 첫 줄\nconst n: number = "x"\nexport default n\n'
    })
    await ask('lsp-install', { server: 'typescript' })
    await ask('lsp-settings-set', { typescript: { enabled: true } })
    expect(await ask('lsp-open', { files: [{ project: p.id, path: 'src/값.ts' }] })).toMatchObject({ accepted: 1, refused: [] })
    type Seen = { cursor: number; files: Array<{ project: string; path: string; problems: LspProblem[] }>; servers: LspServerStatus[] }
    let seen: Seen = { cursor: -1, files: [], servers: [] }
    const problems = (): LspProblem[] => seen.files.find((f) => f.project === p.id && f.path === 'src/값.ts')?.problems ?? []
    const end = Date.now() + 90_000
    while (problems().length === 0 && Date.now() < end) seen = await ask<Seen>('lsp-problems', { ...(seen.cursor >= 0 ? { cursor: seen.cursor } : {}), wait: 5_000 })
    expect(problems(), JSON.stringify(seen)).toEqual([
      expect.objectContaining({ line: 2, column: 7, severity: 'error', message: expect.stringContaining("Type 'string' is not assignable to type 'number'") })
    ])
  })

  it('a run of vitest there gives its tests one by one, with the line of the one that failed', { timeout: 180_000 }, async () => {
    const p = await project('tested', {
      'package.json': '{ "name": "tested", "private": true, "type": "module" }\n',
      'sum.test.js': "import { expect, it } from 'vitest'\nit('adds', () => expect(1 + 1).toBe(2))\nit('더한다', () => {\n  expect(1 + 1).toBe(3)\n})\n"
    })
    await fs.symlink(path.join(repo, 'node_modules'), path.join(p.dir, 'node_modules'))
    const { revision } = await ask<{ revision: string }>('run-configs-get', { root: p.id })
    const node = `${exec === process.execPath ? '' : 'ELECTRON_RUN_AS_NODE=1 '}'${exec}'`
    const config = {
      id: 'user:tests',
      name: 'tests',
      type: 'shell',
      command: `${node} node_modules/vitest/vitest.mjs run --reporter=json --outputFile=report.json`,
      testReport: { format: 'vitest-json', path: 'report.json' }
    }
    expect(await ask('run-configs-set', { root: p.id, revision, configs: [config] })).toMatchObject({ ok: true })
    await ask('consoles-start', { root: p.id, config: config.id, lang: 'en' })
    let result: TestRunResult | undefined
    const end = Date.now() + 90_000
    while (!result && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 500))
      result = (await ask<{ results: TestRunResult[] }>('tests-list', { root: p.id })).results[0]
    }
    expect(result).toMatchObject({ outcome: 'failed', configName: 'tests', cwd: p.dir, counts: { passed: 1, failed: 1 } })
    expect(result?.cases.map((c) => [c.file, c.name, c.status, c.failure?.file, c.failure?.line])).toEqual([
      ['sum.test.js', 'adds', 'passed', undefined, undefined],
      ['sum.test.js', '더한다', 'failed', 'sum.test.js', 4]
    ])
  })
})
