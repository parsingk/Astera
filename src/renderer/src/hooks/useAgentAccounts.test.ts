// The agents of an account list (Settings > 계정, the sidebar). The effects are pinned by their text: this project has no
// renderer with effects in its tests.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useAgentAccounts.ts'), 'utf8')

describe('useAgentAccounts', () => {
  it('reads nothing while held, and again once it is not', () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(held\) return\s*alive\.current = true\s*void load\(\)\.then\(readSignIn\)/)
    expect(src).toContain('}, [load, readSignIn, held])')
  })
  // As useAccountStatus does for Claude: a sign-in ends in the browser, and coming back to the window reads it
  it('asks who is signed in once the list is read and when the window gets the focus, only with an Antigravity account listed', () => {
    expect(src).toContain("window.addEventListener('focus', onFocus)")
    expect(src).toContain("window.removeEventListener('focus', onFocus)")
    expect(src).toContain("presetOf(r) === 'antigravity' && r.hidden !== true")
    expect(src).toContain('if (r.renamed) await load()')
  })
  // Each read runs agy once per account: moving between windows must not run them every time, and the last return must
  // still be read (createRereadThrottle, useClusterView.ts)
  it('reads the sign-ins at most once in SIGN_IN_REREAD_MS however often the window gets the focus', () => {
    expect(src).toMatch(/const reread = createRereadThrottle\(\{\s*ms: SIGN_IN_REREAD_MS,[\s\S]*reread: \(\) => void readSignIn\(\)/)
    expect(src).toContain('const onFocus = (): void => reread.changed()')
    expect(src).toContain('reread.stop()')
  })
  it('reads Antigravity’s usage again while the window shows, and the same figures draw nothing again', () => {
    expect(src).toMatch(/pollWhileVisible\(\(\) => \{[\s\S]*window\.api\.agentAccounts\.usage\(\)[\s\S]*\}, USAGE_POLL_MS\)/)
    expect(src).toContain('setUsage((held) => sameOrNext(held, u))')
  })
})
