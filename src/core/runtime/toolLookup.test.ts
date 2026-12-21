import { describe, it, expect } from 'vitest'
import { lookupTools } from './toolLookup'

describe('lookupTools: claude, codex and git on one PATH (Host package design §4)', () => {
  it('answers the first folder in PATH order that holds each, and null for the rest', async () => {
    const present = new Set(['/b/claude', '/a/git', '/b/git'])
    const found = await lookupTools('/a::/b', async (p) => (present.has(p) ? 'present' : 'absent'))
    expect(found).toEqual({ claude: '/b/claude', codex: null, git: '/a/git' })
  })
})
