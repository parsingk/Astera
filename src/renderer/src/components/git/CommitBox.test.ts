import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setDraft } from '../../lib/commitDraft'
import type { GitPushRequest } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))
// The shortcut hint names the platform's key from window.api
vi.stubGlobal('window', { api: { platform: 'win32' } })
const { CommitBox, amendQuestion, canCommit, messageAfterCommit, pushAfterTarget } = await import('./CommitBox')
const SOURCE = readFileSync(fileURLToPath(new URL('./CommitBox.tsx', import.meta.url)), 'utf8')

describe('canCommit', () => {
  const base = { message: 'feat: a', amend: false, staged: 1, running: false }
  it('needs a message that is not blank', () => {
    expect(canCommit(base)).toBe(true)
    expect(canCommit({ ...base, message: '' })).toBe(false)
    expect(canCommit({ ...base, message: '  \n\t' })).toBe(false)
  })
  it('needs something staged, unless the last commit is being amended', () => {
    expect(canCommit({ ...base, staged: 0 })).toBe(false)
    expect(canCommit({ ...base, staged: 0, amend: true })).toBe(true)
  })
  // Final review (Minor): during a merge with nothing left to stage the band said a commit ends the merge, and the button
  // stayed off with nothing saying why; git takes that commit
  it('takes a commit with nothing staged while a merge waits for one', () => {
    expect(canCommit({ ...base, staged: 0, merging: true })).toBe(true)
  })
  it('is off while a write runs', () => {
    expect(canCommit({ ...base, running: true })).toBe(false)
  })
})

describe('CommitBox', () => {
  const render = (p: { root: string; staged: number; headless: boolean; running?: boolean; pushAfter?: GitPushRequest | null }): string =>
    renderToStaticMarkup(React.createElement(CommitBox, { running: false, focusAsk: 0, onWritten: () => {}, onPush: async () => {}, commit: async () => ({ ok: true as const }), amendInfo: async () => null, pushAfter: null, ...p }))
  const button = (html: string): string => html.match(/<button[^>]*class="primary git-commit-btn"[^>]*>/)?.[0] ?? ''
  const checkbox = (html: string): string => html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? ''

  it('turns amend off before the first commit', () => {
    expect(checkbox(render({ root: '/a', staged: 1, headless: true }))).toContain('disabled')
    expect(checkbox(render({ root: '/a', staged: 1, headless: false }))).not.toContain('disabled')
  })

  it('turns the button off when there is nothing it could commit', () => {
    expect(button(render({ root: '/empty', staged: 1, headless: false }))).toContain('disabled')
    setDraft('/drafted', 'feat: kept')
    expect(button(render({ root: '/drafted', staged: 1, headless: false }))).not.toContain('disabled')
    expect(button(render({ root: '/drafted', staged: 0, headless: false }))).toContain('disabled')
    expect(button(render({ root: '/drafted', staged: 1, headless: false, running: true }))).toContain('disabled')
  })

  it('starts from the work tree draft', () => {
    setDraft('/drafted2', 'fix: from before')
    expect(render({ root: '/drafted2', staged: 1, headless: false })).toContain('fix: from before')
  })
})

describe('amendQuestion', () => {
  it('asks, naming the upstream, when the last commit is already on it', () => {
    expect(amendQuestion({ message: 'm', upstream: 'origin/main', pushed: true })).toEqual({ upstream: 'origin/main' })
  })
  it('asks without an upstream when git could not say', () => {
    expect(amendQuestion(null)).toBe('unknown')
  })
  it('does not ask for a commit that is only here', () => {
    expect(amendQuestion({ message: 'm', upstream: 'origin/main', pushed: false })).toBe(null)
    expect(amendQuestion({ message: 'm', upstream: null, pushed: false })).toBe(null)
  })
})

describe('messageAfterCommit', () => {
  it('empties a box that still holds what was committed', () => {
    expect(messageAfterCommit('feat: a', 'feat: a')).toBe('')
  })
  it('keeps what was typed while the commit ran', () => {
    expect(messageAfterCommit('feat: a', 'feat: a\n\nmore')).toBe('feat: a\n\nmore')
  })
})

describe('CommitBox wiring', () => {
  it('reads whether the last commit is pushed again when 커밋 is pressed, not only when amend was ticked', () => {
    const commit = SOURCE.slice(SOURCE.indexOf('const commit = async'))
    expect(commit.slice(0, commit.indexOf('await run('))).toContain('await amendInfo()')
  })
  it('tries again with what the box holds now', () => {
    expect(SOURCE).toContain('again: () => void run(messageRef.current, withAmend, push)')
  })
  it('reads the panel again after a refused commit too', () => {
    const run = SOURCE.slice(SOURCE.indexOf('const run = async'))
    expect(run.indexOf('onWritten()')).toBeGreaterThan(-1)
    expect(run.indexOf('onWritten()')).toBeLessThan(run.indexOf('if (!answer.ok)'))
  })
  it('names the platform key in the shortcut hint', () => {
    vi.stubGlobal('window', { api: { platform: 'darwin' } })
    try {
      const html = renderToStaticMarkup(React.createElement(CommitBox, { root: '/k', staged: 1, headless: false, running: false, focusAsk: 0, pushAfter: null, onWritten: () => {}, onPush: async () => {}, commit: async () => ({ ok: true as const }), amendInfo: async () => null }))
      expect(html).toContain('git.commit.shortcut{&quot;mod&quot;:&quot;Cmd&quot;}')
    } finally {
      vi.stubGlobal('window', { api: { platform: 'win32' } })
    }
  })

  it('shows 커밋 후 바로 push, disabled with no push target', () => {
    const box = (html: string): string => {
      const at = html.indexOf('git.commit.pushAfter')
      return html.slice(html.lastIndexOf('<input', at), at)
    }
    const render = (pushAfter: GitPushRequest | null): string =>
      renderToStaticMarkup(React.createElement(CommitBox, { root: '/p', staged: 1, headless: false, running: false, focusAsk: 0, pushAfter, onWritten: () => {}, onPush: async () => {}, commit: async () => ({ ok: true as const }), amendInfo: async () => null }))
    const off = render(null)
    expect(off).toContain('git.commit.pushAfter')
    expect(box(off)).toContain('disabled')
    const on = render({ remote: 'origin', branches: ['main'], tags: [], force: false })
    expect(box(on)).not.toContain('disabled')
  })
})

describe('CommitBox layout', () => {
  it('keeps the two options on a row of their own, above the hint and the button', () => {
    setDraft('/layout', 'feat: a')
    const html = renderToStaticMarkup(
      React.createElement(CommitBox, { root: '/layout', staged: 1, headless: false, running: false, focusAsk: 0, pushAfter: null, onWritten: () => {}, onPush: async () => {}, commit: async () => ({ ok: true as const }), amendInfo: async () => null })
    )
    const opts = html.indexOf('class="git-commit-opts"')
    const row = html.indexOf('class="git-commit-row"')
    expect(opts).toBeGreaterThan(-1)
    expect(row).toBeGreaterThan(opts)
    const optsHtml = html.slice(opts, row)
    expect(optsHtml).toContain('git.commit.amend')
    expect(optsHtml).toContain('git.commit.pushAfter')
    const rowHtml = html.slice(row)
    expect(rowHtml).not.toContain('type="checkbox"')
    expect(rowHtml).toContain('git-commit-btn')
  })
})

describe('CommitBox and the push after it', () => {
  const run = SOURCE.slice(SOURCE.indexOf('const run = async'), SOURCE.indexOf('const busy ='))
  it('pushes only after a commit that worked, when the box is on', () => {
    expect(run).toMatch(/if \(!answer\.ok\) \{[\s\S]*?return\s*\}[\s\S]*if \(push && pushAfter !== null && onPush\) await onPush\(pushAfter\)/)
  })
  it('leaves the push, its refusal and its 다시 시도 to the panel, which outlives the box', () => {
    expect(SOURCE).not.toContain('gitPanel.push')
  })
  it('decides at commit time, from what git says then, whether the amended commit may be pushed', () => {
    const commit = SOURCE.slice(SOURCE.indexOf('const commit = async'))
    expect(commit).toMatch(/pushAfterTarget\(pushAfter, amend, fresh\)/)
    expect(commit).toMatch(/if \(push && target === null\) toast\.info\(t\('git\.commit\.pushSkipped'\)\)/)
  })
})

describe('pushAfterTarget', () => {
  const req = { remote: 'origin', branches: ['main'], tags: [] as string[], force: false }
  it('pushes to the target unless the last commit, on its upstream or not known to be off it, is being amended', () => {
    expect(pushAfterTarget(req, false, null)).toBe(req)
    expect(pushAfterTarget(null, false, null)).toBeNull()
    expect(pushAfterTarget(req, true, { message: 'm', upstream: 'origin/main', pushed: false })).toBe(req)
    expect(pushAfterTarget(req, true, { message: 'm', upstream: 'origin/main', pushed: true })).toBeNull()
    expect(pushAfterTarget(req, true, null)).toBeNull()
  })
})

// Server Git writes (design Part 2): the box takes its commit and amend calls, so the server Git view gives it the server's.
// There, no push follows a commit, a commit that cannot go says why in one line, and a failure is the view's to show
describe('CommitBox for the server Git view', () => {
  const draw = (p: Record<string, unknown>): string =>
    renderToStaticMarkup(
      React.createElement(CommitBox, {
        root: 'server:rt:p1',
        staged: 1,
        headless: false,
        running: false,
        focusAsk: 0,
        pushAfter: null,
        onWritten: () => {},
        commit: async () => ({ ok: true as const }),
        amendInfo: async () => null,
        ...p
      } as never)
    )
  it('without onPush there is no push-after option', () => {
    expect(draw({})).not.toContain('git.commit.pushAfter')
    expect(draw({ onPush: async () => {} })).toContain('git.commit.pushAfter')
  })
  it('a blocked box says why and its button is off', () => {
    const html = draw({ blocked: '충돌이 남아 있어 커밋할 수 없습니다.' })
    expect(html).toContain('충돌이 남아 있어 커밋할 수 없습니다.')
    const btn = html.slice(html.lastIndexOf('<button', html.indexOf('git-commit-btn')), html.indexOf('</button>', html.indexOf('git-commit-btn')))
    expect(btn).toContain('disabled')
    expect(draw({})).not.toContain('git-commit-blocked')
  })
  it('the box calls what it is given, not main', () => {
    expect(SOURCE).not.toContain('window.api.gitPanel')
    expect(SOURCE).toContain('await commitCall({ message: text, amend: withAmend })')
    expect(SOURCE).toContain('amendInfo()')
  })
  it('a box given onFailed leaves the failure to it', () => {
    const run = SOURCE.slice(SOURCE.indexOf('const run = async'), SOURCE.indexOf('const busy ='))
    expect(run).toMatch(/if \(onFailed\) \{\s*onFailed\(answer\)\s*return\s*\}/)
  })
  // Real check (R2b Part 2): the box was unticked before the last commit's message came, and the message still filled
  // the box, which then read as an amend that was not going to happen
  it("an amend answer that comes after the box was unticked, ticked again or a commit was made is not used", () => {
    const toggle = SOURCE.slice(SOURCE.indexOf('const toggleAmend'), SOURCE.indexOf('const run = async'))
    expect(toggle).toMatch(/const n = \+\+amendAsk\.current/)
    expect(toggle).toMatch(/\(i\) => \{\s*if \(amendAsk\.current !== n\) return\s*setInfo\(i\)/)
    const run = SOURCE.slice(SOURCE.indexOf('const run = async'), SOURCE.indexOf('const busy ='))
    expect(run).toMatch(/amendAsk\.current\+\+\s*setAmend\(false\)/)
  })
})
