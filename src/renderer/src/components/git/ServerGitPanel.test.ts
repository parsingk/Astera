// Remote workspace screens design §2.7: a server project's Git view is its branch, its head and its changes against the
// last commit, nothing that writes.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ServerGitStatus } from '../../../../core/remote/serverGit'
import type { ServerAnswer, ServerChanges, ServerSource } from '../../lib/serverSource'

// The commit box names the platform's key from window.api
vi.stubGlobal('window', { api: { platform: 'win32' } })
const { ServerGitFailure, ServerGitPanel, serverGitFailure } = await import('./ServerGitPanel')

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const never = <T,>(): Promise<T> => new Promise<T>(() => {})
const root = { kind: 'remote' as const, runtimeId: 'rt', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const source: ServerSource = { root, list: never, read: never, write: never, find: never, search: never, changes: never, diff: never, image: never, mkdir: never, rename: never, rm: never, history: never, restore: never, watch: never, gitStatus: never, gitDiff: never, gitAmendInfo: never, gitStage: never, gitUnstage: never, gitDiscard: never, gitCommit: never, gitFetch: never, gitPull: never, gitPush: never }
const draw = (initial: ServerAnswer<ServerChanges>): string =>
  renderToStaticMarkup(React.createElement(ServerGitPanel, { root, source, refreshKey: 0, mode: 'old', onOpenDiff: () => {}, onOpenGitDiff: () => {}, onOpenTerminal: () => {}, initial }))

describe('ServerGitPanel', () => {
  it('shows the branch, the short head and each change with its letter and counts, and the note', () => {
    const html = draw({
      ok: true,
      value: { git: { branch: 'main', head: 'abc1234def', files: [{ id: 'f1', path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }], total: 1 } }
    })
    expect(html).toContain('main')
    expect(html).toContain('abc1234')
    expect(html).not.toContain('abc1234d')
    expect(html).toContain('a.ts')
    expect(html).toContain('src/')
    expect(html).toMatch(/>M</)
    expect(html).toContain('+2')
    expect(html).toContain('−1')
    expect(html).toContain('workspace.server.git.note')
    expect(html).not.toMatch(/git\.(stage|commit|history|unstage|discard)/)
  })
  it('says a folder that is not a repository is not one', () => {
    expect(draw({ ok: true, value: { git: null, reason: 'not-a-repository' } })).toContain('workspace.server.git.notRepo')
  })
  it('says Git could not be read for any other reason', () => {
    expect(draw({ ok: true, value: { git: null, reason: 'git-failed' } })).toContain('workspace.server.git.failed')
    expect(draw({ ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } })).toContain('workspace.server.picker.offline')
  })
  it("keeps the folder cell for a file at the top, so every row's counts and letter line up at the right", () => {
    const html = draw({ ok: true, value: { git: { branch: 'main', head: 'abc1234def', files: [{ id: 'g', path: 'gone.txt', status: 'deleted', additions: 0, deletions: 1 }], total: 1 } } })
    expect(html).toMatch(/<span class="server-git-name">gone\.txt<\/span><span class="server-git-dir"><\/span>/)
  })
})

// Server Git writes (design Part 2): on a pairing whose Runtime serves git-*, the view stages, commits, pulls and pushes
const status = (over: Partial<ServerGitStatus> = {}): ServerGitStatus => ({
  branch: 'main',
  head: 'abc1234def',
  upstream: 'origin/main',
  ahead: 1,
  behind: 0,
  entries: [
    { path: 'src/a.ts', index: 'modified', worktree: null },
    { path: 'b.txt', index: null, worktree: 'modified' }
  ],
  total: 2,
  operation: null,
  remotes: ['origin'],
  subfolder: false,
  outsideStaged: 0,
  outsideConflicts: 0,
  ...over
})
const drawGit = (p: Record<string, unknown> = {}, s: ServerGitStatus = status()): string =>
  renderToStaticMarkup(
    React.createElement(ServerGitPanel, {
      root,
      source,
      refreshKey: 0,
      mode: 'write',
      onOpenDiff: () => {},
      onOpenGitDiff: () => {},
      onOpenTerminal: () => {},
      initialStatus: { ok: true, value: { status: s } },
      ...p
    } as never)
  )
/** Text as the markup writes it: quotes escaped. */
const q = (text: string): string => text.replace(/"/g, '&quot;')
/** The button whose text holds `label`, from its opening tag to its end. */
const buttonOf = (html: string, label: string): string => {
  const at = html.indexOf(label)
  expect(at).toBeGreaterThan(-1)
  return html.slice(html.lastIndexOf('<button', at), html.indexOf('</button>', at))
}

describe('ServerGitPanel with Git writes', () => {
  it("draws the mockup's view on a full-control pairing", () => {
    const html = drawGit()
    expect(html).toContain('serverGit.fetch')
    expect(buttonOf(html, 'serverGit.pull')).toContain('↓0')
    expect(buttonOf(html, 'serverGit.push')).toContain('↑1')
    expect(html).toContain('git.working.staged')
    expect(html).toContain('git.working.unstaged')
    expect(html).toContain('a.ts')
    expect(html).toContain('b.txt')
    expect(html).toContain('git-act')
    expect(html).toContain('git-commit-btn')
    expect(html).toContain('serverGit.note')
    expect(buttonOf(html, 'serverGit.terminal')).toContain('server-git-link')
    expect(html).not.toContain('workspace.server.git.note')
    expect(html).not.toContain('git.commit.pushAfter')
  })
  it('a read-only pairing lists and diffs with no button', () => {
    const html = drawGit({ mode: 'read' })
    expect(html).toContain('a.ts')
    expect(html).not.toContain('serverGit.fetch')
    expect(html).not.toContain('git-act')
    expect(html).not.toContain('git-commit')
    expect(html).toContain('serverGit.readOnly')
    expect(html).not.toContain('serverGit.note')
  })
  it('an older server keeps the view it had and says to update', () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerGitPanel, {
        root,
        source,
        refreshKey: 0,
        mode: 'old',
        onOpenDiff: () => {},
        onOpenGitDiff: () => {},
        onOpenTerminal: () => {},
        initial: { ok: true, value: { git: { branch: 'main', head: 'abc1234def', files: [{ id: 'f1', path: 'src/a.ts', status: 'modified' }], total: 1 } } }
      })
    )
    expect(html).toContain('server-git-files')
    expect(html).toContain('workspace.server.git.note')
    expect(html).toContain('serverGit.update')
    expect(html).not.toContain('serverGit.fetch')
  })
  // Final review (declined to judge, ruled a fix): updating the server lets a read-only pairing commit nothing, so it
  // hears why instead
  it('an older server on a read-only pairing says the pairing is read-only, not to update', () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerGitPanel, {
        root,
        source,
        refreshKey: 0,
        mode: 'old-read',
        onOpenDiff: () => {},
        onOpenGitDiff: () => {},
        onOpenTerminal: () => {},
        initial: { ok: true, value: { git: { branch: 'main', head: 'abc1234def', files: [], total: 0 } } }
      })
    )
    expect(html).toContain('workspace.server.git.note')
    expect(html).toContain('serverGit.readOnly')
    expect(html).not.toContain('serverGit.update')
  })
  it('a merge with a conflict shows its band and the commit box says why it is off', () => {
    const html = drawGit({}, status({ entries: [{ path: 'c.txt', index: 'conflicted', worktree: 'conflicted' }], total: 1, operation: { kind: 'merge' } }))
    expect(html).toContain(q('serverGit.op.merge{"count":1}'))
    expect(html).toContain('git.working.conflicted')
    expect(html).toContain('serverGit.commit.conflicts')
    expect(buttonOf(html, 'git.commit.button')).toContain('disabled')
  })
  it("a subfolder project's pull is off with its reason", () => {
    const pull = buttonOf(drawGit({}, status({ subfolder: true })), 'serverGit.pull')
    expect(pull).toContain('disabled')
    expect(pull).toContain('title="serverGit.off.pullSubfolder"')
  })
  it('no upstream and two remotes: pull and push are off, each saying why', () => {
    const html = drawGit({}, status({ upstream: null, ahead: null, behind: null, remotes: ['origin', 'fork'] }))
    expect(buttonOf(html, 'serverGit.pull')).toContain('title="serverGit.off.pullNoUpstream"')
    expect(buttonOf(html, 'serverGit.push')).toContain('title="serverGit.off.pushNoUpstream"')
    expect(buttonOf(html, 'serverGit.pull')).not.toContain('↓')
  })
  it('no terminal link where no server terminal can open', () => {
    const html = drawGit({ onOpenTerminal: null }, status({ operation: { kind: 'rebase', branch: 'main', step: 1, total: 2 } }))
    expect(html).toContain('serverGit.note')
    expect(html).toContain('serverGit.op.rebase')
    expect(html).not.toContain('server-git-link')
  })
  it('says a folder that is not a repository is not one', () => {
    const html = drawGit({ initialStatus: { ok: false, failure: { status: 409, code: 'NOT_A_REPOSITORY', message: 'project p1 is not in a git repository', offline: false } } })
    expect(html).toContain('workspace.server.git.notRepo')
    expect(html).not.toContain('serverGit.fetch')
  })
})

describe('ServerGitFailure', () => {
  const draw = (p: Record<string, unknown>): string =>
    renderToStaticMarkup(React.createElement(ServerGitFailure, { serverName: 'build-box', onOpenTerminal: () => {}, onDismiss: () => {}, ...p } as never))
  it('a push without credentials names the server and the remote, shows git, links the terminal and says nothing was sent', () => {
    const html = draw({ failure: { kind: 'credential', action: 'serverGit.push', remote: 'origin', output: 'fatal: could not read Username' } })
    expect(html).toContain(q('serverGit.fail.credential{"server":"build-box","remote":"origin","action":"serverGit.push"}'))
    expect(html).toContain('fatal: could not read Username')
    expect(buttonOf(html, 'serverGit.fail.login')).toContain('server-git-link')
    expect(html).toContain('serverGit.fail.notSent')
  })
  it('no Git identity points to the terminal', () => {
    const html = draw({ failure: { kind: 'identity', action: 'git.commit.button', remote: '', output: 'Please tell me who you are' } })
    expect(html).toContain('serverGit.fail.identity')
    expect(buttonOf(html, 'serverGit.terminal')).toContain('server-git-link')
  })
  it("any other failure shows git's words and the terminal link", () => {
    const html = draw({ failure: { kind: 'other', action: 'serverGit.pull', remote: '', output: 'error: Your local changes would be overwritten' } })
    expect(html).toContain(q('serverGit.fail.other{"action":"serverGit.pull"}'))
    expect(html).toContain('error: Your local changes would be overwritten')
    expect(html).toContain('server-git-link')
  })
  // Remote short resources design §5.6: one sentence, git's words below, and the terminal to make room from
  it('a write on a full disk says so in one sentence, with git’s words and the terminal link', () => {
    const html = draw({ failure: { kind: 'diskFull', action: 'git.commit.button', remote: '', output: 'fatal: unable to write new index file: No space left on device' } })
    expect(html).toContain('<p class="git-write-error-text">remote.diskFull</p>')
    expect(html).not.toContain('serverGit.fail.other')
    expect(html).toContain('No space left on device')
    expect(buttonOf(html, 'serverGit.terminal')).toContain('server-git-link')
  })
  it('a file too large to keep a copy of is named', () => {
    const html = draw({ failure: { kind: 'tooLarge', action: 'git.file.discard', remote: '', output: '', path: 'big.bin' } })
    expect(html).toContain(q('serverGit.discard.tooLarge{"file":"big.bin"}'))
  })
  it('files too large together to keep copies of are said as a whole', () => {
    const html = draw({ failure: { kind: 'tooLarge', action: 'git.file.discard', remote: '', output: '', path: '' } })
    expect(html).toContain('serverGit.discard.tooLargeAll')
    expect(html).not.toContain('serverGit.discard.tooLarge{')
  })
  it('without a terminal the links are not drawn', () => {
    const html = draw({ onOpenTerminal: null, failure: { kind: 'credential', action: 'serverGit.fetch', remote: 'origin', output: 'x' } })
    expect(html).not.toContain('server-git-link')
    expect(html).toContain('serverGit.fail.notSent')
  })
})

// Real check (server Git writes): in the bottom panel the local list's layout squeezed the rows to nothing under the hint
// and the commit box. Final review: letting the rows grow instead pushed the commit box past hundreds of rows. Looked at
// in Electron at 600 and 300 px with 60 changes and at 420 px with 2: the list scrolls inside and the box stays in sight;
// a panel too short for both keeps a few rows and scrolls the view.
describe('ServerGitPanel layout', () => {
  const css = readFileSync(fileURLToPath(new URL('../../styles.css', import.meta.url)), 'utf8')
  it('scrolls the list inside, above the hint and the commit box, with a floor of a few rows', () => {
    expect(css).toMatch(/\.server-git \{[^}]*overflow: auto/)
    expect(css).toMatch(/\.server-git \.git-details \{ flex: 1 1 0; min-height: auto; \}/)
    expect(css).toMatch(/\.server-git \.git-files \{ flex: 1 1 0; min-height: 96px; overflow-y: auto; \}/)
  })
  it("styles the diff tab's side line", () => {
    expect(css).toMatch(/\.server-diff-side \{[^}]*padding/)
  })
})

describe('serverGitFailure', () => {
  const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)
  const s = status({ remotes: ['origin', 'web'] })
  const failed = (reason: string, output: string) => ({ ok: true as const, value: { ok: false as const, reason: reason as never, output } })
  // Real check: a pull that stopped on a conflict also showed "Pull 하지 못했습니다" with git's words, which filled the
  // panel and pushed the band and the conflict list out of sight
  it('shows nothing for a write that stopped on conflicts: the band and the conflict list say it', () => {
    expect(serverGitFailure('pull', failed('conflicts', 'CONFLICT (content): Merge conflict in README.md'), s, t)).toBeNull()
  })
  it('a fetch without credentials names only the remote that refused', () => {
    expect(serverGitFailure('fetch', failed('failed', "fatal: could not read Username for 'http://h'\nerror: Could not fetch web"), s, t)).toMatchObject({ kind: 'credential', remote: 'web', action: 'serverGit.fetch' })
  })
  it("a credential line from a write that reaches no remote reads as git's own words", () => {
    expect(serverGitFailure('commit', failed('failed', 'Authentication failed'), s, t)).toMatchObject({ kind: 'other', action: 'git.commit.button' })
  })
  it("says the link's state or the view's own copy for a refusal, and names a file too large to keep", () => {
    const refusal = (code: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, failure: { status: 409, code, message: 'english', offline: false, ...extra } })
    expect(serverGitFailure('push', refusal('NO_UPSTREAM'), s, t)).toMatchObject({ kind: 'other', output: 'serverGit.off.pushNoUpstream' })
    expect(serverGitFailure('pull', refusal('NO_UPSTREAM'), s, t)).toMatchObject({ output: 'serverGit.off.pullNoUpstream' })
    expect(serverGitFailure('discard', refusal('TOO_LARGE', { status: 413, path: 'big.bin' }), s, t)).toMatchObject({ kind: 'tooLarge', path: 'big.bin' })
    expect(serverGitFailure('fetch', { ok: false, failure: { status: 503, code: 'RUNTIME_OFFLINE', message: 'down', offline: true } }, s, t)).toMatchObject({ output: 'workspace.server.picker.offline' })
    expect(serverGitFailure('stage', refusal('ODD'), s, t)).toMatchObject({ output: 'english' })
    // Final review (Minor): these came through as the Host's English sentence in every language
    expect(serverGitFailure('commit', refusal('OPERATION_IN_PROGRESS'), s, t)).toMatchObject({ output: 'serverGit.fail.operation' })
    expect(serverGitFailure('discard', refusal('DISCARD_OUTSIDE_FOLDER'), s, t)).toMatchObject({ output: 'serverGit.discard.outside' })
    expect(serverGitFailure('stage', refusal('PATH_REFUSED'), s, t)).toMatchObject({ output: 'serverGit.fail.path' })
    expect(serverGitFailure('stage', refusal('GIT_FAILED'), s, t)).toMatchObject({ output: 'serverGit.fail.git' })
    expect(serverGitFailure('push', refusal('RUNTIME_OUTCOME_UNKNOWN'), s, t)).toMatchObject({ output: 'serverGit.fail.unknown' })
    expect(serverGitFailure('stage', refusal('NOT_A_REPOSITORY'), s, t)).toMatchObject({ output: 'workspace.server.git.notRepo' })
    expect(serverGitFailure('stage', refusal('RUNTIME_PERMISSION_DENIED'), s, t)).toMatchObject({ output: 'serverGit.readOnly' })
    expect(serverGitFailure('stage', { ok: true, value: { ok: true } }, s, t)).toBeNull()
    // Remote short resources design §5.6: git's own words for a full disk, or the remote's own refusal, are one kind
    expect(serverGitFailure('commit', failed('failed', 'fatal: unable to write new index file: No space left on device'), s, t)).toEqual({
      kind: 'diskFull',
      action: 'git.commit.button',
      remote: '',
      output: 'fatal: unable to write new index file: No space left on device'
    })
    expect(serverGitFailure('discard', refusal('DISK_FULL'), s, t)).toMatchObject({ kind: 'diskFull', output: '' })
    expect(serverGitFailure('discard', { ok: false, failure: { status: 409, code: 'FILE_FAILED', message: '"a.txt" could not be read or written (ENOSPC)', offline: false } }, s, t)).toMatchObject({ kind: 'diskFull', output: '' })
  })
})

describe('ServerGitPanel commit during a merge', () => {
  const view = readFileSync(fileURLToPath(new URL('./ServerGitPanel.tsx', import.meta.url)), 'utf8')
  it('tells the commit box a merge waits for its commit', () => {
    expect(view).toMatch(/merging=\{band\?\.kind === 'mergeReady'\}/)
  })
})

describe('ServerGitPanel reads', () => {
  const view = readFileSync(fileURLToPath(new URL('./ServerGitPanel.tsx', import.meta.url)), 'utf8')
  const reads = view.slice(view.indexOf('function useReads'), view.indexOf('function ServerChangesView'))
  // Final review (declined to judge, ruled a fix): every watch answer and focus was a git status of its own
  it('reads one at a time, the asks that come meanwhile making one more read, and a new project at once', () => {
    expect(reads).toMatch(/coalesce\(\(\) => onceRef\.current\(\)\)/)
    expect(reads).toMatch(/setAnswer\(null\)\s*void reader\(true\)/)
    expect(reads).not.toMatch(/void readRef\.current\(\)/)
  })
})

