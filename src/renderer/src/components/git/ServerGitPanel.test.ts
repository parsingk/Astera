// Remote workspace screens design §2.7: a server project's Git view is its branch, its head and its changes against the
// last commit, nothing that writes.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ServerGitPanel } from './ServerGitPanel'
import type { ServerAnswer, ServerChanges, ServerSource } from '../../lib/serverSource'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const never = <T,>(): Promise<T> => new Promise<T>(() => {})
const root = { kind: 'remote' as const, runtimeId: 'rt', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const source: ServerSource = { root, list: never, read: never, write: never, find: never, search: never, changes: never, diff: never, image: never, mkdir: never, rename: never, rm: never, history: never, restore: never, watch: never, gitStatus: never, gitDiff: never, gitAmendInfo: never, gitStage: never, gitUnstage: never, gitDiscard: never, gitCommit: never, gitFetch: never, gitPull: never, gitPush: never }
const draw = (initial: ServerAnswer<ServerChanges>): string =>
  renderToStaticMarkup(React.createElement(ServerGitPanel, { root, source, refreshKey: 0, onOpenDiff: () => {}, initial }))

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
