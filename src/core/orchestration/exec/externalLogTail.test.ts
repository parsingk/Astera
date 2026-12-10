import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EXTERNAL_LOG_TAIL_BYTES, readExternalLogTail } from './externalLogTail'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const file = (text: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-logtail-'))
  dirs.push(dir)
  const p = path.join(dir, 'turn.log')
  fs.writeFileSync(p, text)
  return p
}

describe('readExternalLogTail', () => {
  it('reads a small log whole', async () => {
    expect(await readExternalLogTail(file('a\nb\n'))).toBe('a\nb\n')
  })
  it('is null for a log that is not there', async () => {
    expect(await readExternalLogTail(path.join(os.tmpdir(), 'astera-no-such-log.log'))).toBeNull()
  })
  it('keeps the last 64 KB of a larger one, from the start of a whole line', async () => {
    expect(EXTERNAL_LOG_TAIL_BYTES).toBe(64 * 1024)
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`)
    const tail = await readExternalLogTail(file(lines.join('\n') + '\n'))
    expect(Buffer.byteLength(tail!)).toBeLessThanOrEqual(EXTERNAL_LOG_TAIL_BYTES)
    expect(tail!.endsWith('line 4999 ' + 'x'.repeat(40) + '\n')).toBe(true)
    expect(tail!.startsWith('line ')).toBe(true)
    expect(tail!.split('\n').every((l) => l === '' || /^line \d+ x{40}$/.test(l))).toBe(true)
  })
  it('does not split a multi-byte character when it cuts', async () => {
    const tail = await readExternalLogTail(file('가'.repeat(40_000) + '\nlast\n'))
    expect(tail).not.toContain('\uFFFD')
    expect(tail!.endsWith('last\n')).toBe(true)
  })
})
