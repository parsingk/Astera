// Database Explorer's build (PE-G design: the drivers ship inside the package): it checks that every driver is
// installed at the exact version package.json pins, refuses a package in their tree whose license is not one it
// allows, and writes the notices of every package the package carries.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, promises as fs, symlinkSync, unlinkSync, rmdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { removeFixture } from '../../../src/core/testFixtures'
import { build, isMain, noticesOf, ALLOWED_LICENSES } from '../scripts/build.mjs'

const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})

async function write(file: string, body: string | object): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, typeof body === 'string' ? body : JSON.stringify(body))
}

/** A plugin folder pinning alpha 1.0.0 and beta 2.0.0, which both need shared; `o` changes what is installed. */
async function fixture(o: { beta?: string; pinBeta?: string; sharedLicense?: string } = {}): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-db-build-'))
  made.push(dir)
  const nm = path.join(dir, 'node_modules')
  await write(path.join(dir, 'package.json'), {
    name: '@astera-app/database-explorer',
    dependencies: { alpha: '1.0.0', beta: o.pinBeta ?? '2.0.0' },
    bundleDependencies: ['alpha', 'beta']
  })
  await write(path.join(nm, 'alpha', 'package.json'), { name: 'alpha', version: '1.0.0', license: 'MIT', dependencies: { shared: '^1.0.0', '@types/x': '^1.0.0' } })
  await write(path.join(nm, 'alpha', 'LICENSE'), 'MIT license of alpha')
  await write(path.join(nm, 'beta', 'package.json'), { name: 'beta', version: o.beta ?? '2.0.0', license: 'ISC', dependencies: { shared: '^1.0.0' } })
  await write(path.join(nm, 'beta', 'LICENSE.md'), 'ISC license of beta')
  await write(path.join(nm, 'shared', 'package.json'), { name: 'shared', version: '1.0.0', license: o.sharedLicense ?? 'BSD-3-Clause' })
  await write(path.join(nm, 'shared', 'LICENSE'), 'BSD license of shared')
  await write(path.join(nm, '@types', 'x', 'package.json'), { name: '@types/x', version: '1.0.0', license: 'MIT' })
  return dir
}

describe('the Database Explorer’s build', () => {
  it('allows the permissive licenses only', () => {
    expect([...ALLOWED_LICENSES].sort()).toEqual(['0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'MIT'])
  })

  it('writes each package once, roots first', async () => {
    const dir = await fixture()
    const r = await build(dir)
    expect(r.packages).toEqual(['alpha 1.0.0', 'beta 2.0.0', 'shared 1.0.0'])
    const text = await fs.readFile(path.join(dir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
    expect(text).toContain('MIT license of alpha')
    expect(text).toContain('ISC license of beta')
    expect(text).toContain('BSD license of shared')
    expect(text.split('shared 1.0.0').length - 1).toBe(1)
    expect(text).not.toContain('@types/x')
  })

  it('refuses a root not at its pin, and writes nothing', async () => {
    const dir = await fixture({ beta: '2.0.1' })
    await expect(build(dir)).rejects.toThrow('node_modules/beta is 2.0.1, package.json pins 2.0.0: run npm ci')
    expect(existsSync(path.join(dir, 'THIRD_PARTY_NOTICES.txt'))).toBe(false)
  })

  it('refuses a range in place of an exact pin', async () => {
    const dir = await fixture({ pinBeta: '^2.0.0' })
    await expect(build(dir)).rejects.toThrow('package.json pins beta as a range (^2.0.0): pin the exact version')
  })

  it('refuses a license it does not allow, or none, and writes nothing', async () => {
    const gpl = await fixture({ sharedLicense: 'GPL-3.0-only' })
    expect((await noticesOf(path.join(gpl, 'node_modules'), ['alpha', 'beta'])).refused).toEqual(['shared 1.0.0 (GPL-3.0-only)'])
    await expect(build(gpl)).rejects.toThrow('shared 1.0.0 (GPL-3.0-only)')
    expect(existsSync(path.join(gpl, 'THIRD_PARTY_NOTICES.txt'))).toBe(false)
    const none = await fixture({ sharedLicense: '' })
    expect((await noticesOf(path.join(none, 'node_modules'), ['alpha', 'beta'])).refused).toEqual(['shared 1.0.0 (not stated)'])
  })

  it('takes a dual license by the one allowed', async () => {
    const dir = await fixture({ sharedLicense: '(MIT OR GPL-2.0)' })
    const n = await noticesOf(path.join(dir, 'node_modules'), ['alpha', 'beta'])
    expect(n.refused).toEqual([])
    expect(n.text).toContain('License: (MIT OR GPL-2.0)\nUsed under: MIT')
  })

  it('knows it is the script it was started as, through a link too', async () => {
    const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts')
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-db-link '))
    made.push(tmp)
    const link = path.join(tmp, 'scripts')
    symlinkSync(scripts, link, 'junction')
    try {
      const self = pathToFileURL(path.join(scripts, 'build.mjs')).href
      expect(isMain(path.join(link, 'build.mjs'), self)).toBe(true)
      expect(isMain(path.join(scripts, 'other.mjs'), self)).toBe(false)
      expect(isMain(undefined, self)).toBe(false)
    } finally {
      try {
        unlinkSync(link)
      } catch {
        rmdirSync(link)
      }
    }
    expect(existsSync(path.join(scripts, 'build.mjs'))).toBe(true)
  })
})
