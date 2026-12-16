// The agents of an account list (Settings > 계정, the sidebar). The effects are pinned by their text: this project has no
// renderer with effects in its tests.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useAgentAccounts.ts'), 'utf8')

describe('useAgentAccounts', () => {
  it('reads nothing while held, and again once it is not', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(held\) return\s*alive\.current = true\s*void load\(\)/)
    expect(src).toContain('}, [load, held])')
  })
  it('reads Antigravity’s usage again while the window shows, and the same figures draw nothing again', () => {
    expect(src).toMatch(/pollWhileVisible\(\(\) => \{[\s\S]*window\.api\.agentAccounts\.usage\(\)[\s\S]*\}, USAGE_POLL_MS\)/)
    expect(src).toContain('setUsage((held) => sameOrNext(held, u))')
  })
})
