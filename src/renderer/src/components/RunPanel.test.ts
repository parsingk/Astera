// RunPanel cannot render under vitest's node environment (xterm), so where it reads and writes is pinned by its text:
// only through the console source it is given (server runs design §5.8), never the local run API directly.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RunPanel.tsx'), 'utf8')

describe('RunPanel', () => {
  it('reads output only through `source` (no window.api.run in the file)', () => {
    expect(src).not.toMatch(/window\.api\.run\b/)
    expect(src).not.toMatch(/'run:data'/)
    expect(src).toMatch(/source: RunConsoleSource/)
    expect(src).toMatch(/sourceRef\.current\.connect\(/)
    expect(src).toMatch(/resolvePath: \(target\) => sourceRef\.current\.resolveLink\(target\)/)
  })
})
