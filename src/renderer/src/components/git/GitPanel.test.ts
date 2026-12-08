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
})
