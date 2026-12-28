#!/usr/bin/env node
// The macOS part of CI, on a person's own Mac (scripts/mac-check/ci.md, in Korean). GitHub has too few Macs: a job waited
// longer for one than it ran, or was never given one. ci.yml and plugin-compat.yml run on Windows and Linux; this runs the
// same on macOS and leaves the result on the commit, as the status `mac check`.
//
//   node scripts/mac-check/ci.mjs [<commit>]      the commit is develop's on GitHub when none is named
//
// What it writes: ~/astera-mac-ci (a checkout of its own, the Astera releases the plugins name, the logs), npm's cache,
// and that one status, with the gh login of whoever runs it. The tests use profiles and temporary folders of their own.
// The app on a remote (scripts/app-check/flow.mjs) is not run: it changes ~/.ssh/config and Astera's profile and opens the
// app on the screen, so it stays on a computer that is thrown away (`app-macos`, ci.yml).
//
// ASTERA_MAC_CHECK_TEST_ONLY_NOT_A_MAC=1 is for ci.test.mjs, which plays a run on Linux: no Mac is asked for, and nothing
// is sent to GitHub. A person never sets it.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = 'parsingk/Astera'
export const CONTEXT = 'mac check'

/** What ci.yml's build job runs on every system, in its order, then what it ran on macOS alone. Nothing after a step that
 *  `stops` could run without it. */
export const SUITE = [
  { name: 'install', run: ['npm', 'ci'], stops: true },
  { name: 'typecheck', run: ['npm', 'run', 'typecheck'] },
  { name: 'tests', run: ['npm', 'test'] },
  { name: 'build', run: ['npm', 'run', 'build'], stops: true },
  { name: 'MCP over HTTP', test: 'src/cli/cliHost.integration.test.ts', only: 'over HTTP: the Host runs the entrance' },
  { name: 'agent workspace', test: 'src/host/workspace/desktop.mac.e2e.test.ts', env: { ASTERA_DESKTOP_E2E: '1' } }
]

/** An environment without the session this was started from, and without a token: the tests run what they are given. */
export const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(ASTERA_|CLAUDE|CODEX|ELECTRON_|(GH|GITHUB|NPM)_TOKEN$|CI$)/.test(k)))

export function older(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) < 0
}

/** The status GitHub shows on the commit. It is public: the system and its version, never the Mac's name or its user's. */
export function statusOf(results, { macos, arch, node }) {
  const names = (state) => results.filter((r) => r.state === state).map((r) => r.name)
  const [passed, failed, not] = ['passed', 'failed', 'not run'].map(names)
  const good = failed.length === 0 && passed.length > 0
  const said = good ? (not.length ? `${passed.length} passed; not run: ${not.join(', ')}` : `all ${passed.length} passed`) : `failed: ${failed.join(', ') || 'nothing ran'}`
  const description = `macOS ${macos} ${arch}, Node ${node}: ${said}`
  return { state: good ? 'success' : 'failure', context: CONTEXT, description: description.length > 140 ? `${description.slice(0, 139)}…` : description }
}

function refuse(why) {
  console.error(`ci.mjs: ${why}`)
  process.exit(2)
}
/** A command's output, or null when it failed. */
function ask(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

async function main([named]) {
  const trial = process.env.ASTERA_MAC_CHECK_TEST_ONLY_NOT_A_MAC === '1'
  if (process.platform !== 'darwin' && !trial) refuse(`이 명령은 macOS 전용입니다 (이 컴퓨터: ${process.platform}). 아무것도 하지 않았습니다.`)
  const repo = ask('git', ['rev-parse', '--show-toplevel'], dirname(fileURLToPath(import.meta.url)))
  const from = trial ? process.cwd() : repo
  const floor = /\d+\.\d+\.\d+/.exec(JSON.parse(readFileSync(join(from, 'package.json'), 'utf8')).engines.node)[0]
  if (older(process.versions.node, floor)) refuse(`Node ${floor} 이상이 필요합니다 (지금 ${process.versions.node}).`)
  if (!trial && ask('xcode-select', ['-p']) === null) refuse('Xcode Command Line Tools 가 없습니다: xcode-select --install')
  if (!trial && ask('gh', ['auth', 'status']) === null) refuse('gh 가 없거나 로그인되어 있지 않습니다. 결과를 커밋에 남기려면 필요합니다: gh auth login')

  if (ask('git', ['fetch', '--quiet', 'origin'], from) === null) refuse('origin 을 받지 못했습니다. 인터넷 연결을 확인하세요.')
  const sha = ask('git', ['rev-parse', '--verify', '--quiet', `${named ?? 'origin/develop'}^{commit}`], from)
  if (!sha) refuse(`그런 커밋이 없습니다: ${named}`)
  if (!trial && ask('gh', ['api', `repos/${REPO}/commits/${sha}`, '--jq', '.sha']) !== sha) refuse(`${sha.slice(0, 9)} 이 GitHub 에 없습니다. 먼저 push 하세요.`)

  const at = join(homedir(), 'astera-mac-ci')
  const logs = join(at, 'logs', sha.slice(0, 9))
  const checkout = join(at, 'checkout')
  const packages = join(at, 'packages')
  for (const d of [logs, packages]) rmSync(d, { recursive: true, force: true })
  for (const d of [logs, packages]) mkdirSync(d, { recursive: true })
  console.log(`커밋 ${sha.slice(0, 9)}: ${ask('git', ['log', '-1', '--format=%s', sha], from)}\n기록 ${logs}\n`)
  if (!trial) spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref() // awake until this ends

  const env = cleanEnv(process.env)
  let log = ''
  /** Runs a command into the step's log, and throws when it fails. */
  const run = (command, args, { cwd = checkout, more = {} } = {}) =>
    new Promise((resolve, reject) => {
      const to = openSync(log, 'a')
      const child = spawn(command, args, { cwd, env: { ...env, ...more }, stdio: ['ignore', to, to] })
      child.on('error', reject)
      child.on('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')}: ${signal ?? `exit ${code}`}`))))
      child.on('close', () => closeSync(to))
    })
  const results = []
  /** One line of the result. `work` returns 'not run' for what could not be tried. */
  const step = async (name, work) => {
    log = join(logs, `${String(results.length + 1).padStart(2, '0')}-${name.replace(/[^\w.]+/g, '-')}.log`)
    const began = Date.now()
    let state
    let why = ''
    try {
      state = (await work()) ?? 'passed'
    } catch (e) {
      state = 'failed'
      why = `\n      ${e.message}\n      ${log}`
    }
    results.push({ name, state })
    console.log(`${{ passed: 'PASS', failed: 'FAIL', 'not run': 'SKIP' }[state]}  ${name.padEnd(22)} ${Math.round((Date.now() - began) / 1000)}초${why}`)
    return state !== 'failed'
  }
  /** A checkout of its own at `commit`: made the first time, and brought there again after that. */
  const bring = async (dir, commit) => {
    if (existsSync(dir)) {
      await run('git', ['checkout', '--quiet', '--detach', '--force', commit], { cwd: dir })
      await run('git', ['clean', '-fdq'], { cwd: dir })
    } else {
      await run('git', ['worktree', 'prune'], { cwd: from })
      await run('git', ['worktree', 'add', '--quiet', '--detach', dir, commit], { cwd: from })
    }
  }
  /** Runs a file with an Astera checkout's Electron as Node, as its command line is run. */
  const asNode = (dir, args) => run(createRequire(join(dir, 'package.json'))('electron'), args, { cwd: dir, more: { ELECTRON_RUN_AS_NODE: '1' } })

  const suite = async () => {
    if (!(await step('checkout', () => bring(checkout, sha)))) return
    for (const s of SUITE) {
      const went = await step(s.name, async () => {
        if (s.run) return run(s.run[0], s.run.slice(1))
        // A test that skipped itself is not a pass: vitest's own report must count one
        const report = join(logs, `${s.name.replace(/\W+/g, '-')}.json`)
        await run('npx', ['vitest', 'run', s.test, ...(s.only ? ['-t', s.only] : []), '--reporter=default', '--reporter=json', `--outputFile.json=${report}`], { more: s.env })
        const r = JSON.parse(readFileSync(report, 'utf8'))
        if (r.numPassedTests !== 1 || r.numFailedTests !== 0) throw new Error(`one test was to pass: ${r.numPassedTests} passed, ${r.numFailedTests} failed`)
      })
      if (!went && s.stops) return
    }

    // The official plugins, as plugin-compat.yml packs them and tries them on two Asteras
    const cli = join(checkout, 'out', 'main', 'cli.js')
    const packed = await step('plugins', async () => {
      for (const name of readdirSync(join(checkout, 'plugins'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
        const dir = join(checkout, 'plugins', name)
        await run('npm', ['ci', '--ignore-scripts'], { cwd: dir })
        await run('npm', ['run', '--if-present', 'build'], { cwd: dir })
        await asNode(checkout, [cli, 'plugins', 'validate', '--path', dir])
        await asNode(checkout, [cli, 'plugins', 'pack', '--path', dir, '--out', join(packages, `${name}.tgz`)])
        mkdirSync(join(packages, name))
        await run('tar', ['-xzf', join(packages, `${name}.tgz`), '-C', join(packages, name), '--strip-components=1'])
        for (const kind of ['fixtures', 'settings']) {
          const file = join(dir, 'test', `smoke-${kind}.json`)
          if (existsSync(file)) cpSync(file, join(packages, `${name}.${kind}.json`))
        }
      }
    })
    if (!packed) return
    const smoke = join(checkout, 'scripts', 'plugin-smoke.mjs')
    const plan = Object.fromEntries((ask(process.execPath, [smoke, '--plan'], checkout) ?? '').split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    if (!plan.cells) return void (await step('plugins, which Asteras', () => Promise.reject(new Error('plugin-smoke.mjs --plan said nothing'))))
    const tried = (dir, plugins) => asNode(dir, [smoke, '--cli', join(dir, 'out', 'main', 'cli.js'), '--packages', packages, ...(plugins ? ['--plugins', plugins] : [])])
    for (const { astera, plugins } of JSON.parse(plan.cells)) {
      await step(`plugins on ${astera}`, async () => {
        if (astera === 'develop') {
          // A plugin may ask for the next release, which is this commit: only the version differs
          if (older(JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')).version, plan.min)) {
            await run('npm', ['version', plan.min, '--no-git-tag-version'])
            await run('npm', ['run', 'build'])
          }
          return tried(checkout, plugins)
        }
        // Exit 2 is no such tag, a release that is not there yet; anything else is a question that was not answered
        const there = spawnSync('git', ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${astera}`], { cwd: from }).status
        if (there === 2) return 'not run'
        if (there !== 0) throw new Error(`could not ask whether ${astera} is released (git ls-remote: ${there})`)
        // A release does not change: installed and built once
        const dir = join(at, astera)
        const built = join(dir, 'node_modules', '.astera-mac-ci')
        if (!existsSync(built)) {
          await run('git', ['fetch', '--quiet', 'origin', `refs/tags/${astera}:refs/tags/${astera}`], { cwd: from })
          await bring(dir, astera)
          await run('npm', ['ci'], { cwd: dir })
          await run('npm', ['run', 'build'], { cwd: dir })
          mkdirSync(built)
        }
        return tried(dir, plugins)
      })
    }
  }
  await suite()

  const status = statusOf(results, { macos: trial ? '0' : ask('sw_vers', ['-productVersion']), arch: process.arch, node: process.versions.node })
  console.log(`\n${status.state}: ${status.description}`)
  if (trial) console.log(JSON.stringify(status))
  else if (ask('gh', ['api', '-X', 'POST', `repos/${REPO}/statuses/${sha}`, ...Object.entries(status).flatMap(([k, v]) => ['-f', `${k}=${v}`])]) === null) {
    console.error(`결과를 커밋에 남기지 못했습니다. gh auth status 로 로그인을 확인하세요.`)
    process.exit(1)
  } else console.log(`커밋에 남겼습니다: https://github.com/${REPO}/commit/${sha}`)
  process.exit(status.state === 'success' ? 0 : 1)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main(process.argv.slice(2))
