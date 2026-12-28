import { describe, it, expect } from 'vitest'
import { commandExistsOf, defaultPathOf, DETECTED_NAME, TERMINAL_PRESET_ORDER, detectedCommandOf, withDetectedRegistrations, withRepointedRegistrations } from './detect'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { NONE_FOUND } from './detect'
import { accountFields } from './agentAccount'

const AGY = 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe'
const OC = 'C:\\Users\\me\\AppData\\Roaming\\npm\\opencode.cmd'
const COPILOT = 'C:\\Users\\me\\AppData\\Roaming\\npm\\copilot.cmd'
const seq = (): (() => string) => {
  let n = 0
  return () => `ext_${String(++n).padStart(8, '0')}`
}

describe('agent detection', () => {
  // The person's decision (2026-12-16): Antigravity is an account, added as Claude's is (a nickname, then a sign-in), so the
  // search never registers it; OpenCode needs no account and is registered as before
  it('orders and names the agents that open in a terminal, DeepSeek Harness and Hermes Agent among them', () => {
    expect(TERMINAL_PRESET_ORDER).toEqual(['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes', 'opencode'])
    expect(DETECTED_NAME['deepseek-harness']).toBe('DeepSeek Harness')
    expect(DETECTED_NAME.hermes).toBe('Hermes Agent')
  })
  it('registers OpenCode with its absolute path, the preset args and source detected, and never an agent that is an account', () => {
    expect(withDetectedRegistrations({ reviewers: [], reviewBy: null }, { antigravity: AGY, copilot: COPILOT, grok: '/g', kimi: '/k', qwen: '/q', pi: '/p', 'deepseek-harness': '/d', opencode: OC }, seq())).toEqual({ reviewBy: null, reviewers: [
      { id: 'ext_00000001', name: 'OpenCode', command: OC, args: ['acp'], preset: 'opencode', source: 'detected' }] })
  })
  it('a profile that already registers OpenCode by hand gets no second one', () => {
    const hand = { id: 'ext_a9e70001', name: 'oc', command: 'opencode', args: ['acp'] }
    expect(withDetectedRegistrations({ reviewers: [hand], reviewBy: null }, { opencode: OC }, seq()).reviewers).toEqual([hand])
  })
  it('a hidden registration of the preset, a full list and nothing found each add nothing', () => {
    const s = { reviewers: [{ id: 'ext_0000000c', name: 'OpenCode', command: OC, args: ['acp'], preset: 'opencode' as const, hidden: true }], reviewBy: null }
    expect(withDetectedRegistrations(s, { opencode: OC }, seq())).toBe(s)
    const full = { reviewers: Array.from({ length: 50 }, (_, i) => ({ id: `ext_100000${String(i).padStart(2, '0')}`, name: `C${i}`, command: 'copilot', args: ['--acp'] })), reviewBy: null }
    expect(withDetectedRegistrations(full, { opencode: OC }, seq())).toBe(full)
    expect(withDetectedRegistrations({ reviewers: [], reviewBy: null }, {}, seq()).reviewers).toEqual([])
  })
  it('a located .ps1 is the .cmd beside it; none beside it is not found; a bare name is not found', () => {
    const ps1 = 'C:\\Users\\me\\AppData\\Roaming\\npm\\opencode.ps1'
    expect(detectedCommandOf(ps1, 'win32', (p) => p === OC)).toBe(OC)
    expect(detectedCommandOf(ps1, 'win32', () => false)).toBeNull()
    expect(detectedCommandOf(AGY, 'win32', () => true)).toBe(AGY)
    expect(detectedCommandOf('agy', 'win32', () => true)).toBeNull()
    expect(detectedCommandOf('/usr/local/bin/opencode', 'linux', () => true)).toBe('/usr/local/bin/opencode')
    expect(detectedCommandOf(null, 'win32', () => true)).toBeNull()
  })
  it('agy’s default place is under LOCALAPPDATA on Windows only', () => {
    expect(defaultPathOf('agy', 'win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' })).toBe(AGY)
    expect(defaultPathOf('agy', 'win32', {})).toBeNull()
    expect(defaultPathOf('agy', 'darwin', { LOCALAPPDATA: 'C:\\x', HOME: '/h' })).toBeNull()
  })
  it('Grok Build and Kimi Code install themselves in their own folder on every OS; nobody else has a default place', () => {
    const win = { USERPROFILE: 'C:\\Users\\me' }
    expect(defaultPathOf('grok', 'win32', win)).toBe('C:\\Users\\me\\.grok\\bin\\grok.exe')
    expect(defaultPathOf('kimi', 'win32', win)).toBe('C:\\Users\\me\\.kimi-code\\bin\\kimi.exe')
    expect(defaultPathOf('grok', 'darwin', { HOME: '/Users/me' })).toBe('/Users/me/.grok/bin/grok')
    expect(defaultPathOf('kimi', 'linux', { HOME: '/home/me/' })).toBe('/home/me/.kimi-code/bin/kimi')
    expect(defaultPathOf('kimi', 'linux', {})).toBeNull()
    for (const p of ['qwen', 'pi', 'opencode', 'copilot'] as const) expect(defaultPathOf(p, 'win32', { ...win, LOCALAPPDATA: 'C:\\x' }), p).toBeNull()
  })
  it('Hermes Agent is where its installer puts it: under LOCALAPPDATA on Windows, ~/.local/bin elsewhere', () => {
    expect(defaultPathOf('hermes', 'win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', USERPROFILE: 'C:\\Users\\me' })).toBe('C:\\Users\\me\\AppData\\Local\\hermes\\bin\\hermes.exe')
    expect(defaultPathOf('hermes', 'win32', { USERPROFILE: 'C:\\Users\\me' })).toBeNull()
    expect(defaultPathOf('hermes', 'linux', { HOME: '/home/me' })).toBe('/home/me/.local/bin/hermes')
    expect(defaultPathOf('hermes', 'darwin', { HOME: '/Users/me/' })).toBe('/Users/me/.local/bin/hermes')
  })
  it('commandExistsOf: a path by the file, a preset program by its search, any other name as there', () => {
    const presets = { ...NONE_FOUND, opencode: { found: true, path: OC } }
    expect(commandExistsOf({ id: 'ext_0000000a', name: 'A', command: AGY, args: ['acp'] }, presets, (p) => p !== AGY, 'win32')).toBe(false)
    expect(commandExistsOf({ id: 'ext_0000000b', name: 'B', command: 'agy', args: ['acp'] }, presets, () => true, 'win32')).toBe(false)
    expect(commandExistsOf({ id: 'ext_0000000c', name: 'C', command: 'opencode', args: ['acp'] }, presets, () => false, 'win32')).toBe(true)
    expect(commandExistsOf({ id: 'ext_0000000d', name: 'D', command: 'copilot', args: ['--acp'] }, presets, () => true, 'win32')).toBe(false)
    expect(commandExistsOf({ id: 'ext_0000000e', name: 'E', command: 'gemini', args: ['--acp'] }, presets, () => false, 'win32')).toBe(true)
  })
  // Final review M4: resolveAgentCommand starts `C:\tools\agy` through the first of `.com .exe .bat .cmd` beside it
  it('commandExistsOf on Windows: a path without a launcher extension is there when a launcher beside it is', () => {
    const presets = NONE_FOUND
    const reg = (command: string): { id: string; name: string; command: string; args: string[] } => ({ id: 'ext_0000000a', name: 'A', command, args: ['acp'] })
    for (const ext of ['.com', '.exe', '.bat', '.cmd']) {
      expect(commandExistsOf(reg('C:\\tools\\agy'), presets, (p) => p === `C:\\tools\\agy${ext}`, 'win32')).toBe(true)
    }
    expect(commandExistsOf(reg('C:\\tools\\agy'), presets, (p) => p === 'C:\\tools\\agy', 'win32')).toBe(true)
    expect(commandExistsOf(reg('C:\\tools\\agy'), presets, (p) => p === 'C:\\tools\\agy.ps1', 'win32')).toBe(false)
    expect(commandExistsOf(reg('C:\\tools\\agy'), presets, () => false, 'win32')).toBe(false)
    // A launcher named in full is that file alone; elsewhere than Windows a path is its own file
    expect(commandExistsOf(reg('C:\\tools\\agy.exe'), presets, (p) => p === 'C:\\tools\\agy.exe.cmd', 'win32')).toBe(false)
    expect(commandExistsOf(reg('/opt/agy/agy'), presets, (p) => p === '/opt/agy/agy.exe', 'linux')).toBe(false)
  })
})

// The person's answer (2026-12-12): a moved program is followed when the app starts. Only a registration the search made
// itself (`source: 'detected'`, an absolute path) whose program is gone is pointed at the path the search just found.
describe('repointing a registration whose program moved', () => {
  const AGY_NEW = 'D:\\tools\\agy\\agy.exe'
  const OC_NEW = 'C:\\Users\\me\\scoop\\shims\\opencode.exe'
  const detectedAgy: ExternalReviewer = { id: 'ext_00000001', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }
  const detectedOc: ExternalReviewer = { id: 'ext_00000002', name: 'OpenCode', command: OC, args: ['acp', '--x'], preset: 'opencode', source: 'detected' }
  const s = (...reviewers: ExternalReviewer[]): { reviewers: ExternalReviewer[]; reviewBy: string | null } => ({ reviewers, reviewBy: 'ext_00000002' })

  it('points a detected registration whose program is gone at the path just found, keeping everything else', () => {
    const before = s(detectedAgy, detectedOc)
    const r = withRepointedRegistrations(before, { antigravity: AGY_NEW, opencode: OC_NEW }, () => false, 'win32')
    expect(r.settings).toEqual({ reviewBy: 'ext_00000002', reviewers: [{ ...detectedAgy, command: AGY_NEW }, { ...detectedOc, command: OC_NEW }] })
    expect(r.repointed).toEqual([
      { id: 'ext_00000001', name: 'Antigravity', from: AGY, to: AGY_NEW },
      { id: 'ext_00000002', name: 'OpenCode', from: OC, to: OC_NEW }
    ])
  })

  it('follows a Copilot that moved, its account folder kept', () => {
    const work: ExternalReviewer = { id: 'ext_00000004', name: 'work', command: COPILOT, preset: 'copilot', source: 'detected', ...accountFields('copilot', 'C:\\Users\\me\\.copilot-accounts\\work') }
    const to = 'D:\\tools\\copilot.exe'
    expect(withRepointedRegistrations(s(work), { copilot: to }, () => false, 'win32').settings.reviewers).toEqual([{ ...work, command: to }])
  })

  it('keeps a hidden one hidden', () => {
    const hidden = { ...detectedAgy, hidden: true }
    expect(withRepointedRegistrations(s(hidden), { antigravity: AGY_NEW }, () => false, 'win32').settings.reviewers).toEqual([{ ...hidden, command: AGY_NEW }])
  })

  it('never touches one whose program is there, found elsewhere or not', () => {
    const before = s(detectedAgy)
    const r = withRepointedRegistrations(before, { antigravity: AGY_NEW }, (f) => f === AGY, 'win32')
    expect(r.settings).toBe(before)
    expect(r.repointed).toEqual([])
    // On Windows a path without a launcher extension is there when a launcher beside it is, as the start resolves it
    const bare = { ...detectedAgy, command: 'D:\\old\\agy' }
    expect(withRepointedRegistrations(s(bare), { antigravity: AGY_NEW }, (f) => f === 'D:\\old\\agy.exe', 'win32').repointed).toEqual([])
  })

  it('never touches a bare name, which follows PATH, nor one the person registered or set', () => {
    for (const r of [
      { ...detectedAgy, command: 'agy' },
      { ...detectedAgy, source: 'manual' as const },
      { id: 'ext_00000003', name: 'Google Antigravity', command: AGY, args: ['acp'], preset: 'antigravity' as const }
    ]) {
      const before = s(r)
      expect(withRepointedRegistrations(before, { antigravity: AGY_NEW }, () => false, 'win32').settings, r.command).toBe(before)
    }
  })

  it('leaves one alone when the search found nothing for its agent, or what it found is where it already points', () => {
    const before = s(detectedAgy, detectedOc)
    expect(withRepointedRegistrations(before, { opencode: OC }, () => false, 'win32').settings).toBe(before)
    expect(withRepointedRegistrations(before, {}, () => false, 'win32').repointed).toEqual([])
  })
})
