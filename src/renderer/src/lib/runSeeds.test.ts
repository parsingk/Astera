import { describe, expect, it } from 'vitest'
import { isSeedFile, seedsTouched } from './runSeeds'

describe('the files a project’s run configurations are found from', () => {
  it('are known by their names', () => {
    for (const f of ['package.json', 'Cargo.toml', 'build.gradle.kts', 'pom.xml', 'Dockerfile', 'pyproject.toml']) expect(isSeedFile(f), f).toBe(true)
    for (const f of ['README.md', 'package.json.bak', 'src/package.json']) expect(isSeedFile(f), f).toBe(false)
  })
  // Remote verification (the check with Remotion): a script added on the remote was in no run menu until the project was
  // left and opened again, while this computer's own projects are looked at again
  it('may have changed when the project’s own folder did, or one of them that is open; not for anything deeper', () => {
    expect(seedsTouched({ dirs: [''], files: [] })).toBe(true)
    expect(seedsTouched({ dirs: [], files: ['src/a.ts', 'package.json'] })).toBe(true)
    expect(seedsTouched({ dirs: ['src'], files: ['src/a.ts', 'web/package.json'] })).toBe(false)
  })
})
