// What a packaged app holds, looked at after the packager is done with it: v1.4.16 to v1.5.11 left the Windows build with a
// Host runtime the app refused, and every check before the packaging was green.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { ENTRIES, contentProblems, hostExeProblem } from './packaged-app.mjs'
import { removeFixture } from '../src/core/testFixtures'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const made = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})

const put = (dir, names) => {
  for (const n of names) {
    const f = path.join(dir, ...n.split(/[\\/]/))
    mkdirSync(path.dirname(f), { recursive: true })
    writeFileSync(f, n)
  }
}

const NODE_FILES = ['astera-host.exe', 'node_modules\\node-pty\\package.json']
const BUILD_FILES = ['host.js', 'pi-acp.js', 'chunks\\a.js']
const NODE_DIR = 'node-24.0.0-astera-host'

/** The resources folder electron-builder leaves, of version 9.9.9. Its app.asar is a plain folder here: the check runs on
 *  the app's own executable, whose fs reads the archive as one. */
function app({ entries = ENTRIES, runtime = { node: '24.0.0', app: '9.9.9', files: { node: NODE_FILES, build: BUILD_FILES } } } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-packaged-'))
  made.push(dir)
  const resources = path.join(dir, 'resources')
  put(resources, ['app.asar/package.json', ...entries.map((e) => `app.asar/out/main/${e}`)])
  writeFileSync(path.join(resources, 'app.asar', 'package.json'), JSON.stringify({ version: '9.9.9' }))
  const shipped = path.join(resources, 'host-runtime')
  if (runtime) {
    put(path.join(shipped, NODE_DIR), [...NODE_FILES, ...BUILD_FILES.map((f) => `builds/9.9.9/${f}`)])
    writeFileSync(path.join(shipped, 'runtime.json'), JSON.stringify(runtime))
  }
  return { resources, shipped }
}
const problems = (resources, platform = 'win32') => contentProblems({ resources, platform })

describe('what a packaged app holds', () => {
  it('has nothing to say about a whole one', () => {
    const { resources } = app()
    expect(problems(resources)).toEqual([])
  })

  it('names every program the app lost, the ACP adapter among them', () => {
    const { resources } = app({ entries: ENTRIES.filter((e) => e !== 'pi-acp.js' && e !== 'host.js') })
    expect(problems(resources)).toEqual(['app.asar has no out/main/host.js', 'app.asar has no out/main/pi-acp.js'])
  })

  it('says a Windows app has no Host runtime, and asks for none elsewhere', () => {
    const { resources } = app({ runtime: null })
    expect(problems(resources)).toEqual(['resources/host-runtime/runtime.json is missing: the Host would run from Astera.exe'])
    expect(problems(resources, 'darwin')).toEqual([])
    expect(problems(resources, 'linux')).toEqual([])
  })

  it('names a file the runtime lists and the packager left out: the app would refuse the whole runtime', () => {
    const { resources, shipped } = app({
      runtime: { node: '24.0.0', app: '9.9.9', files: { node: [...NODE_FILES, 'node_modules\\undici\\.gitkeep'], build: BUILD_FILES } }
    })
    rmSync(path.join(shipped, NODE_DIR, 'builds', '9.9.9', 'pi-acp.js'))
    expect(problems(resources)).toEqual([
      'the Host runtime lists node_modules\\undici\\.gitkeep, which was not packaged',
      'the Host runtime lists builds\\9.9.9\\pi-acp.js, which was not packaged'
    ])
  })

  it('does not take a runtime that lists nothing, or one of another version, for a whole one', () => {
    const none = app({ runtime: { node: '24.0.0', app: '9.9.9', files: { node: [], build: [] } } })
    expect(problems(none.resources)).toEqual(['the Host runtime lists no files'])
    const other = app({ runtime: { node: '24.0.0', app: '9.9.8', files: { node: NODE_FILES, build: BUILD_FILES } } })
    expect(problems(other.resources)).toEqual(['the Host runtime is of version 9.9.8, not 9.9.9'])
  })

  it('looks for every entry the build makes', () => {
    const config = readFileSync(path.join(root, 'electron.vite.config.ts'), 'utf8')
    const input = /input: \{([\s\S]*?)\n\s*\}/.exec(config)?.[1] ?? ''
    const built = [...input.matchAll(/^\s*'?([\w-]+)'?: '(?:src\/[^']+)'/gm)].map((m) => `${m[1]}.js`)
    expect(built.length).toBeGreaterThan(3)
    expect([...ENTRIES].sort()).toEqual(built.sort())
  })
})

describe('what the Host runs from', () => {
  it('is its own program on Windows, whatever the letters of the path', () => {
    expect(hostExeProblem({ exe: 'C:\\T\\HOST\\astera-host.exe', expected: 'c:\\t\\host\\astera-host.exe', platform: 'win32' })).toBeNull()
    expect(hostExeProblem({ exe: 'C:\\app\\Astera.exe', expected: 'C:\\t\\astera-host.exe', platform: 'win32' })).toBe(
      'the Host runs from C:\\app\\Astera.exe, not C:\\t\\astera-host.exe: the next update would have to end it'
    )
  })
  it('is the app elsewhere, where an update replaces a running program', () => {
    expect(hostExeProblem({ exe: '/A/astera', expected: '/A/astera', platform: 'linux' })).toBeNull()
    expect(hostExeProblem({ exe: '/usr/bin/node', expected: '/A/astera', platform: 'linux' })).toBe('the Host runs from /usr/bin/node, not /A/astera')
  })
})

describe('where the packaged app is checked', () => {
  const read = (file) => readFileSync(path.join(root, '.github/workflows', file), 'utf8')
  const at = (list, what) => list.findIndex((s) => what.test(`${s.name ?? ''}\n${s.run ?? ''}`))
  const RUN = /ELECTRON_RUN_AS_NODE=1 .*scripts\/packaged-app\.mjs/

  it.each([
    ['windows', /^Build installer/],
    ['macos', /^Verify ad-hoc signature/]
  ])('release.yml, %s: once the app is packaged and signed, before its files go up, with no way past it', (job, packaged) => {
    const list = parse(read('release.yml')).jobs[job].steps
    const check = at(list, RUN)
    expect(at(list, packaged)).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(at(list, packaged))
    expect(check).toBeLessThan(at(list, /^Upload release assets/))
    expect(list[check].if).toBeUndefined()
    // PowerShell does not wait for a program of the window kind, which Astera.exe is, nor reads its exit code
    if (job === 'windows') expect(list[check].shell).toBe('bash')
  })

  it('linux-package.yml: on the app its deb installed, in the clean containers', () => {
    const { steps } = parse(read('linux-package.yml')).jobs.verify
    const step = steps[at(steps, /ELECTRON_RUN_AS_NODE=1 \/opt\/Astera\/astera \/packaged-app\.mjs/)]
    expect(step?.run).toContain('scripts/packaged-app.mjs:/packaged-app.mjs:ro')
    expect(steps[0].with['sparse-checkout'].split('\n')).toContain('scripts/packaged-app.mjs')
  })

  it('and needs nothing beside it: a container is given this one file', () => {
    const source = readFileSync(path.join(root, 'scripts/packaged-app.mjs'), 'utf8')
    expect([...source.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]).filter((m) => !m.startsWith('node:'))).toEqual([])
  })
})
