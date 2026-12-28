import { describe, expect, it } from 'vitest'
import { loginShellSpawn, shellOwnerOf } from './serverShells'
import { resolveShellAsync } from '../terminal/shell'

describe('shellOwnerOf', () => {
  it('names the opener of a shell only', () => {
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: 'c1' } })).toBe('c1')
    expect(shellOwnerOf({ kind: 'session', restore: { owner: 'c1' } })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: {} })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: 7 } })).toBeNull()
    expect(shellOwnerOf({ kind: 'shell', restore: { owner: '' } })).toBeNull()
    expect(shellOwnerOf(null)).toBeNull()
    expect(shellOwnerOf(undefined)).toBeNull()
  })
})

describe('loginShellSpawn', () => {
  const none = async (): Promise<string | null> => null
  it("starts the server user's login shell, then $SHELL, then /bin/sh, as a login shell", async () => {
    expect(await loginShellSpawn('linux', { userShell: '/usr/bin/zsh', envShell: '/bin/bash', locate: none })).toEqual({ file: '/usr/bin/zsh', args: ['-l'] })
    expect(await loginShellSpawn('linux', { userShell: null, envShell: '/bin/bash', locate: none })).toEqual({ file: '/bin/bash', args: ['-l'] })
    expect(await loginShellSpawn('darwin', { userShell: '', locate: none })).toEqual({ file: '/bin/sh', args: ['-l'] })
  })
  it('on Windows starts what a local terminal starts there', async () => {
    const locate = async (f: string): Promise<string | null> => (f === 'powershell.exe' ? 'C:/Windows/powershell.exe' : null)
    expect(await loginShellSpawn('win32', { userShell: null, locate })).toEqual(await resolveShellAsync('win32', locate))
    expect(await loginShellSpawn('win32', { userShell: null, locate })).toEqual({ file: 'C:/Windows/powershell.exe', args: [] })
  })
})
