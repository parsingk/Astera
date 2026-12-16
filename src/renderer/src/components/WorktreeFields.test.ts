import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }))

const { WorktreeFields } = await import('./WorktreeFields')

const base = {
  option: 'available' as const,
  unknownHint: 'session.new.worktreeRepoUnknown' as const,
  useWorktree: false,
  onUseWorktree: () => {},
  name: '',
  onName: () => {},
  branchItems: [],
  baseRef: '',
  onBaseRef: () => {},
  showBase: false,
  branchesUnavailable: false
}
const html = (o: object = {}): string => renderToStaticMarkup(React.createElement(WorktreeFields, { ...base, ...o }))

describe('WorktreeFields', () => {
  it('hidden draws nothing', () => expect(html({ option: 'hidden' })).toBe(''))
  it('unknown is a disabled checkbox and the hint', () => {
    const h = html({ option: 'unknown' })
    expect(h).toMatch(/<input type="checkbox"[^>]*disabled/)
    expect(h).toContain('session.new.worktreeRepoUnknown')
  })
  it('available and unticked is the checkbox alone', () => {
    const h = html()
    expect(h).toContain('session.new.useWorktree')
    expect(h).not.toContain('<input type="text"')
  })
  it('ticked shows the name, and the base branch when there are branches', () => {
    const h = html({ useWorktree: true, showBase: true })
    expect(h).toContain('maxLength="80"')
    expect(h).toContain('session.new.worktreeNamePlaceholder')
    expect(h).toContain('session.new.worktreeBaseRef')
    expect(html({ useWorktree: true })).not.toContain('session.new.worktreeBaseRef')
  })
  it('says when the branches could not be read', () => {
    expect(html({ useWorktree: true, branchesUnavailable: true })).toContain('session.new.worktreeBranchesUnavailable')
  })
})
