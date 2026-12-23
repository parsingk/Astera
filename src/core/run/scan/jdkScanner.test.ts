// The JDK scan under a given environment (server runs design §5.3): a server's Host finds the JDKs its login shell sees,
// not only those on its service PATH.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listJdks } from './jdkScanner'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true })
})

/** A folder shaped as a JDK whose java answers `-version` as a real one does, on stderr. */
async function fakeJdk(version: string): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-jdk-'))
  dirs.push(home)
  await fs.mkdir(path.join(home, 'bin'))
  const java = path.join(home, 'bin', 'java')
  await fs.writeFile(java, `#!/bin/sh\necho 'openjdk version "${version}" 2024-01-16' >&2\necho 'OpenJDK Runtime Environment Temurin-${version}' >&2\n`, 'utf8')
  await fs.chmod(java, 0o755)
  return home
}

// A shell script cannot stand in for java.exe on Windows
describe.skipIf(process.platform === 'win32')('listJdks under an environment', () => {
  it('finds the JDK the given JAVA_HOME names, and scans again for another environment', async () => {
    const a = await fakeJdk('21.0.1')
    const b = await fakeJdk('17.0.9')
    const first = await listJdks({ ...process.env, JAVA_HOME: a })
    expect(first.map((j) => j.path)).toContain(a)
    const second = await listJdks({ ...process.env, JAVA_HOME: b })
    expect(second.map((j) => j.path)).toContain(b)
    expect(second.map((j) => j.path)).not.toContain(a)
  })

  it('finds the java on the given PATH', async () => {
    const home = await fakeJdk('22.0.2')
    const found = await listJdks({ ...process.env, JAVA_HOME: '', PATH: `${path.join(home, 'bin')}${path.delimiter}${process.env.PATH ?? ''}` })
    expect(found.map((j) => j.path)).toContain(home)
  })
})
