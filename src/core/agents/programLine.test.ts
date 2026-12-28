// An account's sign-in tab types its agent's sign-in command (DeepSeek's `dsh web`, Hermes's `hermes model`): the line is
// written for the shell that tab runs, so a path with spaces or quotes runs as that one program.
import { describe, it, expect } from 'vitest'
import { programLine } from './programLine'

describe('programLine', () => {
  it('runs the program with & in PowerShell, single quotes doubled', () => {
    expect(programLine('C:\\Program Files\\PowerShell\\7\\pwsh.exe', "C:\\Users\\o'neil\\npm\\dsh.cmd", ['web'])).toBe("& 'C:\\Users\\o''neil\\npm\\dsh.cmd' web")
    expect(programLine('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\a b\\hermes.exe', ['model'])).toBe("& 'C:\\a b\\hermes.exe' model")
    expect(programLine('PWSH.EXE', 'C:\\dsh.cmd', ['web'])).toBe("& 'C:\\dsh.cmd' web")
  })

  it('quotes the program in double quotes in cmd.exe', () => {
    expect(programLine('C:\\Windows\\System32\\cmd.exe', 'C:\\a b\\dsh.cmd', ['web'])).toBe('"C:\\a b\\dsh.cmd" web')
    expect(programLine('cmd.exe', 'C:\\hermes.exe', ['model'])).toBe('"C:\\hermes.exe" model')
  })

  it('quotes it in single quotes in a POSIX shell, a quote in the path closed and escaped', () => {
    expect(programLine('/bin/zsh', '/home/me/.local/bin/hermes', ['model'])).toBe("'/home/me/.local/bin/hermes' model")
    expect(programLine('/bin/bash', "/home/o'neil/my bin/dsh", ['web'])).toBe("'/home/o'\\''neil/my bin/dsh' web")
  })

  it('takes arguments that are plain words only, which no shell reads otherwise', () => {
    expect(programLine('/bin/bash', '/x/hermes', ['model', '--help'])).toBe("'/x/hermes' model --help")
    expect(programLine('/bin/bash', '/x/hermes', [])).toBe("'/x/hermes'")
    for (const bad of ['a b', '$(rm)', "o'neil", '&x', ''])
      expect(() => programLine('/bin/bash', '/x/hermes', [bad]), bad).toThrow()
  })
})
