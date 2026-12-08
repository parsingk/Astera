// Panel writes register nothing with the Work Unit collector (git panel design §11.5): How It Works sees them as it sees
// Sourcetree or a terminal. Registering one would keep an explained move on the agent's open unit, the opposite.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

describe('Git panel and Work Units', () => {
  it('no file in src/main/git imports core/workUnit or begins a git operation', () => {
    const files = readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    expect(files.length).toBeGreaterThan(3)
    for (const f of files) {
      const text = readFileSync(path.join(__dirname, f), 'utf8')
      expect(text, f).not.toMatch(/core\/workUnit/)
      expect(text, f).not.toMatch(/beginGitOperation/)
    }
  })
})
