// A DeepSeek account signs in with `dsh web` typed into a terminal tab of its own: the line is written for the shell that
// tab runs, so a path with spaces or quotes runs as that one program.
import { describe, it, expect } from 'vitest'
import { dshWebLine } from './dshWeb'

describe('dshWebLine', () => {
  it('runs the program with & in PowerShell, single quotes doubled', () => {
    expect(dshWebLine('C:\\Program Files\\PowerShell\\7\\pwsh.exe', "C:\\Users\\o'neil\\npm\\dsh.cmd")).toBe("& 'C:\\Users\\o''neil\\npm\\dsh.cmd' web")
    expect(dshWebLine('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\a b\\dsh.cmd')).toBe("& 'C:\\a b\\dsh.cmd' web")
    expect(dshWebLine('PWSH.EXE', 'C:\\dsh.cmd')).toBe("& 'C:\\dsh.cmd' web")
  })

  it('quotes the program in double quotes in cmd.exe', () => {
    expect(dshWebLine('C:\\Windows\\System32\\cmd.exe', 'C:\\a b\\dsh.cmd')).toBe('"C:\\a b\\dsh.cmd" web')
    expect(dshWebLine('cmd.exe', 'C:\\dsh.cmd')).toBe('"C:\\dsh.cmd" web')
  })

  it('quotes it in single quotes in a POSIX shell, a quote in the path closed and escaped', () => {
    expect(dshWebLine('/bin/zsh', '/home/me/.npm-global/bin/dsh')).toBe("'/home/me/.npm-global/bin/dsh' web")
    expect(dshWebLine('/bin/bash', "/home/o'neil/my bin/dsh")).toBe("'/home/o'\\''neil/my bin/dsh' web")
  })
})
