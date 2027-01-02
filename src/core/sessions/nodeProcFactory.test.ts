import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nodeProcFactory } from './nodeProcFactory'
import { JSONRPC_LINE_MAX_CHARS } from '../acp/jsonRpc'

describe('nodeProcFactory line limit', () => {
  it('with maxLineChars, a child writing a 9 MiB line reports oversize and its next line still arrives', async () => {
    const code = `process.stdout.write('a'.repeat(9*1024*1024)+'\\n'+'after\\n')`
    const proc = nodeProcFactory(process.execPath, ['-e', code], { cwd: process.cwd(), env: process.env, maxLineChars: JSONRPC_LINE_MAX_CHARS })
    const lines: string[] = []
    const over: number[] = []
    proc.onLine((l) => lines.push(l))
    proc.onOversize?.((n) => over.push(n))
    await new Promise<void>((resolve) => proc.onExit(() => resolve()))
    expect(over).toHaveLength(1)
    expect(over[0]).toBeGreaterThan(8 * 1024 * 1024)
    expect(lines).toEqual(['after'])
  }, 30_000)
})

describe('nodeProcFactory kill', () => {
  it.runIf(process.platform === 'win32')('a taskkill that answers without ending the process still leaves it ended', async () => {
    const proc = nodeProcFactory(process.execPath, ['-e', "process.stdout.write('up\\n'); setInterval(() => {}, 1000)"], { cwd: process.cwd(), env: process.env })
    const ended = new Promise<string>((resolve) => proc.onExit(() => resolve('ended')))
    await new Promise<void>((resolve) => proc.onLine(() => resolve()))
    // A `taskkill` that only fails: where.exe, which does not know the arguments
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-taskkill-'))
    await fs.copyFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), path.join(dir, 'taskkill.exe'))
    const before = process.env.PATH
    process.env.PATH = dir
    try {
      proc.kill()
      expect(await Promise.race([ended, new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 5_000))])).toBe('ended')
    } finally {
      process.env.PATH = before
      if (proc.pid > 0) try { process.kill(proc.pid) } catch { /* ended */ }
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }, 30_000)
})
