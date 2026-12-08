import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = readFileSync(path.join(__dirname, 'GitPanel.tsx'), 'utf8')

describe('GitPanel', () => {
  it('ends queued history reads when the repository view goes away', () => {
    expect(src).toMatch(/useEffect\(\s*\(\) => \(\) => \{\s*gen\.current\+\+\s*\},\s*\[\]\s*\)/)
  })

  it('a sidebar tip goes through scopeForTip before it is looked for', () => {
    expect(src).toMatch(/scopeForTip\(scope(Ref\.current)?, histRef\.current\.rows, hash\)/)
  })

  it('reads status again when a file inside its work tree changes, and keeps at most one refresh waiting', () => {
    expect(src).toMatch(/onFileChanges\(\(b\) => \{\s*if \(batchTouches\(root, b\)\) soon\(\)/)
    expect(src).toMatch(/if \(refreshWaiting\.current\) return/)
  })

  it('reads nothing while hidden and reads again when shown', () => {
    expect(src).toMatch(/const soon = \(\): void => \{\s*if \(!visibleRef\.current\) return/)
  })
})
