import { describe, it, expect } from 'vitest'
import { reviewerSettingsOf, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import { agentAccountRows, isAbsoluteProgramPath, withAgentPath, withAgentAdded, withAgentHidden, writeAgentSettings, agentLoadOutcome, agentSearchDisabled } from './agentAccounts'
import { loadAgentPickData } from './sessionPick'

const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const AGY2 = { id: 'ext_0000000b', name: 'Antigravity (work)', command: 'agy', args: ['acp'] }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
const COPILOT = { id: 'ext_0000000d', name: 'Copilot', command: 'copilot', args: ['--acp'], preset: 'copilot' as const }
const HIDDEN = { ...OC, id: 'ext_0000000e', hidden: true }
const DET = {
  presets: { antigravity: { found: true, path: 'C:\\agy\\agy.exe' }, opencode: { found: false, path: null } },
  commandExists: { ext_0000000c: false },
  searchedAt: '2026-12-11T03:00:00.000Z'
}
const same = (r: ReviewerSettings | { error: string }): void => {
  if ('error' in r) throw new Error(r.error)
  expect(r).toEqual(reviewerSettingsOf({ externalReviewers: r.reviewers, reviewBy: r.reviewBy }))
}

describe('agentAccounts', () => {
  it('both presets always have a row, a registered one per registration', () => {
    expect(agentAccountRows([AGY, AGY2, COPILOT], DET).map((r) => [r.key, r.status, r.source])).toEqual([
      ['ext_0000000a', 'found', 'detected'], ['ext_0000000b', 'found', 'manual'], ['preset:opencode', 'missing', null]
    ])
  })
  it('a registered command that is gone reads missing, and a hidden one is listed as hidden', () => {
    const rows = agentAccountRows([OC, HIDDEN], DET).filter((r) => r.preset === 'opencode')
    expect(rows.map((r) => r.status)).toEqual(['missing', 'found'])
    expect(rows.map((r) => r.hidden)).toEqual([false, true])
  })
  it('a typed path must be absolute; changing it marks the registration manual', () => {
    const s = { reviewers: [AGY, OC], reviewBy: null }
    expect(withAgentPath(s, 'ext_0000000a', 'agy')).toEqual({ error: 'command' })
    expect(isAbsoluteProgramPath('a\nb')).toBe(false)
    const r = withAgentPath(s, 'ext_0000000a', ' D:\\tools\\agy.exe ')
    expect(r).toEqual({ reviewers: [{ ...AGY, command: 'D:\\tools\\agy.exe', source: 'manual' }, OC], reviewBy: null })
    same(r)
  })
  it('a bare program name that is the preset’s own shows the found program’s full path; an absolute command shows itself', () => {
    const full = 'C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe'
    const found = { ...DET, presets: { ...DET.presets, antigravity: { found: true, path: full } } }
    const bare = { id: 'ext_0000000f', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' as const }
    expect(agentAccountRows([bare], found)[0].path).toBe(full)
    expect(agentAccountRows([bare], { ...found, presets: { ...found.presets, antigravity: { found: false, path: null } } })[0].path).toBe('agy')
    expect(agentAccountRows([AGY], found)[0].path).toBe('C:\\agy\\agy.exe')
  })
  it('a relative path is a command error, another program is a program error', () => {
    const s = { reviewers: [AGY], reviewBy: null }
    expect(withAgentPath(s, 'ext_0000000a', 'D:\\tools\\gemini.exe')).toEqual({ error: 'program' })
    expect(withAgentPath(s, 'ext_0000000a', 'agy.exe')).toEqual({ error: 'command' })
  })
  it('a path set for a preset with no registration adds one, refused at the limit', () => {
    const r = withAgentAdded({ reviewers: [], reviewBy: null }, 'opencode', 'C:\\oc\\opencode.exe', () => 'ext_00000009')
    expect(r).toEqual({ reviewers: [{ id: 'ext_00000009', name: 'OpenCode', command: 'C:\\oc\\opencode.exe', args: ['acp'], preset: 'opencode', source: 'manual' }], reviewBy: null })
    same(r)
    const full = { reviewers: Array.from({ length: 10 }, (_, i) => ({ ...COPILOT, id: `ext_0000001${i}` })), reviewBy: null }
    expect(withAgentAdded(full, 'opencode', 'C:\\oc\\opencode.exe')).toEqual({ error: 'limit' })
    expect(withAgentAdded({ reviewers: [], reviewBy: null }, 'opencode', 'oc')).toEqual({ error: 'command' })
  })
  // Final review M5: presetOf reads a registration by its program's name and does not take its stored preset over another
  // program, so a path to a file not named agy or opencode left its row and Terminal, and the next search added another
  it('a typed path must name the row’s own program, in any form presetOf reads', () => {
    const s = { reviewers: [AGY, AGY2, OC], reviewBy: null }
    const empty = { reviewers: [], reviewBy: null }
    expect(withAgentPath(s, 'ext_0000000a', 'D:\\tools\\gemini.exe')).toEqual({ error: 'program' })
    expect(withAgentPath(s, 'ext_0000000a', 'D:\\tools\\agy-wrapper.cmd')).toEqual({ error: 'program' })
    expect(withAgentPath(s, 'ext_0000000b', 'D:\\tools\\opencode.exe')).toEqual({ error: 'program' })
    expect(withAgentAdded(empty, 'opencode', 'C:\\oc\\oc.exe', () => 'ext_00000009')).toEqual({ error: 'program' })
    expect(withAgentAdded(empty, 'antigravity', 'C:\\oc\\opencode.exe', () => 'ext_00000009')).toEqual({ error: 'program' })
    // A launcher's extension, none, or upper case: still the program
    same(withAgentPath(s, 'ext_0000000a', 'D:\\tools\\AGY.CMD'))
    same(withAgentPath(s, 'ext_0000000b', 'D:\\tools\\agy'))
    same(withAgentPath(s, 'ext_0000000c', '/usr/local/bin/opencode'))
    same(withAgentAdded(empty, 'antigravity', 'C:\\agy\\bin\\agy.exe', () => 'ext_00000009'))
  })
  it('remove from list hides and show again brings it back, the registration kept', () => {
    const s = { reviewers: [AGY, OC], reviewBy: null }
    const h = withAgentHidden(s, 'ext_0000000a', true)
    expect(h.reviewers[0]).toMatchObject({ hidden: true })
    same(h)
    const back = withAgentHidden(h, 'ext_0000000a', false)
    expect(back).toEqual(s)
    same(back)
  })
})

// Review fix: a path save for a preset with no registration changes the row's key, so the editor must not see the new
// list before the write resolved; a failed write must leave the list as it was
describe('writeAgentSettings', () => {
  const prev = { reviewers: [], reviewBy: null }
  const next = { reviewers: [OC], reviewBy: null }
  it('a path save (not optimistic) sets nothing before the write resolves, and nothing when it fails', async () => {
    const seen: string[] = []
    let fail!: (e: Error) => void
    const write = (): Promise<ReviewerSettings> => new Promise((_, rej) => { fail = rej })
    const p = writeAgentSettings(next, prev, write, (s) => seen.push(String(s.reviewers.length)), false)
    expect(seen).toEqual([])
    fail(new Error('x'))
    expect(await p).toBe(false)
    expect(seen).toEqual([])
  })
  it('a path save sets the saved list once the write resolves', async () => {
    const seen: number[] = []
    expect(await writeAgentSettings(next, prev, async (s) => s, (s) => seen.push(s.reviewers.length), false)).toBe(true)
    expect(seen).toEqual([1])
  })
  it('an optimistic save shows at once and puts the old list back on failure', async () => {
    const seen: number[] = []
    const ok = await writeAgentSettings(next, prev, () => Promise.reject(new Error('x')), (s) => seen.push(s.reviewers.length), true)
    expect(ok).toBe(false)
    expect(seen).toEqual([1, 0])
  })
})

describe('a failed settings load', () => {
  const failing = {
    agentAccounts: { state: () => Promise.resolve(DET), usage: () => Promise.resolve({}) },
    settings: { getReviewerSettings: () => Promise.reject(new Error('read failed')) }
  } as unknown as Parameters<typeof loadAgentPickData>[0]
  const before = reviewerSettingsOf({ reviewers: [AGY] })

  it('is reported and keeps the settings from before, so the rows stay as they were', async () => {
    const out = agentLoadOutcome(await loadAgentPickData(failing), before)
    expect(out).toEqual({ failed: true, settings: before })
  })
  it('a successful load clears it and takes the new settings', () => {
    const next = reviewerSettingsOf({ reviewers: [AGY, OC] })
    expect(agentLoadOutcome({ settings: next }, null)).toEqual({ failed: false, settings: next })
  })
  it('leaves search again enabled, the retry; it is disabled only while searching or before the first answer', () => {
    expect(agentSearchDisabled(null, true, false)).toBe(false)
    expect(agentSearchDisabled(null, false, false)).toBe(true)
    expect(agentSearchDisabled(before, false, false)).toBe(false)
    expect(agentSearchDisabled(null, true, true)).toBe(true)
  })
})
