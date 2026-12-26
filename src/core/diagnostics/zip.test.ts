import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { zipOf } from './zip'
import { unzip } from './__fixtures__/unzip'

const at = new Date(2026, 11, 26, 14, 3, 22)
const entries = [
  { name: 'report.txt', body: Buffer.from('made\n') },
  { name: 'logs/host.log', body: Buffer.from('한국어 줄\n'.repeat(5_000)) },
  { name: 'logs/빈.log', body: Buffer.alloc(0) }
]

describe('zipOf (remote logs and diagnosis design §5.5)', () => {
  it('gives every entry back as it was, in the order of their names', async () => {
    const out = unzip(await zipOf(entries, at))
    expect([...out.keys()]).toEqual(['logs/host.log', 'logs/빈.log', 'report.txt'])
    for (const e of entries) expect(out.get(e.name)?.equals(e.body), e.name).toBe(true)
  })
  it('is the same bytes for the same entries, and much smaller than a log', async () => {
    const a = await zipOf(entries, at)
    expect(a.equals(await zipOf([...entries].reverse(), at))).toBe(true)
    expect(a.length).toBeLessThan(2_000)
  })
  it("the system's own tool opens it", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-zip-'))
    try {
      // By the names a diagnostic file has. A tar on a Windows of another language cannot print a Korean one, and fails
      const plain = entries.filter((e) => /^[ -~]*$/.test(e.name))
      writeFileSync(path.join(dir, 'a.zip'), await zipOf(plain, at))
      const run = (file: string, args: string[]): string | null => {
        try {
          return execFileSync(file, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw e
        }
      }
      // Windows and macOS bring a tar that reads zip; a Linux without unzip has nothing to ask
      const listed = process.platform === 'win32' ? run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-tf', 'a.zip']) : run('unzip', ['-t', 'a.zip'])
      if (listed !== null) expect(listed).toMatch(/logs\/host\.log[\s\S]*report\.txt/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
