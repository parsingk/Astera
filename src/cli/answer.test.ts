import { spawn } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripTypeScriptTypes } from 'node:module'
import { promises as fs } from 'node:fs'

const SIZE = 3_400_000

/** A process that prints an answer and leaves; how much of it arrived. */
const printed = async (): Promise<number> => {
  const js = stripTypeScriptTypes(await fs.readFile(path.join(__dirname, 'answer.ts'), 'utf8'))
  const code = `const m = await import('data:text/javascript;base64,${Buffer.from(js).toString('base64')}'); m.writeAnswer('a'.repeat(${SIZE})); process.exit(0)`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
    let got = 0
    child.on('error', reject)
    child.on('close', () => resolve(got))
    child.stdout.on('data', (b: Buffer) => (got += b.length))
  })
}

// A diagnostic file over SSH is this long, and `jobs list --json | jq` can be: what does not fit a pipe at once was lost on
// Linux and macOS (Windows writes a pipe whole by itself)
describe('writeAnswer', () => {
  it('writes an answer longer than a pipe holds whole before the process leaves', async () => {
    expect(await printed()).toBe(SIZE)
  }, 20_000)
})
