// The Mermaid editor's build (PE-F design: Mermaid is a devDependency whose prebuilt file the build copies into the
// panel): it copies only the version package.json pins, and writes the notices of every package that file carries.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { symlinkSync, unlinkSync, rmdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, isMain, noticesOf } from '../scripts/build.mjs'

const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})

async function write(file: string, body: string | object): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, typeof body === 'string' ? body : JSON.stringify(body))
}

/** A plugin folder pinning `pin`, with `installed` as node_modules/mermaid and the dependency tree below. */
async function fixture(pin: string, installed: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-mermaid-build-'))
  made.push(dir)
  const nm = path.join(dir, 'node_modules')
  await write(path.join(dir, 'package.json'), { name: '@astera-app/mermaid-editor', devDependencies: { mermaid: pin } })
  await write(path.join(nm, 'mermaid', 'package.json'), {
    name: 'mermaid',
    version: installed,
    license: 'MIT',
    dependencies: { a: '^1.0.0', '@types/x': '^1.0.0' },
    optionalDependencies: { c: '^1.0.0' }
  })
  await write(path.join(nm, 'mermaid', 'LICENSE'), 'The MIT License (mermaid fixture)')
  await write(path.join(nm, 'mermaid', 'dist', 'mermaid.min.js'), 'globalThis.mermaid = {}\n')
  await write(path.join(nm, 'a', 'package.json'), { name: 'a', version: '1.0.0', license: 'ISC', dependencies: { b: '^2.0.0' } })
  await write(path.join(nm, 'a', 'LICENCE.md'), 'ISC licence of a')
  await write(path.join(nm, 'a', 'node_modules', 'b', 'package.json'), { name: 'b', version: '2.0.0', license: 'MIT' })
  await write(path.join(nm, 'b', 'package.json'), { name: 'b', version: '1.0.0', license: 'MIT' })
  await write(path.join(nm, 'c', 'package.json'), { name: 'c', version: '1.0.0' })
  await write(path.join(nm, '@types', 'x', 'package.json'), { name: '@types/x', version: '1.0.0', license: 'MIT' })
  return dir
}

describe('the Mermaid editor’s build', () => {
  it('copies Mermaid’s prebuilt file into ui/vendor when the pinned version is installed', async () => {
    const dir = await fixture('12.3.0', '12.3.0')
    const r = await build(dir)
    expect(r.mermaid).toBe('12.3.0')
    const copied = await fs.readFile(path.join(dir, 'ui', 'vendor', 'mermaid.min.js'))
    expect(copied.equals(await fs.readFile(path.join(dir, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js')))).toBe(true)
    expect(existsSync(path.join(dir, 'ui', 'vendor', 'THIRD_PARTY_NOTICES.txt'))).toBe(true)
  })

  it('refuses an installed Mermaid other than the pinned one and writes nothing', async () => {
    const dir = await fixture('12.3.0', '12.4.1')
    await expect(build(dir)).rejects.toThrow('node_modules/mermaid is 12.4.1, package.json pins 12.3.0: run npm ci')
    expect(existsSync(path.join(dir, 'ui', 'vendor'))).toBe(false)
  })

  it('refuses a range in place of an exact pin', async () => {
    const dir = await fixture('^12.3.0', '12.3.0')
    await expect(build(dir)).rejects.toThrow('package.json pins Mermaid as a range (^12.3.0): pin the exact version')
    expect(existsSync(path.join(dir, 'ui', 'vendor'))).toBe(false)
  })

  // PE-F final review: started through a junction or a symlink, a plain path comparison said no, and the build copied
  // nothing and exited 0, which packs a plugin without Mermaid (scripts/build-packages.mjs had the same bug)
  it('knows it is the script it was started as, through a link too', async () => {
    const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts')
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-mermaid-link '))
    made.push(tmp)
    const link = path.join(tmp, 'scripts')
    symlinkSync(scripts, link, 'junction')
    try {
      const self = pathToFileURL(path.join(scripts, 'build.mjs')).href
      expect(isMain(path.join(link, 'build.mjs'), self)).toBe(true)
      expect(isMain(path.join(scripts, 'build.mjs'), self)).toBe(true)
      expect(isMain(path.join(scripts, 'other.mjs'), self)).toBe(false)
      expect(isMain(undefined, self)).toBe(false)
    } finally {
      // The link alone, never what it points at
      try {
        unlinkSync(link)
      } catch {
        rmdirSync(link)
      }
    }
    expect(existsSync(path.join(scripts, 'build.mjs'))).toBe(true)
  })

  // License review (2026-12-04): elkjs (EPL-2.0 OR GPL-3.0-or-later) is inside mermaid.min.js, and EPL-2.0 §3.1 asks
  // whoever passes it on to say that its source is available under the EPL and how to get it; a dual license names the
  // one it is used under; a package's NOTICE file is carried too (es-toolkit has one)
  it('says where each package’s source is, which license a dual-licensed one is used under, and carries NOTICE files', async () => {
    const dir = await fixture('12.3.0', '12.3.0')
    const nm = path.join(dir, 'node_modules')
    const pkg = JSON.parse(await fs.readFile(path.join(nm, 'mermaid', 'package.json'), 'utf8'))
    pkg.dependencies = { ...pkg.dependencies, layout: '^1.0.0', purify: '^1.0.0' }
    pkg.repository = { type: 'git', url: 'git+https://github.com/mermaid-js/mermaid.git' }
    await write(path.join(nm, 'mermaid', 'package.json'), pkg)
    await write(path.join(nm, 'layout', 'package.json'), { name: 'layout', version: '0.12.2', license: 'EPL-2.0 OR GPL-3.0-or-later', repository: { type: 'git', url: 'https://github.com/kieler/elkjs.git' } })
    await write(path.join(nm, 'layout', 'LICENSE.md'), 'Eclipse Public License - v 2.0')
    await write(path.join(nm, 'purify', 'package.json'), { name: 'purify', version: '1.0.0', license: '(MPL-2.0 OR Apache-2.0)', repository: 'github:cure53/DOMPurify' })
    await write(path.join(nm, 'a', 'NOTICE'), 'Parts of a come from lodash, Copyright OpenJS Foundation')
    const n = await noticesOf(nm, 'mermaid')
    expect(n.text).toContain('Source: https://github.com/mermaid-js/mermaid')
    expect(n.text).toContain('Source: https://github.com/kieler/elkjs')
    expect(n.text).toContain('Source: https://github.com/cure53/DOMPurify')
    // No repository named: the package as npm published it
    expect(n.text).toContain('Source: https://registry.npmjs.org/c/-/c-1.0.0.tgz')
    expect(n.text).toContain('License: EPL-2.0 OR GPL-3.0-or-later\nUsed under: EPL-2.0')
    expect(n.text).toContain('The source code of layout 0.12.2 is available under EPL-2.0 at https://github.com/kieler/elkjs.')
    expect(n.text).toContain('License: (MPL-2.0 OR Apache-2.0)\nUsed under: Apache-2.0')
    expect(n.text).not.toContain('The source code of purify')
    expect(n.text).toContain('NOTICE:\nParts of a come from lodash, Copyright OpenJS Foundation')
  })

  it('lists every package the file carries: production dependencies, nested first, no @types', async () => {
    const dir = await fixture('12.3.0', '12.3.0')
    const n = await noticesOf(path.join(dir, 'node_modules'), 'mermaid')
    expect(n.packages).toEqual(['mermaid 12.3.0', 'a 1.0.0', 'b 2.0.0', 'c 1.0.0'])
    expect(n.text).toContain('License: MIT')
    expect(n.text).toContain('The MIT License (mermaid fixture)')
    expect(n.text).toContain('ISC licence of a')
    expect(n.text).toContain('License: not stated')
    expect(n.text).toContain('The package has no license file.')
    expect(n.text).not.toContain('@types/x')
  })
})
