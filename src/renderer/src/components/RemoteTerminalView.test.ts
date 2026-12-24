// Source pins for a server shell in the remote terminal view (server terminal design 1.3): it types and sizes through the
// terminals commands, through the same coalescer a session uses (which cuts a long paste at SESSION_INPUT_MAX, in order),
// and drops what is typed while its link is down rather than sending it later. A session's commands are as they were.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RemoteTerminalView.tsx'), 'utf8')

describe('RemoteTerminalView for a server shell', () => {
  it('types and sizes a shell through the terminals commands, by the same coalescer', () => {
    expect(src).toContain("'terminals-input'")
    expect(src).toContain("'terminals-resize'")
    expect(src).toMatch(/new InputCoalescer\(\(data\) => remoteCall\(runtimeId, commands\.input/)
  })
  it('keeps the session commands', () => {
    expect(src).toContain("'sessions-input'")
    expect(src).toContain("'sessions-resize'")
  })
  it('drops what is typed while a shell is reconnecting, before the coalescer', () => {
    expect(src).toMatch(/const accepts = \(\): boolean => !readOnlyRef\.current && !\(shellRef\.current !== undefined && reconnectingRef\.current\)/)
    const typed = src.slice(src.indexOf('const typed = term.onData'))
    expect(typed.slice(0, 120)).toContain('if (accepts()) input.push(d)')
    expect(src).toContain("if (accepts()) input.push('\\x1b\\r')")
    expect(src).toContain('if (text && accepts()) term.paste(text)')
  })
  // A shell's stream is the server's link: its drop and its return are the link store's, so the tab's dot, a close held
  // while it was down, and a restore that failed all follow it (server terminal design 1.3)
  it("tells the link store when a shell's stream drops and comes back", () => {
    expect(src).toContain('noteServerAnswer(runtimeId, true)')
    expect(src).toContain('noteServerAnswer(runtimeId, false)')
    expect(src).toMatch(/if \(shellRef\.current === undefined\) return[\s\S]{0,300}noteServerAnswer/)
  })
  // Final review I1: what was queued for a shell before its link dropped is not typed after it comes back
  it("empties a shell's queued input when its link drops or it ends, and after a lost send", () => {
    expect(src).toMatch(/new InputCoalescer\([\s\S]{0,250}dropAfterFailure: shellRef\.current !== undefined/)
    expect(src).toMatch(/if \(shellRef\.current !== undefined && \(banner\?\.kind === 'reconnecting' \|\| banner\?\.kind === 'gone' \|\| banner\?\.kind === 'shellGone' \|\| banner\?\.kind === 'ended'\)\) inputRef\.current\?\.clear\(\)/)
  })
  // Final review I4: a restored tab whose shell ended long ago has no stream to say so; the tab's own end says it
  it("says a shell's end from the tab when the stream cannot", () => {
    expect(src).toContain('ended?: ShellEnd | null')
    expect(src).toMatch(/useState<Banner>\(\(\) => bannerOfEnd\(shell\?\.ended \?\? null\)\)/)
  })
  it('tells the tab how its shell ended', () => {
    expect(src).toContain("shellRef.current?.onEnded({ kind: 'gone' })")
    // Said as a restart only when the server no longer has the pty; otherwise the reason, as a session's tab says it
    expect(src).toMatch(/if \(shellGoneByRestart\(e\.code\)\) setBanner\(\{ kind: 'shellGone' \}\)\s*else setBanner\(\{ kind: 'gone', message: e\.message \}\)/)
    expect(src).toContain("shellRef.current?.onEnded({ kind: 'exit', code: e.code })")
  })
})

// Remote preview design §7.2: every web address in a remote terminal is a link; a path stays plain text (D8.2)
describe('RemoteTerminalView links', () => {
  it('makes web addresses links when it is told where they go, and never resolves a path', () => {
    expect(src).toMatch(/const unlink = onOpenUrlRef\.current \? attachConsoleLinks\(term, \{ onUrl: \(url, ev\) => onOpenUrlRef\.current\?\.\(url, ev\) \}\) : null/)
    const attach = src.slice(src.indexOf('attachConsoleLinks(term'), src.indexOf('attachConsoleLinks(term') + 200)
    expect(attach).not.toContain('resolvePath')
    expect(attach).not.toContain('onOpenFile')
    expect(src).toContain('unlink?.()')
  })
  it('opens nothing from an OSC 8 hyperlink when it was told nothing', () => {
    expect(src).toContain('linkHandler: { activate: () => {} }')
  })
})
