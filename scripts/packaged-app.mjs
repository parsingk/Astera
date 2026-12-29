#!/usr/bin/env node
// Whether a packaged app holds what it runs, and runs it: looked at after the packager is done, since what it leaves out is
// seen by no check before it. v1.4.16 to v1.5.11 left the Windows build with a Host runtime the app refused, and the Host
// ran from Astera.exe, which every update then had to end with its sessions.
//
// Run by the packaged app's own executable, as the installed `astera` is, so that its files are read from app.asar as the
// app reads them:
//
//   ELECTRON_RUN_AS_NODE=1 <the app's executable> scripts/packaged-app.mjs
//
// It looks for every program the build makes and, on Windows, every file the Host runtime lists. Then it starts a Host from
// that app, opens a terminal and asks the ACP adapter for its name, in a profile and a home of its own that are removed
// after. release.yml runs it on Windows and macOS, and linux-package.yml on the app its deb installs in a clean container.
// It imports nothing that is not Node's: a container is given this one file.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The programs `electron-vite build` makes for the main side (electron.vite.config.ts; the test reads both). */
export const ENTRIES = ['index.js', 'cli.js', 'host.js', 'plugin-host.js', 'sandbox-check.js', 'pi-acp.js']

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const nodeDirOf = (runtime) => `node-${runtime.node}-astera-host`

/** What a packaged app is missing, one line each. */
export function contentProblems({ resources, platform }) {
  const problems = ENTRIES.filter((e) => !existsSync(join(resources, 'app.asar', 'out', 'main', e))).map((e) => `app.asar has no out/main/${e}`)
  if (platform !== 'win32') return problems
  const shipped = join(resources, 'host-runtime')
  if (!existsSync(join(shipped, 'runtime.json'))) return [...problems, 'resources/host-runtime/runtime.json is missing: the Host would run from Astera.exe']
  const runtime = readJson(join(shipped, 'runtime.json'))
  const { version } = readJson(join(resources, 'app.asar', 'package.json'))
  if (runtime.app !== version) return [...problems, `the Host runtime is of version ${runtime.app}, not ${version}`]
  const listed = [...runtime.files.node, ...runtime.files.build.map((f) => `builds\\${version}\\${f}`)]
  if (runtime.files.node.length === 0 || runtime.files.build.length === 0) return [...problems, 'the Host runtime lists no files']
  const tree = join(shipped, nodeDirOf(runtime))
  return [...problems, ...listed.filter((f) => !existsSync(join(tree, ...f.split('\\')))).map((f) => `the Host runtime lists ${f}, which was not packaged`)]
}

/** Whether the Host runs from the program it should, or the sentence that says it does not. */
export function hostExeProblem({ exe, expected, platform }) {
  const same = platform === 'win32' ? exe.toLowerCase() === expected.toLowerCase() : exe === expected
  if (same) return null
  return `the Host runs from ${exe}, not ${expected}${platform === 'win32' ? ': the next update would have to end it' : ''}`
}

/** Runs a program until it ends, `enough(stdout)` is true, or `ms` is over. */
const execute = (exe, args, { env, input = '', enough = () => false, ms = 90_000 }) =>
  new Promise((done, failed) => {
    const child = spawn(exe, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), ms)
    child.stdout.on('data', (d) => {
      stdout += d
      if (enough(stdout)) child.kill()
    })
    child.stderr.on('data', (d) => (stderr += d))
    // A program that ended before it read its input is told by its exit, not by the broken pipe
    child.stdin.on('error', () => {})
    child.on('error', failed)
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr, said: `${stdout.slice(-800)}${stderr.slice(-800)}`.trim() })
    })
    if (input !== '') child.stdin.write(input)
    else child.stdin.end()
  })

const HELLO = 'astera-terminal'
/** Opens a terminal with the node-pty that lies beside `entry`, and prints what the shell in it said. */
const terminalCode = (entry) => `
const pty = require('node:module').createRequire(${JSON.stringify(entry)})('node-pty')
const [shell, args] = process.platform === 'win32' ? [process.env.SystemRoot + '\\\\System32\\\\cmd.exe', ['/d', '/c', 'echo ${HELLO}']] : ['/bin/sh', ['-c', 'echo ${HELLO}']]
const t = pty.spawn(shell, args, { cols: 80, rows: 24 })
t.onData((d) => process.stdout.write(d))
t.onExit(() => setTimeout(() => process.exit(0), 200))
`

/** What goes wrong when the app at hand is used, one line each. */
async function runProblems({ exe, resources, platform }) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'astera-packaged-')))
  const home = join(scratch, 'home')
  const profile = join(scratch, 'profile', 'astera')
  mkdirSync(home)
  // Nothing of the person's: a Host of its own, and a home without their agents or sign-ins
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTERA|CLAUDE|CODEX)/.test(k)))
  Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', ASTERA_PROFILE_DIR: profile, HOME: home })
  let hostExe = exe
  let entry = join(resources, 'app.asar', 'out', 'main', 'host.js')
  if (platform === 'win32') {
    Object.assign(env, { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: join(scratch, 'local') })
    // Where the app lays the runtime down on its first start; the command line only ever looks for it there
    const base = join(scratch, 'local', 'astera', 'host-runtime')
    const runtime = readJson(join(resources, 'host-runtime', 'runtime.json'))
    cpSync(join(resources, 'host-runtime'), base, { recursive: true })
    hostExe = join(base, nodeDirOf(runtime), 'astera-host.exe')
    entry = join(base, nodeDirOf(runtime), 'builds', runtime.app, 'host.js')
  }
  const astera = (...args) => execute(exe, [join(resources, 'app.asar', 'out', 'main', 'cli.js'), ...args], { env })
  const problems = []
  try {
    const started = await astera('host', 'start')
    // The command waits a few seconds; the first run of a program the size of node.exe can take a busy runner longer
    let up = started.code === 0
    for (let i = 0; !up && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      up = (await astera('host', 'status')).code === 0
    }
    if (up) {
      const wrong = hostExeProblem({ exe: readJson(join(profile, 'host', 'host.pid')).exe, expected: hostExe, platform })
      if (wrong) problems.push(wrong)
      const stopped = await astera('host', 'stop')
      if (stopped.code !== 0) problems.push(`the Host did not stop (exit ${stopped.code}): ${stopped.said}`)
    } else {
      // A Host that dies while it loads has written no log: run by hand it says what it lacks, first of all
      const log = join(profile, 'host', 'host.log')
      const why = existsSync(log) ? readFileSync(log, 'utf8').slice(-1500) : (await execute(hostExe, [entry], { env, ms: 5_000 })).stderr.slice(0, 1500)
      problems.push(`the Host did not start (exit ${started.code}): ${started.said}\n${why}`)
    }

    const terminal = await execute(hostExe, ['-e', terminalCode(entry)], { env, ms: 30_000 })
    if (!terminal.stdout.includes(HELLO)) problems.push(`no terminal opens (exit ${terminal.code}): ${terminal.said}`)

    const ask = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }
    const acp = await execute(hostExe, [entry.replace(/host\.js$/, 'pi-acp.js')], { env, input: `${JSON.stringify(ask)}\n`, enough: (s) => s.includes('\n'), ms: 30_000 })
    if (!/"agentInfo":\{"name":"pi-acp"/.test(acp.stdout)) problems.push(`the ACP adapter does not answer (exit ${acp.code}): ${acp.said}`)
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  }
  return problems
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const app = { exe: process.execPath, resources: process.resourcesPath, platform: process.platform }
  if (!app.resources || !existsSync(join(app.resources, 'app.asar'))) {
    console.error('usage: ELECTRON_RUN_AS_NODE=1 <the packaged app\'s executable> scripts/packaged-app.mjs')
    process.exit(2)
  }
  // Nothing is run from an app that lacks a part: what is missing says it better than how its start fails
  let problems = contentProblems(app)
  if (problems.length === 0) problems = await runProblems(app)
  for (const p of problems) console.error(p)
  if (problems.length === 0) console.log(`${app.exe}: every program is there, and its Host, a terminal and the ACP adapter work`)
  process.exit(problems.length === 0 ? 0 : 1)
}
