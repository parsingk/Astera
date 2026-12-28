import { describe, it, expect } from 'vitest'
import { findTool, lookupTools } from './toolLookup'

describe('lookupTools: claude, codex and git on one PATH (Host package design §4)', () => {
  it('answers the first folder in PATH order that holds each, and null for the rest', async () => {
    const present = new Set(['/b/claude', '/a/git', '/b/git'])
    const found = await lookupTools('/a::/b', async (p) => (present.has(p) ? 'present' : 'absent'))
    expect(found).toEqual({ claude: '/b/claude', codex: null, git: '/a/git' })
  })

  it('findTool on Windows tries the PATHEXT endings in order, on a ; separated PATH', async () => {
    const present = new Set(['C:\\npm\\codex.cmd', 'C:\\git\\cmd\\git.exe'])
    const probe = async (p: string) => (present.has(p) ? ('present' as const) : ('absent' as const))
    const PATH = 'C:\\npm;C:\\git\\cmd'
    expect(await findTool(PATH, 'codex', { platform: 'win32', probe, pathext: '.COM;.EXE;.BAT;.CMD' })).toBe('C:\\npm\\codex.cmd')
    expect(await findTool(PATH, 'git', { platform: 'win32', probe, pathext: '.COM;.EXE;.BAT;.CMD' })).toBe('C:\\git\\cmd\\git.exe')
    expect(await findTool(PATH, 'claude', { platform: 'win32', probe, pathext: '.COM;.EXE;.BAT;.CMD' })).toBeNull()
  })

  it('findTool elsewhere is the bare name on a : separated PATH', async () => {
    const probe = async (p: string) => (p === '/b/bwrap' ? ('present' as const) : ('absent' as const))
    expect(await findTool('/a:/b', 'bwrap', { platform: 'linux', probe })).toBe('/b/bwrap')
  })
})
