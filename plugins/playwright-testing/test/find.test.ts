// Finding a project's Playwright (PE-06): the folder a config is in, checked inside the open project; the config in it;
// the project's own @playwright/test from that folder up; a test as a command line filter that cannot point elsewhere;
// and which addresses are this computer or its local network.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'

const { CONFIG_NAMES, MIN_VERSION, resolveFolder, findConfig, findPlaywright, escapeRegex, targetFilter, isLocalHost } = await import('../lib/find.mjs')

const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})
const temp = (): string => {
  const d = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'astera-pw-find-')))
  made.push(d)
  return d
}
/** A project with an `e2e` folder in it. */
function project(): string {
  const root = temp()
  mkdirSync(path.join(root, 'e2e'))
  return root
}
function playwrightAt(dir: string, version: string, cli = true): string {
  const pkg = path.join(dir, 'node_modules', '@playwright', 'test')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@playwright/test', version }))
  if (cli) writeFileSync(path.join(pkg, 'cli.js'), '')
  return pkg
}

describe('the folder a config is in', () => {
  it('takes the root and a folder inside it, with either slash', async () => {
    const root = project()
    expect(await resolveFolder(root, '', fs, process.platform)).toEqual({ ok: true, folder: root, dir: '', realRoot: root })
    for (const dir of ['e2e', 'e2e\\', './e2e/', 'e2e/'])
      expect(await resolveFolder(root, dir, fs, process.platform), dir).toEqual({ ok: true, folder: path.join(root, 'e2e'), dir: 'e2e', realRoot: root })
  })

  it('refuses a folder outside the root, however it is written', async () => {
    const root = project()
    const elsewhere = temp()
    for (const dir of ['..', '../x', 'e2e/../..', '..\\..\\Windows', elsewhere, '/etc', 'C:\\Windows', 'C:x'])
      expect(await resolveFolder(root, dir, fs, process.platform), dir).toMatchObject({ ok: false, problem: 'outside' })
  })

  it('refuses a link inside the root to a folder outside it', async () => {
    const root = project()
    const elsewhere = temp()
    symlinkSync(elsewhere, path.join(root, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await resolveFolder(root, 'out', fs, process.platform)).toMatchObject({ ok: false, problem: 'outside' })
  })

  it('says a folder is not there', async () => {
    const root = project()
    expect(await resolveFolder(root, 'nope', fs, process.platform)).toMatchObject({ ok: false, problem: 'not-found' })
    writeFileSync(path.join(root, 'file.txt'), '')
    expect(await resolveFolder(root, 'file.txt', fs, process.platform)).toMatchObject({ ok: false, problem: 'not-found' })
  })

  it.runIf(process.platform === 'win32')('reads a folder’s name in any case on Windows, as its real name', async () => {
    const root = project()
    expect(await resolveFolder(root, 'E2E', fs, 'win32')).toEqual({ ok: true, folder: path.join(root, 'e2e'), dir: 'e2e', realRoot: root })
    expect(await resolveFolder(root.toUpperCase(), 'e2e', fs, 'win32')).toMatchObject({ ok: true, dir: 'e2e' })
  })
})

describe('the config in a folder', () => {
  it('knows the six names, and picks .ts first', async () => {
    expect(CONFIG_NAMES).toEqual(['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts', 'playwright.config.cts'])
    const root = project()
    writeFileSync(path.join(root, 'playwright.config.js'), '')
    writeFileSync(path.join(root, 'playwright.config.ts'), '')
    expect(await findConfig(root, fs)).toBe(path.join(root, 'playwright.config.ts'))
    expect(await findConfig(path.join(root, 'e2e'), fs)).toBeNull()
    mkdirSync(path.join(root, 'e2e', 'playwright.config.mjs'))
    expect(await findConfig(path.join(root, 'e2e'), fs)).toBeNull()
  })
})

describe('the project’s own Playwright', () => {
  it('is found from the folder up, skipping one without its cli.js', async () => {
    const root = project()
    const inner = path.join(root, 'packages', 'web')
    mkdirSync(inner, { recursive: true })
    const pkg = playwrightAt(root, '1.65.2')
    playwrightAt(path.join(root, 'packages'), '1.60.0', false)
    expect(await findPlaywright(inner, fs)).toEqual({ version: '1.65.2', cli: path.join(pkg, 'cli.js'), packageDir: pkg, supported: true })
  })

  it('is null when there is none', async () => {
    const root = project()
    expect(await findPlaywright(path.join(root, 'e2e'), fs)).toBeNull()
  })

  it('is supported from 1.44, a prerelease counting as its release', async () => {
    expect(MIN_VERSION).toBe('1.44.0')
    const cases: Array<[string, boolean]> = [['1.43.1', false], ['1.44.0', true], ['1.65.2', true], ['1.66.0-alpha-2026-12-05', true], ['0.9.0', false], ['2.0.0', true]]
    for (const [version, supported] of cases) {
      const root = project()
      playwrightAt(root, version)
      expect(await findPlaywright(root, fs), version).toMatchObject({ version, supported })
    }
  })

  it('skips a package.json that does not parse or names no version', async () => {
    const root = project()
    const pkg = playwrightAt(path.join(root, 'e2e'), '1.65.2')
    writeFileSync(path.join(pkg, 'package.json'), '{ not json')
    const outer = playwrightAt(root, '1.50.0')
    expect(await findPlaywright(path.join(root, 'e2e'), fs)).toMatchObject({ version: '1.50.0', packageDir: outer })
  })
})

describe('a test as a command line filter', () => {
  it('is the file’s absolute path with / and its line, regex-escaped', () => {
    expect(escapeRegex('a.b*c(d)[e]{f}+?^$|\\')).toBe('a\\.b\\*c\\(d\\)\\[e\\]\\{f\\}\\+\\?\\^\\$\\|\\\\')
    expect(targetFilter('C:\\work\\shop\\tests', 'a.spec.ts', 11)).toBe('C:/work/shop/tests/a\\.spec\\.ts$:11')
    expect(targetFilter('C:/work/shop/tests', 'sub/a.spec.ts', 3)).toBe('C:/work/shop/tests/sub/a\\.spec\\.ts$:3')
    expect(targetFilter('C:\\work\\shop\\tests', 'a.spec.ts')).toBe('C:/work/shop/tests/a\\.spec\\.ts$')
    expect(targetFilter('/home/me/shop/tests', 'a (1).spec.ts', 2)).toBe('/home/me/shop/tests/a \\(1\\)\\.spec\\.ts$:2')
  })

  // The final review: an unanchored a\.spec\.ts also matched a.spec.tsx (measured with Playwright 1.65.2: it did, and
  // a $ before :line keeps it to the one file)
  it('ends the file’s pattern, so a longer file name does not match it', () => {
    expect(targetFilter('C:/work/shop/tests', 'basic.spec.ts', 5)?.endsWith('basic\\.spec\\.ts$:5')).toBe(true)
  })

  // The real run: a config in `two/` whose testDir is `../tests` had every row's run refused; and a project's own testDir
  // can lie outside the config's (the final review). Which files are targets is the server's check against the list
  it('takes a file of the list wherever its testDir lies', () => {
    expect(targetFilter('C:/work/shop/tests', 'basic.spec.ts', 5)).toBe('C:/work/shop/tests/basic\\.spec\\.ts$:5')
    expect(targetFilter('C:/work/shop/tests', '../e2e/x.spec.ts', 1)).toBe('C:/work/shop/e2e/x\\.spec\\.ts$:1')
  })

  // The final review: under a POSIX testDir, C:\Users\x\a.spec.ts read as a relative file name
  it('is refused for an absolute file in either system’s form, whatever the testDir’s, or a line that is not one', () => {
    expect(targetFilter('C:\\work\\shop\\tests', 'C:\\Users\\x\\a.spec.ts', 1)).toBeNull()
    expect(targetFilter('/home/me/shop/tests', 'C:\\Users\\x\\a.spec.ts', 1)).toBeNull()
    expect(targetFilter('/home/me/shop/tests', 'C:x.spec.ts', 1)).toBeNull()
    expect(targetFilter('/home/me/shop/tests', '\\\\server\\share\\x.spec.ts', 1)).toBeNull()
    expect(targetFilter('C:\\work\\shop\\tests', '', 1)).toBeNull()
    expect(targetFilter('/home/me/shop/tests', '/etc/passwd')).toBeNull()
    for (const line of [0, 1.5, 1e7, -1, Number.NaN, '3' as unknown as number])
      expect(targetFilter('C:\\work\\shop\\tests', 'a.spec.ts', line), String(line)).toBeNull()
    expect(targetFilter('C:\\work\\shop\\tests', 'a.spec.ts', 1_000_000)).toBe('C:/work/shop/tests/a\\.spec\\.ts$:1000000')
  })
})

describe('this computer and the local network', () => {
  it('knows the local names and ranges', () => {
    for (const host of ['localhost', 'LOCALHOST', 'app.localhost', 'printer.local', '127.1.2.3', '[::1]', '::1', '10.1.1.1', '172.16.0.1', '172.31.0.1', '192.168.0.10', '169.254.1.1', 'fd00::1', '[fc00::5]', 'fe80::1', '::ffff:127.0.0.1', '[::ffff:7f00:1]', '[::ffff:c0a8:a]'])
      expect(isLocalHost(host), host).toBe(true)
  })

  it('knows every other address is not', () => {
    for (const host of ['example.com', '172.32.0.1', '172.15.255.255', '8.8.8.8', '2001:db8::1', '[2001:db8::1]', 'localhost.example.com', 'local', 'evil-local', '::ffff:8.8.8.8', '[::ffff:808:808]', '', '256.1.1.1', '127.0.0.1.example.com'])
      expect(isLocalHost(host), host).toBe(false)
  })
})
