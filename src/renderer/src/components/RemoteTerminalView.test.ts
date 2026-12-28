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
  // Final review: a stream that ended "reconnecting" because another computer answered was told as the link's return, so
  // the lock of the files left for a moment and "Last read" gave a time at which nothing was read
  it('a stream given up is not the link’s return, and says why to the link store', () => {
    expect(src).toMatch(/if \(!now && wasReconnecting\.current && banner\?\.kind !== 'gone'\) noteServerAnswer\(runtimeId, false\)/)
    expect(src).toMatch(/if \(outcome === 'final'\) \{\s*noteServerCode\(runtimeId, e\.code, e\.reason\)/)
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
    expect(src).toMatch(/if \(shellGoneByRestart\(e\.code\)\) setBanner\(\{ kind: 'shellGone' \}\)\s*else setBanner\(\{ kind: 'gone', message: goneWhy \}\)/)
    // Another computer at the address, or a pairing taken back, in the app's words
    expect(src).toMatch(/const goneWhy = linkLine\(e\.code, t as never, e\.reason\) \?\? e\.message/)
    expect(src).toContain("shellRef.current?.onEnded({ kind: 'exit', code: e.code })")
  })
})

// Remote preview design §7.2: every web address in a remote terminal is a link. A path is the Runtime's (D8.2): this
// computer never resolves one itself, and since the remote render and outputs design (§7.8) the Runtime may
describe('RemoteTerminalView links', () => {
  it('makes web addresses links when it is told where they go, and never resolves a path on this computer', () => {
    expect(src).toMatch(/const unlink = onOpenUrlRef\.current\s*\? attachConsoleLinks\(term, \{\s*onUrl: \(url, ev\) => onOpenUrlRef\.current\?\.\(url, ev\),/)
    // no local path helper anywhere in the view: what resolves is the prop, which asks the Runtime
    expect(src).not.toMatch(/window\.api\.files|resolveLink/)
    expect(src).toContain('unlink?.()')
  })
  it('opens nothing from an OSC 8 hyperlink when it was told nothing', () => {
    expect(src).toContain('linkHandler: { activate: () => {} }')
  })
})

// Remote render and outputs design §7.8: a path printed here opens when the Runtime resolves it into the session's project
describe('RemoteTerminalView, path links', () => {
  it('gives the link provider a resolver and a file opener when it has them, and never a folder opener', () => {
    expect(src).toMatch(/attachConsoleLinks\(term, \{[\s\S]{0,400}resolvePath: [\s\S]{0,200}onOpenFile: /)
    expect(src).not.toMatch(/onOpenFolder/)
  })
  // The provider is attached once, when the terminal is made: what resolves and what opens are read when asked, so a
  // project list that arrives later still makes the paths links
  it('reads the resolver and the opener when a path is asked about, not when the terminal is made', () => {
    expect(src).toMatch(/resolvePath: \(target\) => resolvePathRef\.current\?\.\(target\) \?\? Promise\.resolve\(null\)/)
    expect(src).toMatch(/onOpenFile: \(rel, at\) => onOpenFileRef\.current\?\.\(rel, at\)/)
    expect(src).toMatch(/resolvePathRef\.current = resolvePath/)
    expect(src).toMatch(/onOpenFileRef\.current = onOpenFile/)
  })
  it('takes both as props', () => {
    expect(src).toMatch(/resolvePath\?: \(target: string\) => Promise<string \| null>/)
    expect(src).toMatch(/onOpenFile\?: \(rel: string, at: \{ line\?: number; col\?: number \}\) => void/)
  })
})
