import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GitWriteFailure } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))
const { GitWriteError } = await import('./GitWriteError')

const render = (reason: GitWriteFailure, output = '', retry = true): string =>
  renderToStaticMarkup(React.createElement(GitWriteError, { reply: { ok: false, reason, output }, onRetry: retry ? () => {} : undefined, onDismiss: () => {} }))

describe('GitWriteError', () => {
  it('says why by the reason and shows git output when there is some', () => {
    expect(render('locked', 'fatal: Unable to create index.lock')).toContain('git.write.locked')
    expect(render('locked', 'fatal: Unable to create index.lock')).toContain('<pre')
    expect(render('split')).toContain('git.write.split')
    expect(render('split')).not.toContain('<pre')
    expect(render('failed', 'error: patch failed')).toContain('error: patch failed')
  })
  it('shows the two config commands for a missing identity, with the translated placeholders', () => {
    const html = render('identity', 'Author identity unknown')
    expect(html).toContain('git config --global user.name &quot;git.write.identityName&quot;')
    expect(html).toContain('git config --global user.email &quot;git.write.identityEmail&quot;')
  })
  it('says a repository cannot be reached, and offers a retry', () => {
    expect(render('unreachable')).toContain('git.write.unreachable')
    expect(render('unreachable')).toContain('git.write.retry')
  })
  it('says rejected with no retry, exists with no retry', () => {
    expect(render('rejected', '! refs/heads/main:refs/heads/main [rejected] (fetch first)')).toContain('git.write.rejected')
    expect(render('rejected')).not.toContain('git.write.retry')
    expect(render('exists')).toContain('git.write.exists')
    expect(render('exists')).not.toContain('git.write.retry')
  })
  it('offers no 다시 시도 for conflicts, moved or markers', () => {
    expect(render('conflicts', 'CONFLICT (content): Merge conflict in a.txt')).toContain('git.write.conflicts')
    expect(render('conflicts')).not.toContain('git.write.retry')
    expect(render('moved')).toContain('git.write.moved')
    expect(render('moved')).not.toContain('git.write.retry')
    expect(render('markers')).toContain('git.write.markers')
    expect(render('markers')).not.toContain('git.write.retry')
  })
  it('says a hand edit or an empty pick, offering no retry', () => {
    expect(render('edited')).toContain('git.write.edited')
    expect(render('edited')).not.toContain('git.write.retry')
    expect(render('empty', 'The previous cherry-pick is now empty')).toContain('git.write.empty')
    expect(render('empty')).not.toContain('git.write.retry')
  })
  it('says nothing was there to stash, with no retry', () => {
    expect(render('nothing')).toContain('git.write.nothing')
    expect(render('nothing')).not.toContain('git.write.retry')
  })
  it('says uncommitted changes stopped a git-flow finish, with no retry', () => {
    expect(render('dirty')).toContain('git.write.dirty')
    expect(render('dirty')).not.toContain('git.write.retry')
  })
  it('says a stash stopped on conflicts and was kept, with no retry', () => {
    expect(render('stashConflicts', 'CONFLICT (content): Merge conflict in a.txt')).toContain('git.write.stashConflicts')
    expect(render('stashConflicts')).not.toContain('git.write.retry')
  })
  it('says the changes wait in the stash list, offering neither a retry nor another Stash 하고 전환', () => {
    const html = renderToStaticMarkup(React.createElement(GitWriteError, { reply: { ok: false, reason: 'stashKept', output: 'fatal: x' }, onRetry: () => {}, onStashSwitch: () => {}, onDismiss: () => {} }))
    expect(html).toContain('git.write.stashKept')
    expect(html).toContain('fatal: x')
    expect(html).not.toContain('git.write.retry')
    expect(html).not.toContain('git.stash.switch')
  })
  it('offers a retry for a lock or a refusal only, and always a close', () => {
    expect(render('locked')).toContain('git.write.retry')
    expect(render('failed')).toContain('git.write.retry')
    expect(render('identity')).not.toContain('git.write.retry')
    expect(render('split')).not.toContain('git.write.retry')
    expect(render('locked', '', false)).not.toContain('git.write.retry')
    for (const r of ['locked', 'identity', 'split', 'failed'] as const) expect(render(r)).toContain('git.write.dismiss')
  })
  it('offers Stash 하고 전환 on a refused checkout when given the action', () => {
    const html = renderToStaticMarkup(React.createElement(GitWriteError, { reply: { ok: false, reason: 'failed', output: 'error: Your local changes' }, onRetry: () => {}, onStashSwitch: () => {}, onDismiss: () => {} }))
    expect(html).toContain('git.stash.switch')
    expect(html.indexOf('git.write.retry')).toBeLessThan(html.indexOf('git.stash.switch'))
    expect(html.indexOf('git.stash.switch')).toBeLessThan(html.indexOf('git.write.dismiss'))
  })
  it('offers no Stash 하고 전환 for another reason or without the action', () => {
    expect(renderToStaticMarkup(React.createElement(GitWriteError, { reply: { ok: false, reason: 'locked', output: '' }, onStashSwitch: () => {}, onDismiss: () => {} }))).not.toContain('git.stash.switch')
    expect(render('failed', 'error: Your local changes')).not.toContain('git.stash.switch')
  })
})
