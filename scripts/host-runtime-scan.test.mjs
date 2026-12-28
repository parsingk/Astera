import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { bundlePackages, dependencyClosure, packagerDrops, pruneUnshipped } from './host-runtime-scan.mjs'

let dir
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

/** A bundle laid out as electron-vite emits it: host.js at the root, chunks beside it. */
function bundle(files) {
  dir = mkdtempSync(join(tmpdir(), 'astera-runtime-scan-'))
  mkdirSync(join(dir, 'chunks'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return join(dir, 'host.js')
}

describe('bundlePackages', () => {
  it('collects the packages required in both quote styles, from host.js and the chunks it reaches', () => {
    const entry = bundle({
      'host.js': `const a = require("./chunks/a.js"); const i = require('ignore'); const fs = require("node:fs")`,
      'chunks/a.js': `const p = require("node-pty")`,
      'chunks/app-only.js': `const e = require("electron")`
    })
    expect(bundlePackages(entry)).toEqual(['ignore', 'node-pty'])
  })

  // src/host/sessions.ts loads @xterm/headless lazily. A scan that sees only require() shipped a
  // runtime without it, and `astera sessions read` failed with ERR_MODULE_NOT_FOUND under node.exe.
  it('collects the packages a dynamic import() loads, in both quote styles', () => {
    const entry = bundle({
      'host.js': `const a = require("./chunks/a.js"); const t = await import("@xterm/headless")`,
      'chunks/a.js': `const m = await import( 'lazy-pkg' ); const b = await import("node:path")`
    })
    expect(bundlePackages(entry)).toEqual(['@xterm/headless', 'lazy-pkg'])
  })

  it('leaves out an import() whose argument is not a literal, and relative ones', () => {
    const entry = bundle({
      'host.js': `const m = await import(input); const r = await import("./chunks/b.js")`,
      'chunks/b.js': ``
    })
    expect(bundlePackages(entry)).toEqual([])
  })

  // ajv, bundled into a chunk host.js reaches, holds the code it generates as text. Read as packages to ship, those
  // names failed the script from v1.4.16 on, and every Windows release went out without the runtime.
  it('leaves out a require written inside a string or a template, which nothing runs', () => {
    const entry = bundle({
      'host.js': `const a = require("./chunks/a.js"); const i = require("ignore")`,
      'chunks/a.js': 'uri.code = \'require("ajv/dist/runtime/uri").default\'; const c = { code: (0, g._)`require("ajv-formats/dist/formats").${n}` }'
    })
    expect(bundlePackages(entry)).toEqual(['ignore'])
  })
})

/** A node_modules tree under a temp root: { 'a': { dependencies: {…} }, 'a/node_modules/b': {…} }. */
function tree(pkgs, extra = {}) {
  dir = mkdtempSync(join(tmpdir(), 'astera-runtime-closure-'))
  for (const [rel, manifest] of Object.entries(pkgs)) {
    const at = join(dir, 'node_modules', ...rel.split('/'))
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify({ name: rel.split('/node_modules/').pop(), ...manifest }))
  }
  for (const [rel, text] of Object.entries(extra)) {
    mkdirSync(join(dir, ...rel.split('/').slice(0, -1)), { recursive: true })
    writeFileSync(join(dir, ...rel.split('/')), text)
  }
  return dir
}

describe('dependencyClosure (Slack in the Host Task 2, spec §3.7)', () => {
  it('keeps a nested copy where npm put it, and resolves a peer', () => {
    const root = tree({
      a: { dependencies: { b: '2', '@types/node': '*' }, peerDependencies: { u: '1' } },
      'a/node_modules/b': {},
      b: {},
      c: { dependencies: { b: '1' }, optionalDependencies: { gone: '1' } },
      u: {},
      '@types/node': { dependencies: { 'undici-types': '*' } },
      'undici-types': {}
    })
    expect(dependencyClosure(root, ['a', 'c'])).toEqual([
      'node_modules/a',
      'node_modules/a/node_modules/b',
      'node_modules/b',
      'node_modules/c',
      'node_modules/u'
    ])
  })

  it('refuses a required package that is not installed, naming it', () => {
    const root = tree({ a: { dependencies: { missing: '1' } } })
    expect(() => dependencyClosure(root, ['a'])).toThrow(/missing/)
  })

  it('refuses a native package unless it is allowed', () => {
    const root = tree({ n: {}, g: { gypfile: true }, pty: {} }, {
      'node_modules/n/build/Release/n.node': 'x',
      'node_modules/pty/binding.gyp': '{}'
    })
    expect(() => dependencyClosure(root, ['n'])).toThrow(/n is a native module/)
    expect(() => dependencyClosure(root, ['g'])).toThrow(/g is a native module/)
    expect(dependencyClosure(root, ['pty'], { allowNative: ['pty'] })).toEqual(['node_modules/pty'])
  })

  // The real tree: what the Host bundle loads for Slack must all be shipped (spec §3.7).
  it('covers @slack/socket-mode, @slack/web-api and undici in this repository', () => {
    const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
    const got = dependencyClosure(repo, ['@slack/socket-mode', '@slack/web-api'])
    for (const want of ['node_modules/@slack/socket-mode', 'node_modules/@slack/web-api', 'node_modules/undici'])
      expect(got).toContain(want)
    expect(got.some((p) => p.includes('@types/') || p.endsWith('undici-types'))).toBe(false)
  })
})

// v1.4.9 shipped a runtime.json that listed node_modules\undici\lib\llhttp\.gitkeep, which electron-builder's default
// filters drop from extraResources. Every app start then found the runtime "missing" a file and removed it from under
// the running Host. The manifest is walked after the files the packager drops are gone, by the packager's own lists.
describe('packagerDrops and pruneUnshipped', () => {
  it('drops the names electron-builder skips in every copied directory, and keeps the rest', () => {
    for (const rel of ['node_modules\\undici\\lib\\llhttp\\.gitkeep', 'node_modules\\x\\.DS_Store'])
      expect(packagerDrops(rel), rel).toBe(true)
    // builder-util compares the names exactly (final review M7).
    expect(packagerDrops('node_modules\\x\\.GITKEEP')).toBe(false)
    // app-builder-lib's default `files` exclusions do not reach extraResources: v1.4.9's installer ships these.
    for (const rel of ['astera-host.exe', 'node_modules\\undici\\index.js', 'node_modules\\x\\index.d.ts', 'node_modules\\x\\.npmignore', 'LICENSE.node.txt'])
      expect(packagerDrops(rel), rel).toBe(false)
  })

  it('removes those files from a runtime tree before it is listed', () => {
    dir = mkdtempSync(join(tmpdir(), 'astera-runtime-prune-'))
    mkdirSync(join(dir, 'node_modules', 'undici', 'lib', 'llhttp'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'undici', 'lib', 'llhttp', '.gitkeep'), '')
    writeFileSync(join(dir, 'node_modules', 'undici', 'index.js'), 'x')
    expect(pruneUnshipped(dir)).toEqual(['node_modules\\undici\\lib\\llhttp\\.gitkeep'])
    expect(existsSync(join(dir, 'node_modules', 'undici', 'lib', 'llhttp', '.gitkeep'))).toBe(false)
    expect(existsSync(join(dir, 'node_modules', 'undici', 'index.js'))).toBe(true)
  })
})

// Plugin runtime design P2: the Windows Host runs plugins with its own node.exe on out/main/plugin-host.js, beside
// host.js. The runtime folder holds no app.asar, so the launcher has to be copied in with the Host.
describe('the Windows Host runtime', () => {
  it('ships the plugin launcher beside host.js', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'host-runtime.mjs'), 'utf8')
    expect(src).toMatch(/cpSync\(join\(built, 'plugin-host\.js'\), join\(buildOut, 'plugin-host\.js'\)\)/)
    expect(src).toMatch(/plugin-host\.js is missing/)
  })

  // Task K fix round 2: the Windows Host runs a sandboxed Codex check through Astera's check runner beside host.js
  // (src/host/index.ts checkRunnerPath), so the runner is copied in with the Host too
  it('ships the check runner beside host.js', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'host-runtime.mjs'), 'utf8')
    expect(src).toMatch(/cpSync\(join\(built, 'sandbox-check\.js'\), join\(buildOut, 'sandbox-check\.js'\)\)/)
    expect(src).toMatch(/sandbox-check\.js is missing/)
  })

  it('ships what a chat with Pi runs beside host.js, and any package that is not in it', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'host-runtime.mjs'), 'utf8')
    expect(src).toMatch(/cpSync\(join\(built, 'pi-acp\.js'\), join\(buildOut, 'pi-acp\.js'\)\)/)
    expect(src).toMatch(/pi-acp\.js is missing/)
    expect(src).toMatch(/bundlePackages\(join\(built, 'pi-acp\.js'\)\)/)
  })

  // PowerShell goes on past a program that failed, and the step's result is its last line's: the releases from v1.4.16 on
  // were built past a host-runtime that had failed.
  it('is made by the release and by CI on Windows, and a release that cannot make it stops', async () => {
    const { readFileSync } = await import('node:fs')
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const steps = (file, job) => Object.values(parse(readFileSync(join(root, '.github/workflows', file), 'utf8')).jobs[job].steps)
    const release = steps('release.yml', 'windows').find((s) => /npm run host-runtime/.test(s.run ?? ''))
    expect(release.shell).toBe('pwsh')
    expect(release.run.split('\n')[0]).toBe('$PSNativeCommandUseErrorActionPreference = $true')
    const ci = steps('ci.yml', 'build').find((s) => s.run === 'npm run host-runtime')
    expect(ci.if).toBe("runner.os == 'Windows'")
  })
})
