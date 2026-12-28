import { describe, it, expect } from 'vitest'
import { dshTuiBeside } from './dshTui'

describe('dshTuiBeside', () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p)

  it('finds dsh-tui.cmd in the folder of a confirmed dsh.cmd on Windows', () => {
    expect(dshTuiBeside('C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd', 'win32', has('C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd')))
      .toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd')
    expect(dshTuiBeside('C:\\npm\\dsh', 'win32', has('C:\\npm\\dsh-tui.cmd'))).toBe('C:\\npm\\dsh-tui.cmd')
  })

  it('finds dsh-tui beside dsh elsewhere', () => {
    expect(dshTuiBeside('/usr/local/bin/dsh', 'linux', has('/usr/local/bin/dsh-tui'))).toBe('/usr/local/bin/dsh-tui')
    expect(dshTuiBeside('/opt/homebrew/bin/dsh', 'darwin', has('/opt/homebrew/bin/dsh-tui.cmd'))).toBeNull()
  })

  // What the person confirmed is that folder: a dsh-tui anywhere else on PATH is another program
  it('looks in no other folder, and finds nothing for a bare name or a missing file', () => {
    expect(dshTuiBeside('C:\\npm\\dsh.cmd', 'win32', has('C:\\other\\dsh-tui.cmd'))).toBeNull()
    expect(dshTuiBeside('dsh', 'win32', () => true)).toBeNull()
    expect(dshTuiBeside('/usr/bin/dsh', 'linux', () => false)).toBeNull()
  })
})
