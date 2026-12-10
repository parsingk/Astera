import { describe, it, expect } from 'vitest'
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
