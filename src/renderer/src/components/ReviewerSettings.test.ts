// The Settings "Reviewer" group (external reviewers). The renderer tests run in node with no DOM, so what the component
// does on a save is guarded in its source, as other components' wiring is.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, 'ReviewerSettings.tsx'), 'utf8')
// The registration actions moved into the hook both screens use
const hook = readFileSync(path.join(here, '../hooks/useAgentRegistrations.ts'), 'utf8')

describe('ReviewerSettings', () => {
  // Final fix wave E3: the Test result shown for a reviewer described its old command
  it('clears the shown Test result of a reviewer whose edit is saved', () => {
    const start = source.indexOf('const saveEdit = ')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n  }\n', start))
    expect(body).toContain('dropResult(id)')
    expect(body.indexOf('dropResult')).toBeGreaterThan(body.indexOf("'error' in next"))
  })

  // The person's rule (2026-12-12): the list loads at once, as before the agents came; the registrations the start-up agent
  // search makes join it when the search ends (S5c final review I1: a save writes the whole list back, so one read before
  // the search must not drop them). A failed state read still lets them join.
  it('reads the settings at once, and again once the agent search under way ended, joining what it registered', () => {
    const from = hook.indexOf('alive.current = true')
    const effect = hook.slice(from, hook.indexOf('return () => {', from))
    expect(effect).toMatch(/const first = window\.api\.settings\.getReviewerSettings\(\)/)
    expect(effect.indexOf('const first = ')).toBeLessThan(effect.indexOf('agentAccounts'))
    expect(effect).toMatch(/window\.api\.agentAccounts\s*\.state\(\)\s*\.catch\(\(\) => undefined\)\s*\.then\(async \(\) => \(\{ before: await first, after: await window\.api\.settings\.getReviewerSettings\(\)/)
    expect(effect).toContain('withSearchJoined(cur ?? after, before, after)')
  })

  it('a save before the search ended waits for it and keeps what it registered', () => {
    const start = hook.indexOf('const save = ')
    const body = hook.slice(start, hook.indexOf('\n  }\n', start))
    expect(body).toContain('withSearchJoined(next, before, after)')
    expect(body.indexOf('withSearchJoined')).toBeLessThan(body.indexOf('setReviewerSettings'))
  })

  // R8 (2026-12-12): an Antigravity or OpenCode reviewer is chosen where every reviewer is, in this list's 검토자 select
  // Hermes is no reviewer (spec 2026-12-19, the person's decision): the select offers what reviewerChoicesOf keeps, which
  // is every registration but Hermes, an Antigravity or OpenCode one included (reviewerSettingsView.test)
  it('offers every registration that may review in the 검토자 select, an Antigravity or OpenCode registration included', () => {
    const from = source.indexOf('const items = [')
    const items = source.slice(from, source.indexOf('\n  ]\n', from))
    expect(items).toContain("{ value: '', label: t('settings.reviewer.auto') }")
    // Each with its agent's logo since the provider plugin SDK (reviewerSettingsView.test)
    expect(items).toContain('...reviewerChoicesOf(settings).map((r) => ({ value: r.id, label: r.name, icon: <AgentBadge')
    expect(items).not.toContain('filter')
    expect(source).toContain("onChange={(v) => settings && save({ ...settings, reviewBy: v === '' ? null : v })}")
  })

  // F4 (2026-12-12, the person's rule): every registered reviewer's row has 수정, 테스트 and 삭제, as every row had at
  // c102087c (an OpenCode reviewer could be registered then); an Antigravity or OpenCode row no more points elsewhere
  it('gives every registered reviewer’s row 수정, 테스트 and 삭제, an Antigravity or OpenCode one included', () => {
    expect(source).not.toContain('isTerminalPresetRegistration')
    expect(source).not.toContain('managedInAccounts')
    const from = source.indexOf('<span className="settings-reviewer-actions">', source.indexOf('<code className="settings-reviewer-line"'))
    const actions = source.slice(from, source.indexOf('</span>', source.indexOf("t('settings.reviewer.remove')", from)))
    expect(actions).not.toContain('?')
    const at = (k: string): number => actions.indexOf(k)
    expect(at("t('settings.reviewer.edit')")).toBeGreaterThan(-1)
    expect(at("t('settings.reviewer.edit')")).toBeLessThan(at("t('settings.reviewer.test')"))
    expect(at("t('settings.reviewer.test')")).toBeLessThan(at("t('settings.reviewer.remove')"))
    // Custom agents (Task 8): Test names the saved registration by its id, never a command line
    expect(actions).toContain('onClick={() => test(r.id, r.name)}')
    expect(hook).toContain('.testExternalReviewer({ id })')
    expect(hook).toContain('probeText(p, t, name)')
    expect(actions).toContain('onClick={() => void remove(r)}')
    expect(source).toContain('save(withReviewerRemoved(settings, r.id))')
  })

  // An Antigravity or Copilot account is the same registration Settings › 계정 lists: main takes it out, and refuses while a session
  // runs on it
  it('takes an agent’s account out through main, saying what still runs on it', () => {
    const start = source.indexOf('const remove = async (')
    const body = source.slice(start, source.indexOf('\n  }\n', start))
    expect(body.indexOf('!isAccountPreset(presetOf(r))')).toBeGreaterThan(-1)
    expect(body.indexOf('!isAccountPreset(presetOf(r))')).toBeLessThan(body.indexOf('withReviewerRemoved'))
    expect(body).toContain('await window.api.agentAccounts.remove(r.id, false)')
    expect(body).toContain('toast.error(agentInUseText(out.titles, t))')
    expect(body).toContain('reload()')
  })

  // Provider plugin SDK: a plugin's agent's program is its plugin's, so its row shows the lines it declares and has no
  // [수정], which would turn it into an agent added by hand
  it('shows a plugin\u2019s agent\u2019s declared lines, and no edit', () => {
    expect(source).toContain("r.plugin !== undefined ? declaredLineOf(r.plugin, t) : lineOfReviewer(r)")
    expect(source).toContain('{r.plugin === undefined && (')
  })

  // Provider plugin SDK: a plugin's agent is taken out by main as an account is (in-use check, its PC login remembered)
  it('takes a plugin\u2019s agent out through main too', () => {
    const start = source.indexOf('const remove = async (')
    const body = source.slice(start, source.indexOf('\n  }\n', start))
    expect(body).toContain('if (!isAccountPreset(presetOf(r)) && r.plugin === undefined) {')
  })
})
