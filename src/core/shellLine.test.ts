// One command line for a shell (Mac check 2026-12-08: the packaged app's main printed Node 24's DEP0190, "Passing args to
// a child process with shell option true", which Node prints whenever args go with `shell: true`, since it only joins
// them). The line is the one Node itself would have run, so nothing a command does changes.
import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shellLine } from './shellLine'

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Every .ts file under src that is no test. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : []
  })
}

describe('shellLine', () => {
  it('is the line Node runs for a file and its args under shell: true', () => {
    expect(shellLine('claude', ['auth', 'logout'])).toBe('claude auth logout')
    expect(shellLine('which', ['java'])).toBe('which java')
    const joined = spawn('node', ['-e', '0'], { shell: true, stdio: 'ignore' })
    const line = spawn(shellLine('node', ['-e', '0']), [], { shell: true, stdio: 'ignore' })
    expect(line.spawnargs).toEqual(joined.spawnargs)
  })

  it('is how src runs a command with args under a shell, never args beside shell: true', () => {
    const found: string[] = []
    for (const file of sources(src)) {
      const text = readFileSync(file, 'utf8')
      // execFile(x, ['a', ...], { ... shell: true and { file, args: ['a'], shell: true }
      for (const m of text.matchAll(/execFile\w*\(\s*[^,()]+,\s*\[\s*[^\]\s][^\]]*\]\s*,\s*\{[^}]*shell:\s*true/g)) found.push(`${path.relative(src, file)}: ${m[0].slice(0, 60)}`)
      for (const m of text.matchAll(/args:\s*\[\s*[^\]\s][^\]]*\]\s*,\s*shell:\s*true/g)) found.push(`${path.relative(src, file)}: ${m[0].slice(0, 60)}`)
    }
    // The account logout passes its args by name: core.test.ts holds it to one line
    expect(found).toEqual([])
  })
})
