// The Mermaid editor's build (PE-F design: Mermaid is a devDependency whose prebuilt file the build copies into the
// panel): it copies only the version package.json pins, and writes the notices of every package that file carries.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { build, noticesOf } from '../scripts/build.mjs'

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
