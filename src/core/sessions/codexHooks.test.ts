import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { codexHookArgs, codexHookHash, type CodexHook } from './codexHooks'
import { captureCommand } from './statusline'
import { windowsSpawn } from './windowsExecutable'

// The hooks of a Codex session (enforce design §5, Mobile M3b design §4.1) and their trust ride on `-c`, written nowhere
describe('codexHookArgs', () => {
  const spike = 'node "C:/s/hook.cjs" "C:/s/log.jsonl"'
  const HASH = 'sha256:c01926dea9a2db8c011fad4e33a4fe1b671220120abda117602bfaa230947b79'
  const pre = (command: string): CodexHook => ({ event: 'PreToolUse', command })
  const both = (command: string): CodexHook[] => [pre(`${command} codex`), { event: 'PermissionRequest', command }]
  const values = (args: string[]): string[] => args.filter((_, i) => i % 2 === 1)

  it('builds the hook and its trust as the measured spike did', () => {
    // The spike's own method (Python json.dumps sort_keys, compact, ensure_ascii=False), computed 2026-10-27; Codex 0.160
    // ran the hook it trusted with it
    expect(codexHookHash('PreToolUse', spike)).toBe(HASH)
    expect(codexHookArgs({ hooks: [pre(spike)], platform: 'win32' })).toEqual([
      '-c',
      `hooks.PreToolUse=[ {matcher='*',hooks=[{type='command',command='''${spike}''',timeout=10}]} ]`,
      '-c',
      `hooks.state={ 'C:\\<session-flags>\\config.toml:pre_tool_use:0:0'={trusted_hash='${HASH}'},'C:\\<session-flags>/config.toml:pre_tool_use:0:0'={trusted_hash='${HASH}'} }`
    ])
  })

  it('gives both hooks one state', () => {
    const args = codexHookArgs({ hooks: both('node x.cjs'), platform: 'linux' })
    expect(args.filter((_, i) => i % 2 === 0)).toEqual(['-c', '-c', '-c'])
    expect(values(args).map((v) => v.slice(0, v.indexOf('=')))).toEqual(['hooks.PreToolUse', 'hooks.PermissionRequest', 'hooks.state'])
    const hashes = both('node x.cjs').map((h) => codexHookHash(h.event, h.command))
    expect(new Set(hashes).size).toBe(2)
    expect(values(args)[2]).toBe(
      `hooks.state={ '/<session-flags>/config.toml:pre_tool_use:0:0'={trusted_hash='${hashes[0]}'},'/<session-flags>/config.toml:permission_request:0:0'={trusted_hash='${hashes[1]}'} }`
    )
  })

  it('is nothing for no hooks', () => expect(codexHookArgs({ hooks: [], platform: 'win32' })).toEqual([]))

  it('passes both Windows sources and one elsewhere', () => {
    const keys = (platform: NodeJS.Platform): string[] =>
      [...codexHookArgs({ hooks: [pre(spike)], platform })[3].matchAll(/'([^']+)'=/g)].map((m) => m[1])
    expect(keys('win32')).toEqual(['C:\\<session-flags>\\config.toml:pre_tool_use:0:0', 'C:\\<session-flags>/config.toml:pre_tool_use:0:0'])
    expect(keys('darwin')).toEqual(['/<session-flags>/config.toml:pre_tool_use:0:0'])
    expect(keys('linux')).toEqual(['/<session-flags>/config.toml:pre_tool_use:0:0'])
  })

  it('hashes a command with non-ASCII and escaped characters the way the spike’s JSON does', () => {
    // json.dumps(..., ensure_ascii=False) keeps Hangul as it is and escapes `"` and `\` as JSON does (computed 2026-10-27)
    expect(codexHookHash('PreToolUse', '"C:\\사용자\\astera-host.exe" "C:\\p\\astera-enforce-hook.cjs" codex')).toBe(
      'sha256:c46aa67b20f01c934c4f41890e358e6c9ffc6eca397c1be872522764bc50a1b9'
    )
  })

  it('escapes only a command a literal string cannot hold', () => {
    const command = (c: string): string => /command=(.*),timeout/s.exec(codexHookArgs({ hooks: [pre(c)], platform: 'linux' })[1])![1]
    expect(command("C:'/rt/a.exe' 'C:/p/h.cjs'")).toBe("'''C:'/rt/a.exe' 'C:/p/h.cjs''''")
    expect(command("a '''b''' \\c")).toBe('"a \'\'\'b\'\'\' \\\\c"')
    expect(command('a\t"b"')).toBe('"a\\u0009\\"b\\""')
  })

  it('holds no double quote in a Windows command, and is quoted whole', () => {
    const args = values(codexHookArgs({ hooks: both(captureCommand('C:/a b/astera-host.exe', 'C:/a b/x.cjs')), platform: 'win32' }))
    for (const a of args) {
      expect(a).not.toContain('"')
      expect(a).toContain(' ')
    }
  })

  // npm puts a `codex.cmd` on PATH, which cmd.exe runs. node-pty quotes an argument for its spaces alone, so one with a
  // double quote and no space went unquoted, and its `<session-flags>` was read as a redirection: codex did not start at
  // all (measured 2026-12-30)
  it.runIf(process.platform === 'win32')('reaches a program behind a .cmd shim as it was given', () => {
    const top = mkdtempSync(path.join(os.tmpdir(), 'codex-hooks-'))
    try {
      const dir = path.join(top, 'shim dir')
      const out = path.join(top, 'got.json')
      mkdirSync(dir)
      writeFileSync(path.join(dir, 'show.cjs'), `require('fs').writeFileSync(process.env.SHOW_OUT, JSON.stringify(process.argv.slice(2)))`)
      writeFileSync(path.join(dir, 'codex.cmd'), `@ECHO off\r\nSETLOCAL\r\nendLocal & "${process.execPath}"  "%~dp0\\show.cjs" %*\r\n`)
      const args = ['--no-daemon', ...codexHookArgs({ hooks: both(captureCommand('C:/a b/astera-host.exe', 'C:/사용자/x.cjs')), platform: 'win32' }), 'resume', 'id']
      const cmd = windowsSpawn('codex', args, () => path.join(dir, 'codex.cmd'))
      const { argsToCommandLine } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent') as { argsToCommandLine(file: string, args: string[]): string }
      const line = argsToCommandLine('', cmd.args as string[]).trimStart()
      const ran = spawnSync(cmd.file, [line], { env: { ...process.env, SHOW_OUT: out }, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true })
      expect(ran.stderr).toBe('')
      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(args)
    } finally {
      rmSync(top, { recursive: true, force: true })
    }
  })
})
