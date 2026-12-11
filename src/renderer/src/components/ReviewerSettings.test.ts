// The Settings "Reviewer" group (external reviewers). The renderer tests run in node with no DOM, so what the component
// does on a save is guarded in its source, as other components' wiring is.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ReviewerSettings.tsx'), 'utf8')

describe('ReviewerSettings', () => {
  // Final fix wave E3: the Test result shown for a reviewer described its old command
  it('clears the shown Test result of a reviewer whose edit is saved', () => {
    const start = source.indexOf('const saveEdit = ')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n  }\n', start))
    expect(body).toContain('setResults((r) => withoutKey(r, id))')
    expect(body.indexOf('withoutKey')).toBeGreaterThan(body.indexOf("'error' in next"))
  })

  // The person's rule (2026-12-12): the list loads at once, as before the agents came; the registrations the start-up agent
  // search makes join it when the search ends (S5c final review I1: a save writes the whole list back, so one read before
  // the search must not drop them). A failed state read still lets them join.
  it('reads the settings at once, and again once the agent search under way ended, joining what it registered', () => {
    const from = source.indexOf('alive.current = true')
    const effect = source.slice(from, source.indexOf('return () => {', from))
    expect(effect).toMatch(/const first = window\.api\.settings\.getReviewerSettings\(\)/)
    expect(effect.indexOf('const first = ')).toBeLessThan(effect.indexOf('agentAccounts'))
    expect(effect).toMatch(/window\.api\.agentAccounts\s*\.state\(\)\s*\.catch\(\(\) => undefined\)\s*\.then\(async \(\) => \(\{ before: await first, after: await window\.api\.settings\.getReviewerSettings\(\)/)
    expect(effect).toContain('withSearchJoined(cur ?? after, before, after)')
  })

  it('a save before the search ended waits for it and keeps what it registered', () => {
    const start = source.indexOf('const save = ')
    const body = source.slice(start, source.indexOf('\n  }\n', start))
    expect(body).toContain('withSearchJoined(next, before, after)')
    expect(body.indexOf('withSearchJoined')).toBeLessThan(body.indexOf('setReviewerSettings'))
  })

  // R8 (2026-12-12): an Antigravity or OpenCode reviewer is chosen where every reviewer is, in this list's 검토자 select
  it('offers every registered reviewer in the 검토자 select, an Antigravity or OpenCode registration included', () => {
    const from = source.indexOf('const items = [')
    const items = source.slice(from, source.indexOf('\n  ]\n', from))
    expect(items).toContain("{ value: '', label: t('settings.reviewer.auto') }")
    expect(items).toContain('...(settings?.reviewers ?? []).map((r) => ({ value: r.id, label: r.name }))')
    expect(items).not.toContain('filter')
    expect(source).toContain("onChange={(v) => settings && save({ ...settings, reviewBy: v === '' ? null : v })}")
  })

  it('terminal-preset registrations point to Settings › Accounts and cannot be edited or removed here', () => {
    expect(source).toContain('isTerminalPresetRegistration(r)')
    expect(source).toContain("t('settings.reviewer.managedInAccounts')")
    const from = source.indexOf('isTerminalPresetRegistration(r)')
    const slice = source.slice(from, source.indexOf(') : (', from))
    expect(slice).not.toContain('settings.reviewer.edit')
    expect(slice).not.toContain('withReviewerRemoved')
  })
})
