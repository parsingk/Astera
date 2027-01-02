// The macOS part of CI, run on a person's own Mac (scripts/mac-check/ci.mjs): it has to run what GitHub's CI runs on the
// other two systems, leave the person's own Astera and logins out of it, and say on GitHub what came of it and nothing of
// whose Mac it was. The run itself is played on Linux with a small repository in place of this one.
import { afterAll, describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { hostname, tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { CONTEXT, SUITE, cleanEnv, older, statusOf } from './ci.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')
const workflow = (name) => parse(read(`.github/workflows/${name}.yml`))
const systems = (job) => job.strategy?.matrix?.os ?? [job['runs-on']]
const macJobs = (name) => Object.entries(workflow(name).jobs).filter(([, j]) => systems(j).some((s) => /^macos/.test(s ?? ''))).map(([n]) => n)

const made = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))

describe('the macOS part of CI on a person’s own Mac', () => {
  it('GitHub keeps two macOS jobs: the release’s build, and the app on a remote when a run started by hand asks for it', () => {
    expect(macJobs('ci')).toEqual(['app-macos'])
    expect(workflow('ci').jobs['app-macos'].if).toBe('inputs.mac_app')
    expect(workflow('ci').on.workflow_dispatch.inputs.mac_app).toMatchObject({ type: 'boolean', default: false })
    expect(macJobs('plugin-compat')).toEqual([])
    expect(macJobs('release')).toEqual(['macos'])
  })

  it('runs every npm step that CI’s build job runs on every system, in its order', () => {
    const ci = workflow('ci').jobs.build.steps.filter((s) => !s.if && /^npm /.test(s.run ?? '')).map((s) => s.run)
    expect(ci.length).toBeGreaterThan(3)
    expect(SUITE.filter((s) => s.run).map((s) => s.run.join(' '))).toEqual(ci)
  })

  it('runs the same HTTP test as CI, and the agent workspace’s own on macOS', () => {
    const http = workflow('ci').jobs.build.steps.find((s) => s.env?.IT_FILE)
    const tests = SUITE.filter((s) => s.test)
    expect(tests.map((s) => s.test)).toEqual([http.env.IT_FILE, 'src/host/workspace/desktop.mac.e2e.test.ts'])
    expect(tests[0].only).toBe(http.env.IT_NAME)
    expect(tests[1].env).toEqual({ ASTERA_DESKTOP_E2E: '1' })
    for (const t of tests) expect(existsSync(path.join(root, t.test)), t.test).toBe(true)
  })

  it('leaves the session it was started from, and every token, out of what it runs', () => {
    const env = { PATH: '/bin', HOME: '/h', ASTERA_INFO: 'x', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: 'x', CODEX_HOME: 'x', ELECTRON_RUN_AS_NODE: '1', CI: 'true', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', NPM_TOKEN: 'x' }
    expect(cleanEnv(env)).toEqual({ PATH: '/bin', HOME: '/h' })
  })

  it('says what passed, what failed and what was not run, in what GitHub has room for', () => {
    const on = { macos: '26.7.3', arch: 'arm64', node: '24.22.2' }
    const ok = (name) => ({ name, state: 'passed' })
    expect(statusOf([ok('install'), ok('tests')], on)).toEqual({ state: 'success', context: CONTEXT, description: 'macOS 26.7.3 arm64, Node 24.22.2: all 2 passed' })
    expect(statusOf([ok('install'), { name: 'plugins on v1.6.0', state: 'not run' }], on)).toMatchObject({ state: 'success', description: 'macOS 26.7.3 arm64, Node 24.22.2: 1 passed; not run: plugins on v1.6.0' })
    const failed = statusOf([ok('install'), { name: 'tests', state: 'failed' }], on)
    expect(failed).toMatchObject({ state: 'failure', description: 'macOS 26.7.3 arm64, Node 24.22.2: failed: tests' })
    const long = statusOf(Array.from({ length: 30 }, (_, i) => ({ name: `step ${i}`, state: 'failed' })), on)
    expect(long.description.length).toBeLessThanOrEqual(140)
    expect(statusOf([], on).state).toBe('failure')
  })

  it('knows an older version from a newer one', () => {
    expect([older('1.5.12', '1.5.7'), older('1.5.12', '1.5.13'), older('1.6.0', '1.6.0'), older('1.9.9', '1.10.0')]).toEqual([false, true, false, true])
  })

  it.skipIf(process.platform === 'darwin')('does nothing on another system', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'mac-ci-'))
    made.push(home)
    const env = { ...process.env, HOME: home, USERPROFILE: home }
    delete env.ASTERA_MAC_CHECK_TEST_ONLY_NOT_A_MAC
    const r = spawnSync(process.execPath, [path.join(here, 'ci.mjs')], { encoding: 'utf8', env })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('macOS')
    expect(readdirSync(home)).toEqual([])
  })

  it('is what a session on a Mac is told to read, and its guide names the command and what stays on GitHub', () => {
    expect(read('CLAUDE.md')).toBe('@AGENTS.md\n')
    expect(read('AGENTS.md')).toContain('scripts/mac-check/ci.md')
    const guide = read('scripts/mac-check/ci.md')
    for (const named of ['node scripts/mac-check/ci.mjs', `\`${CONTEXT}\``, '`app-macos`', '~/astera-mac-ci']) expect(guide).toContain(named)
    for (const doc of ['docs/releasing.md', 'scripts/mac-check/README.md', '.github/CONTRIBUTING.md']) expect(read(doc), doc).toMatch(/mac-check\/ci\.md|`ci\.md`/)
  })
})

/** A repository with this one's shape and nothing of its size: every tool it calls is a few lines that write down that
 *  they were called. `broken` names an npm script that fails. */
function small(broken) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'mac-ci-')))
  made.push(home)
  const repo = path.join(home, 'repo')
  const put = (f, text) => {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true })
    writeFileSync(path.join(repo, f), text, { mode: 0o755 })
  }
  const said = path.join(home, 'said.txt')
  const say = (what) => `require('fs').appendFileSync(${JSON.stringify(said)}, ${what} + '\\n')`
  const script = (name) => (name === broken ? 'node -e "process.exit(1)"' : `node say.cjs ${name}`)
  put('say.cjs', say(`process.argv[2] + ' ' + (process.env.ASTERA_SESSION ?? '-') + ' ' + require('./package.json').version`))
  put('package.json', JSON.stringify({ name: 'small', version: '1.0.0', engines: { node: '>=20.0.0' }, scripts: { typecheck: script('typecheck'), test: script('test'), build: script('build') }, dependencies: { electron: 'file:tools/electron', vitest: 'file:tools/vitest' } }))
  put('tools/electron/package.json', '{"name":"electron","version":"1.0.0","main":"index.js"}')
  put('tools/electron/index.js', 'module.exports = process.execPath')
  put('tools/vitest/package.json', '{"name":"vitest","version":"1.0.0","bin":{"vitest":"bin.js"}}')
  put('tools/vitest/bin.js', `#!/usr/bin/env node\n${say(`'vitest ' + process.argv[3]`)}\nconst out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice(18)\nrequire('fs').writeFileSync(out, JSON.stringify({ numPassedTests: 1, numFailedTests: 0 }))`)
  put('out/main/cli.js', `const a = process.argv.slice(2)\n${say(`a.slice(0, 2).join(' ')`)}\nif (a[1] === 'pack') {\n  const at = require('fs').mkdtempSync(${JSON.stringify(home)} + '/pack-')\n  require('fs').cpSync(a[a.indexOf('--path') + 1], at + '/package', { recursive: true })\n  require('child_process').execFileSync('tar', ['-czf', a[a.indexOf('--out') + 1], '-C', at, 'package'])\n}`)
  put('scripts/plugin-smoke.mjs', `import { appendFileSync, existsSync, readFileSync } from 'node:fs'\nconst a = process.argv.slice(2)\nif (a[0] === '--plan') { console.log('min=1.1.0'); console.log('cells=' + JSON.stringify([{ astera: 'develop', plugins: '' }, { astera: 'v0.9.0', plugins: 'one' }, { astera: 'v1.1.0', plugins: 'one' }])) }\nelse appendFileSync(${JSON.stringify(said)}, 'smoke ' + JSON.parse(readFileSync('package.json', 'utf8')).version + ' ' + existsSync(a[a.indexOf('--packages') + 1] + '/one/package.json') + ' ' + existsSync(a[a.indexOf('--packages') + 1] + '/one.settings.json') + '\\n')`)
  put('plugins/one/package.json', '{"name":"one","version":"0.1.0"}')
  put('plugins/one/package-lock.json', '{"name":"one","version":"0.1.0","lockfileVersion":3,"packages":{"":{"name":"one","version":"0.1.0"}}}')
  put('plugins/one/test/smoke-settings.json', '{}')
  put('.gitignore', 'node_modules/\n')
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo, encoding: 'utf8' })
    expect(r.status, `git ${a.join(' ')}: ${r.stderr}`).toBe(0)
    return r.stdout.trim()
  }
  expect(spawnSync('npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], { cwd: repo }).status).toBe(0)
  git('init', '-q', '-b', 'develop')
  git('add', '-A')
  git('commit', '-qm', 'one')
  git('tag', 'v0.9.0')
  git('remote', 'add', 'origin', repo)
  const run = () => spawnSync(process.execPath, [path.join(here, 'ci.mjs')], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, ASTERA_SESSION: 'mine', ASTERA_MAC_CHECK_TEST_ONLY_NOT_A_MAC: '1' } })
  return { home, repo, git, run, said: () => readFileSync(said, 'utf8').trim().split('\n') }
}

describe.skipIf(process.platform === 'win32')('a run, on a small repository', () => {
  it('runs everything in a checkout of its own and says so, a second time too', { timeout: 120_000 }, () => {
    const s = small()
    for (const time of [1, 2]) {
      const r = s.run()
      expect(r.stdout + r.stderr, `run ${time}`).toContain('success')
      expect(r.status).toBe(0)
      // A release that is not there yet is told and never counted as passed
      expect(r.stdout).toContain('not run: plugins on v1.1.0')
    }
    const said = s.said()
    const once = ['typecheck - 1.0.0', 'test - 1.0.0', 'build - 1.0.0', 'vitest src/cli/cliHost.integration.test.ts', 'vitest src/host/workspace/desktop.mac.e2e.test.ts', 'plugins validate', 'plugins pack']
    // This commit as the version its plugins ask for, then the release they name, built the first time only
    const smoke = ['build - 1.1.0', 'smoke 1.1.0 true true']
    expect(said).toEqual([...once, ...smoke, 'build - 1.0.0', 'smoke 1.0.0 true true', ...once, ...smoke, 'smoke 1.0.0 true true'])
    expect(s.git('status', '--porcelain')).toBe('')
    expect(existsSync(path.join(s.repo, 'node_modules'))).toBe(false)
  })

  it('goes on past a failed test, stops at a failed build, and fails', { timeout: 120_000 }, () => {
    const test = small('test')
    const t = test.run()
    expect(t.status).toBe(1)
    expect(t.stdout).toContain('failed: tests')
    expect(test.said()).toContain('smoke 1.1.0 true true')
    const build = small('build')
    const b = build.run()
    expect(b.status).toBe(1)
    expect(b.stdout).toContain('failed: build')
    expect(build.said().some((l) => l.startsWith('smoke') || l.startsWith('vitest'))).toBe(false)
  })

  it('names nobody: not the Mac, not its user', { timeout: 120_000 }, () => {
    const line = small().run().stdout.split('\n').find((l) => l.includes('"state"'))
    expect(line).toBeDefined()
    for (const own of [hostname(), userInfo().username].filter((v) => v.length > 3)) expect(line).not.toContain(own)
  })
})
