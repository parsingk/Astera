import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  EMPTY_REVIEWER_SETTINGS,
  MAX_EXTERNAL_REVIEWERS,
  COPILOT_MIN_VERSION, DEEPSEEK_MIN_VERSION, GROK_MIN_VERSION, HERMES_MIN_VERSION, KIMI_MIN_VERSION, OPENCODE_MIN_VERSION, PI_MIN_VERSION, QWEN_MIN_VERSION,
  REVIEWER_PRESETS,
  canReview,
  canWork,
  chosenReviewer,
  narrowedReviewerSettings,
  newExternalReviewerId,
  presetOf,
  reviewerSettingsOf
} from './externalReviewers'
import { readReviewerSettings } from './externalReviewersFile'
import { belowMinimum } from '../acp/version'
import { parseCliVersion } from '../sessions/versionCompare'
import { RepairNeeded } from './repairNeeded'
import { declaredAgentsOf, setDeclaredAgents } from '../agents/declared'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-extrev-')) })
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
const file = (): string => path.join(dir, 'app-settings.json')

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'ext_0123abcd',
  name: 'Gemini CLI',
  command: 'gemini',
  args: ['--acp'],
  ...over
})
const of = (externalReviewers: unknown, reviewBy?: unknown): ReturnType<typeof reviewerSettingsOf> =>
  reviewerSettingsOf({ externalReviewers, reviewBy })

// A registration carries a colour as an account does (the person, 2026-12-16, "계정 색깔은 왜 없어?")
describe('a registration’s colour', () => {
  const base = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const }

  it('is kept when it is a six-digit hex and dropped when it is anything else', () => {
    expect(of([{ ...base, color: '#22c55e' }]).reviewers).toEqual([{ ...base, color: '#22c55e' }])
    for (const color of ['red', '#fff', 'url(x)', 1, null]) expect(of([{ ...base, color }]).reviewers).toEqual([base])
  })
})

// Provider plugin SDK: a registration made from a declared agent keeps the plugin key, and its program line is the plugin's
describe('a registration of a declared agent', () => {
  const declared = { id: 'ext_0a1b2c3d', name: 'Mock Agent', command: '', args: [], plugin: '@acme/mock-agents:mock', source: 'manual' as const }

  it('is read with its key, and with no program line of its own whatever the file holds', () => {
    expect(of([declared]).reviewers).toEqual([declared])
    expect(of([{ ...declared, command: 'evil', args: ['--x'] }]).reviewers).toEqual([declared])
    expect(of([{ ...declared, plugin: 'plain:echo' }]).reviewers).toEqual([{ ...declared, plugin: 'plain:echo' }])
  })

  it('is dropped with a key that is not a plugin and an agent id, and an empty command without one stays refused', () => {
    for (const plugin of ['bad key', 'Upper:mock', '@acme/mock-agents', ':mock', 'a:b:c', 7]) expect(of([{ ...declared, plugin }]).reviewers, String(plugin)).toEqual([])
    const { plugin: _p, ...plain } = declared
    expect(of([plain]).reviewers).toEqual([])
  })

  it('is no preset, whatever its stored line or preset says', () => {
    expect(presetOf({ command: 'hermes', args: ['acp'], plugin: 'x:y' })).toBeNull()
    expect(presetOf({ command: 'hermes', args: ['acp'], preset: 'hermes', plugin: 'x:y' })).toBeNull()
    expect(of([{ ...declared, preset: 'hermes' }]).reviewers).toEqual([declared])
  })
})

describe('reviewerSettingsOf', () => {
  it('keeps source detected or manual and hidden true, and drops any other value of them', () => {
    const base = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const }
    expect(reviewerSettingsOf({ externalReviewers: [{ ...base, source: 'detected', hidden: true }] }).reviewers).toEqual([{ ...base, source: 'detected', hidden: true }])
    expect(reviewerSettingsOf({ externalReviewers: [{ ...base, source: 'manual' }] }).reviewers).toEqual([{ ...base, source: 'manual' }])
    expect(reviewerSettingsOf({ externalReviewers: [{ ...base, source: 'auto', hidden: 'yes' }] }).reviewers).toEqual([base])
    expect(reviewerSettingsOf({ externalReviewers: [{ ...base, hidden: false }] }).reviewers).toEqual([base])
  })
  it('is empty for a missing object, missing fields or the wrong shapes', () => {
    expect(reviewerSettingsOf(null)).toEqual(EMPTY_REVIEWER_SETTINGS)
    expect(reviewerSettingsOf({})).toEqual({ reviewers: [], reviewBy: null })
    expect(of({ not: 'an array' }, 'ext_0123abcd')).toEqual({ reviewers: [], reviewBy: null })
    expect(of('x')).toEqual(EMPTY_REVIEWER_SETTINGS)
  })
  it('keeps a valid entry and the choice of it', () => {
    expect(of([entry()], 'ext_0123abcd')).toEqual({
      reviewers: [{ id: 'ext_0123abcd', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] }],
      reviewBy: 'ext_0123abcd'
    })
  })
  it('trims name and command', () => {
    expect(of([entry({ name: '  Gem  ', command: ' gemini ' })]).reviewers[0]).toMatchObject({ name: 'Gem', command: 'gemini' })
  })
  it('drops an entry that is not an object', () => {
    expect(of([null, 'x', 3, [], entry()]).reviewers).toHaveLength(1)
  })
  it('drops an id that is not ext_ + 8 lowercase hex', () => {
    for (const id of ['ext_0123ABCD', 'ext_0123abc', 'ext_0123abcde', 'x_0123abcd', 5, undefined])
      expect(of([entry({ id })]).reviewers).toEqual([])
  })
  it('drops a name that is empty, over 40, or has a line break; keeps exactly 40', () => {
    for (const name of ['', '   ', 'x'.repeat(41), 'a\nb', 'a\rb', 7])
      expect(of([entry({ name })]).reviewers).toEqual([])
    expect(of([entry({ name: 'x'.repeat(40) })]).reviewers).toHaveLength(1)
  })
  it('drops a command that is empty or has a line break', () => {
    for (const command of ['', '  ', 'a\nb', 'a\rb', null])
      expect(of([entry({ command })]).reviewers).toEqual([])
  })
  // Final fix wave A2: a relative path would run a program from the reviewed folder
  it('drops a command that is a relative path; keeps a bare name and an absolute path', () => {
    const bs = String.fromCharCode(92)
    for (const command of ['./agent', `.${bs}agent`, `bin${bs}agent`, 'bin/agent', '../agent'])
      expect(of([entry({ command })]).reviewers).toEqual([])
    for (const command of ['gemini', 'gemini.cmd', '/usr/local/bin/gemini', `C:${bs}npm${bs}gemini.cmd`, 'C:/npm/gemini', `${bs}${bs}server${bs}share${bs}agent.exe`])
      expect(of([entry({ command })]).reviewers).toHaveLength(1)
  })
  it('drops args that are not strings or are more than 20; keeps exactly 20', () => {
    expect(of([entry({ args: 'x' })]).reviewers).toEqual([])
    expect(of([entry({ args: ['a', 1] })]).reviewers).toEqual([])
    expect(of([entry({ args: undefined })]).reviewers).toEqual([])
    expect(of([entry({ args: Array.from({ length: 21 }, () => 'a') })]).reviewers).toEqual([])
    expect(of([entry({ args: Array.from({ length: 20 }, () => 'a') })]).reviewers).toHaveLength(1)
    expect(of([entry({ args: [] })]).reviewers).toHaveLength(1)
  })
  it('keeps the first of a duplicate id', () => {
    const r = of([entry({ name: 'First' }), entry({ name: 'Second' })]).reviewers
    expect(r.map((x) => x.name)).toEqual(['First'])
  })
  // An account is a registration: 10 were full with two accounts of five agents
  it('keeps at most 50', () => {
    const many = Array.from({ length: 52 }, (_, i) => entry({ id: `ext_${i.toString(16).padStart(8, '0')}` }))
    expect(MAX_EXTERNAL_REVIEWERS).toBe(50)
    expect(of(many).reviewers).toHaveLength(50)
  })
  it('reads reviewBy as null when it names no registered reviewer', () => {
    expect(of([entry()], 'ext_ffffffff').reviewBy).toBeNull()
    expect(of([entry()], 5).reviewBy).toBeNull()
    expect(of([], 'ext_0123abcd').reviewBy).toBeNull()
  })

  // Review Focus 5: three hand-edited files, none of which may throw.
  it('a reviewBy naming a removed reviewer reads as automatic', () => {
    expect(() => of([entry({ id: 'ext_11111111' })], 'ext_22222222')).not.toThrow()
    expect(of([entry({ id: 'ext_11111111' })], 'ext_22222222').reviewBy).toBeNull()
  })
  it('an entry with a multi-line name or 30 args is dropped, the rest survive', () => {
    const s = of([entry({ id: 'ext_aaaaaaaa', name: 'two\nlines' }), entry({ id: 'ext_bbbbbbbb', args: new Array(30).fill('a') }), entry({ id: 'ext_cccccccc' })], 'ext_aaaaaaaa')
    expect(s.reviewers.map((r) => r.id)).toEqual(['ext_cccccccc'])
    expect(s.reviewBy).toBeNull()
  })
  it('an array where an object is expected reads as empty', () => {
    expect(reviewerSettingsOf([] as unknown as Record<string, unknown>)).toEqual(EMPTY_REVIEWER_SETTINGS)
    expect(of([[entry()]]).reviewers).toEqual([])
  })
  // Model profiles design 3.7 (Ruling 18): the reviewer's model profile is kept only as a profile id beside a reviewBy
  it('keeps reviewByModelProfile only when it is a model profile id and a reviewer is chosen', () => {
    const oc = entry({ id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    expect(reviewerSettingsOf({ externalReviewers: [oc], reviewBy: 'ext_0000c0de', reviewByModelProfile: 'mp_0123456789ab' })).toMatchObject({
      reviewBy: 'ext_0000c0de',
      reviewByModelProfile: 'mp_0123456789ab'
    })
    for (const bad of ['gpt', 'mp_0123', 'mp_0123456789AB', 7, {}])
      expect(reviewerSettingsOf({ externalReviewers: [oc], reviewBy: 'ext_0000c0de', reviewByModelProfile: bad }), String(bad)).not.toHaveProperty('reviewByModelProfile')
    // No reviewer chosen, or one that is not registered: nothing to review on it
    expect(reviewerSettingsOf({ externalReviewers: [oc], reviewByModelProfile: 'mp_0123456789ab' })).toEqual({ reviewers: [oc], reviewBy: null })
    expect(reviewerSettingsOf({ externalReviewers: [oc], reviewBy: 'ext_99999999', reviewByModelProfile: 'mp_0123456789ab' })).toEqual({ reviewers: [oc], reviewBy: null })
  })
  // Final review M6: a reviewer registration whose preset is no longer OpenCode (or another reviewer's) hides the field, so
  // a profile stored beside it could never be cleared and would make every review UNSUPPORTED: it is not read
  it('drops reviewByModelProfile when Settings\' reviewer is not an OpenCode registration', () => {
    const oc = entry({ id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    const gemini = entry({ id: 'ext_0000ce11' })
    // The same id, its command changed to another agent's since the profile was picked
    const changed = entry({ id: 'ext_0000c0de', name: 'OpenCode', command: 'gemini', args: ['--acp'], preset: 'opencode' })
    expect(reviewerSettingsOf({ externalReviewers: [oc, gemini], reviewBy: 'ext_0000ce11', reviewByModelProfile: 'mp_0123456789ab' })).toEqual({ reviewers: [oc, gemini], reviewBy: 'ext_0000ce11' })
    expect(reviewerSettingsOf({ externalReviewers: [changed], reviewBy: 'ext_0000c0de', reviewByModelProfile: 'mp_0123456789ab' })).not.toHaveProperty('reviewByModelProfile')
    // An OpenCode registered by its own path is still OpenCode
    const byPath = entry({ id: 'ext_0000c0de', name: 'OpenCode', command: 'C:\\tools\\opencode.exe', args: ['acp'] })
    expect(reviewerSettingsOf({ externalReviewers: [byPath], reviewBy: 'ext_0000c0de', reviewByModelProfile: 'mp_0123456789ab' }).reviewByModelProfile).toBe('mp_0123456789ab')
  })
  // Model profiles design 3.11 (controller ruling 19): 다른 모델 요구 under Settings › 검토자, for every reviewer, so kept
  // with no reviewer chosen too; only true is kept, and an older build's file (no key) reads as off
  it('keeps reviewRequireDifferentModel only as true, with or without a reviewer chosen', () => {
    const oc = entry({ id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    expect(reviewerSettingsOf({ reviewRequireDifferentModel: true })).toEqual({ reviewers: [], reviewBy: null, reviewRequireDifferentModel: true })
    expect(reviewerSettingsOf({ externalReviewers: [oc], reviewBy: 'ext_0000c0de', reviewRequireDifferentModel: true })).toMatchObject({
      reviewBy: 'ext_0000c0de',
      reviewRequireDifferentModel: true
    })
    for (const bad of [false, 'true', 1, null, {}])
      expect(reviewerSettingsOf({ externalReviewers: [oc], reviewRequireDifferentModel: bad }), String(bad)).toEqual({ reviewers: [oc], reviewBy: null })
    expect(reviewerSettingsOf({ externalReviewers: [oc] })).not.toHaveProperty('reviewRequireDifferentModel')
  })
})

// What a save keeps (AppSettingsStore.setReviewerSettings, and what the app signs before it saves: agentRegistrations.ts)
describe('narrowedReviewerSettings', () => {
  const oc = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
  it('keeps what reviewerSettingsOf would read back from the saved file', () => {
    const v = { reviewers: [entry(), entry({ id: 'bad' }), oc], reviewBy: oc.id, reviewByModelProfile: 'mp_0123456789ab', reviewRequireDifferentModel: true as const }
    expect(narrowedReviewerSettings(v as never)).toEqual({ reviewers: [entry(), oc], reviewBy: oc.id, reviewByModelProfile: 'mp_0123456789ab', reviewRequireDifferentModel: true })
    expect(narrowedReviewerSettings({ reviewers: [entry()], reviewBy: 'ext_ffffffff' } as never)).toEqual({ reviewers: [entry()], reviewBy: null })
  })
  it('drops a secret value a caller put on a secret variable', () => {
    const r = entry({ env: [{ name: 'K', secret: true, value: 'sk-leak' }] })
    expect(JSON.stringify(narrowedReviewerSettings({ reviewers: [r], reviewBy: null } as never))).not.toContain('sk-leak')
  })
  it('never throws, whatever it is given', () => {
    for (const bad of [null, undefined, 5, 'x', [], { reviewers: 'x' }])
      expect(narrowedReviewerSettings(bad as never), String(bad)).toEqual({ reviewers: [], reviewBy: null })
  })
})

describe('helpers', () => {
  it('newExternalReviewerId is ext_ + 8 hex and differs between calls', () => {
    const a = newExternalReviewerId()
    expect(a).toMatch(/^ext_[0-9a-f]{8}$/)
    expect(newExternalReviewerId()).not.toBe(a)
  })
  it('chosenReviewer is the registered one reviewBy names, else null', () => {
    const s = of([entry()], 'ext_0123abcd')
    expect(chosenReviewer(s)?.command).toBe('gemini')
    expect(chosenReviewer(EMPTY_REVIEWER_SETTINGS)).toBeNull()
    expect(chosenReviewer({ reviewers: s.reviewers, reviewBy: null })).toBeNull()
  })
  // R8 (2026-12-12): a Task with 검토 ticked and no reviewer of its own is reviewed by Settings > 검토자's choice, and that
  // choice can be the Antigravity or OpenCode registration the agent search made, as it can be any registered reviewer
  it('Settings’ choice can be a detected Antigravity or OpenCode registration, kept through the settings file', () => {
    const agy = { id: 'ext_00000001', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity', source: 'detected' }
    const oc = { id: 'ext_00000002', name: 'OpenCode', command: 'C:\\npm\\opencode.cmd', args: ['acp'], preset: 'opencode', source: 'detected' }
    for (const pick of [agy, oc]) {
      const s = reviewerSettingsOf({ externalReviewers: [agy, oc], reviewBy: pick.id })
      expect(s.reviewBy).toBe(pick.id)
      expect(chosenReviewer(s)).toMatchObject({ id: pick.id, preset: pick.preset })
    }
  })
  // Hermes (spec 2026-12-19, the person's decision): it asks before no ordinary shell command, so a review cannot be held to
  // reading; it is no reviewer, and a choice of it from before reads as none
  it('Hermes reviews nothing: a choice of it reads as none, and no other registration is touched', () => {
    const hermes = { id: 'ext_0000000a', name: 'Hermes Agent', command: 'C:\\h\\bin\\hermes.exe', args: ['acp'], preset: 'hermes' as const, source: 'detected' }
    const gemini = entry()
    expect(canReview(hermes)).toBe(false)
    expect(canReview({ command: 'hermes', args: ['acp'] })).toBe(false)
    expect(canReview(gemini as never)).toBe(true)
    const s = reviewerSettingsOf({ externalReviewers: [hermes, gemini], reviewBy: hermes.id })
    expect(s.reviewers.map((r) => r.id)).toEqual([hermes.id, gemini.id])
    expect(s.reviewBy).toBeNull()
    expect(chosenReviewer({ reviewers: s.reviewers, reviewBy: hermes.id })).toBeNull()
    expect(chosenReviewer({ reviewers: s.reviewers, reviewBy: gemini.id as string })?.id).toBe(gemini.id)
  })
  it('presets are exact', () => {
    expect(REVIEWER_PRESETS).toEqual([
      { key: 'gemini', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] },
      { key: 'copilot', name: 'Copilot CLI', command: 'copilot', args: ['--acp'], version: { args: ['--version'], min: COPILOT_MIN_VERSION } },
      { key: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'], version: { args: ['--version'], min: OPENCODE_MIN_VERSION } },
      { key: 'antigravity', name: 'Google Antigravity', command: 'agy', args: ['acp'], version: { args: ['--version'] } },
      { key: 'deepseek-harness', name: 'DeepSeek Harness', command: 'dsh', args: ['--profile', 'acp'], version: { args: ['--version'], min: DEEPSEEK_MIN_VERSION } },
      { key: 'hermes', name: 'Hermes Agent', command: 'hermes', args: ['acp'], version: { args: ['acp', '--version'], min: HERMES_MIN_VERSION } },
      { key: 'grok', name: 'Grok Build', command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], version: { args: ['--version'], min: GROK_MIN_VERSION } },
      { key: 'kimi', name: 'Kimi Code', command: 'kimi', args: ['acp'], version: { args: ['--version'], min: KIMI_MIN_VERSION } },
      { key: 'qwen', name: 'Qwen Code', command: 'qwen', args: ['--acp'], version: { args: ['--version'], min: QWEN_MIN_VERSION } },
      { key: 'pi', name: 'Pi', command: 'pi', args: ['acp'], version: { args: ['--version'], min: PI_MIN_VERSION } }
    ])
  })
  it('starts OpenCode from 1.19.6, the version the real start check passed (batch C Task 15)', () => {
    expect(OPENCODE_MIN_VERSION).toBe('1.19.6')
  })
  // The version read keeps x.y.z only (parseCliVersion), so 0.3.0-rc.2, the oldest measured, reads as 0.3.0
  it('starts DeepSeek Harness from 0.3.0, its pre-releases included', () => {
    expect(DEEPSEEK_MIN_VERSION).toBe('0.3.0')
    expect(belowMinimum(parseCliVersion('dsh 0.3.0-rc.2'), DEEPSEEK_MIN_VERSION)).toBe(false)
    expect(belowMinimum(parseCliVersion('0.2.2-rc.5'), DEEPSEEK_MIN_VERSION)).toBe(true)
  })
  // `hermes acp --version` prints the bare version (1.0.7 measured, 2026-12-19)
  it('starts Hermes Agent from 1.0.7', () => {
    expect(HERMES_MIN_VERSION).toBe('1.0.7')
    expect(belowMinimum(parseCliVersion('1.0.7'), HERMES_MIN_VERSION)).toBe(false)
    expect(belowMinimum(parseCliVersion('1.0.6'), HERMES_MIN_VERSION)).toBe(true)
  })
  it('keeps a terminal program that is an absolute path, and drops any other value of it', () => {
    const at = (terminal: unknown) => of([entry({ command: 'C:\\npm\\dsh.cmd', args: ['--profile', 'acp'], preset: 'deepseek-harness', terminal })]).reviewers[0]
    expect(at('C:\\npm\\dsh-tui.cmd').terminal).toBe('C:\\npm\\dsh-tui.cmd')
    expect(at('/usr/bin/dsh-tui').terminal).toBe('/usr/bin/dsh-tui')
    for (const bad of ['dsh-tui', 'bin\\dsh-tui', '', 3, 'C:\\a\nb']) expect(at(bad)).not.toHaveProperty('terminal')
  })
  it('starts Copilot from 1.0.106, the first to say its state by itself and to leave a folder nobody signed in to alone', () => {
    expect(COPILOT_MIN_VERSION).toBe('1.0.106')
  })
  it('keeps the preset an agent was added from, and drops a key no preset has', () => {
    expect(of([entry({ name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })]).reviewers[0].preset).toBe('opencode')
    expect(of([entry({ preset: 'cursor' })]).reviewers[0]).not.toHaveProperty('preset')
    expect(of([entry({ preset: 3 })]).reviewers[0]).not.toHaveProperty('preset')
    expect(of([entry({ name: 'DeepSeek Harness', command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness' })]).reviewers[0].preset).toBe('deepseek-harness')
    expect(of([entry({ name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' })]).reviewers[0].preset).toBe('antigravity')
  })
})

describe('presetOf', () => {
  it('reads the stored key while the command is still that preset’s program', () => {
    expect(presetOf({ command: 'opencode', args: ['--print-logs', 'acp'], preset: 'opencode' })).toBe('opencode')
  })
  it('recognises a record saved before the key by its command’s file name and first argument', () => {
    expect(presetOf({ command: 'opencode', args: ['acp'] })).toBe('opencode')
    expect(presetOf({ command: 'C:\\Users\\a\\AppData\\Roaming\\npm\\opencode.cmd', args: ['acp'] })).toBe('opencode')
    expect(presetOf({ command: '/usr/local/bin/opencode', args: ['acp', '--port', '0'] })).toBe('opencode')
    expect(presetOf({ command: 'OpenCode.exe', args: ['acp'] })).toBe('opencode')
    expect(presetOf({ command: 'gemini', args: ['--acp'] })).toBe('gemini')
  })
  it('recognises Antigravity and DeepSeek Harness by program and every preset argument', () => {
    expect(presetOf({ command: 'agy', args: ['acp'] })).toBe('antigravity')
    expect(presetOf({ command: 'C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe', args: ['acp'] })).toBe('antigravity')
    expect(presetOf({ command: 'dsh', args: ['--profile', 'acp'] })).toBe('deepseek-harness')
    expect(presetOf({ command: 'dsh', args: ['--profile', 'acp', '--verbose'] })).toBe('deepseek-harness')
    expect(presetOf({ command: 'dsh', args: ['web'] })).toBeNull()
    expect(presetOf({ command: 'dsh', args: ['--profile'] })).toBeNull()
  })
  it('does not take a stored key over a command that is another program', () => {
    expect(presetOf({ command: 'gemini', args: ['--acp'], preset: 'opencode' })).toBe('gemini')
    expect(presetOf({ command: 'my-agent', args: ['acp'], preset: 'opencode' })).toBeNull()
  })
  it('is null for a command no preset names, or a preset program without its argument', () => {
    expect(presetOf({ command: 'my-agent', args: [] })).toBeNull()
    expect(presetOf({ command: 'opencode', args: ['serve'] })).toBeNull()
    expect(presetOf({ command: 'opencode', args: [] })).toBeNull()
  })
})

describe('readReviewerSettings', () => {
  it('is empty when there is no settings file', async () => {
    expect(await readReviewerSettings(file())).toEqual(EMPTY_REVIEWER_SETTINGS)
  })
  it('narrows a valid file', async () => {
    await fs.writeFile(file(), JSON.stringify({ externalReviewers: [entry()], reviewBy: 'ext_0123abcd' }))
    expect((await readReviewerSettings(file())).reviewBy).toBe('ext_0123abcd')
  })
  it('reads 다른 모델 요구 the app saved', async () => {
    await fs.writeFile(file(), JSON.stringify({ reviewRequireDifferentModel: true }))
    expect(await readReviewerSettings(file())).toEqual({ reviewers: [], reviewBy: null, reviewRequireDifferentModel: true })
  })
  it("reads the reviewer's model profile the app saved", async () => {
    const oc = entry({ name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    await fs.writeFile(file(), JSON.stringify({ externalReviewers: [oc], reviewBy: 'ext_0123abcd', reviewByModelProfile: 'mp_0123456789ab' }))
    expect((await readReviewerSettings(file())).reviewByModelProfile).toBe('mp_0123456789ab')
  })
  it('is empty for a valid file that does not name the fields', async () => {
    await fs.writeFile(file(), JSON.stringify({ theme: 'dark' }))
    expect(await readReviewerSettings(file())).toEqual(EMPTY_REVIEWER_SETTINGS)
  })
  it('throws RepairNeeded for a file holding an array', async () => {
    await fs.writeFile(file(), '[]')
    const err = await readReviewerSettings(file()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RepairNeeded)
    expect((err as RepairNeeded).file).toBe('app-settings.json')
  })
  it('throws RepairNeeded for a file that is not JSON or cannot be read', async () => {
    await fs.writeFile(file(), '{not json')
    await expect(readReviewerSettings(file())).rejects.toBeInstanceOf(RepairNeeded)
    await fs.rm(file())
    await fs.mkdir(file())
    await expect(readReviewerSettings(file())).rejects.toThrow(/could not be read/)
  })

  it('reads env through reviewerSettingsOf and leaves it out when empty', () => {
    const s = reviewerSettingsOf({ externalReviewers: [{ id: 'ext_0000000a', name: 'A', command: 'C:\\a.exe', args: [], env: [{ name: 'K', secret: false, value: 'v' }, { name: 'ASTERA_X', secret: false, value: 'v' }] }] })
    expect(s.reviewers[0].env).toEqual([{ name: 'K', secret: false, value: 'v' }])
    expect('env' in reviewerSettingsOf({ externalReviewers: [{ id: 'ext_0000000b', name: 'B', command: 'C:\\b.exe', args: [], env: [] }] }).reviewers[0]).toBe(false)
  })
})

// Provider plugin SDK §7: a declared agent reviews or works only with a chat side and the role its plugin claims; one the
// list does not hold keeps the choice (its start says why), so a list not read yet drops no reviewer
describe('canReview and canWork of a declared agent', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const reg = (id: string) => ({ command: '', args: [], plugin: `@acme/mock-agents:${id}` })
  it('follows the claim and the sides', () => {
    const base = { publisher: 'Acme', command: 'x-agent' }
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p', permissions: ['agents.register'], contributes: { agents: [
      { ...base, id: 'both', name: 'Both', roles: ['interactive', 'worker', 'reviewer'], acp: { args: [] } },
      { ...base, id: 'chat', name: 'Chat', command: 'y-agent', roles: ['interactive'], acp: { args: [] } },
      { ...base, id: 'term', name: 'Term', command: 'z-agent', roles: ['interactive', 'worker', 'reviewer'], terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' } }
    ] } }] }))
    expect([canReview(reg('both')), canWork(reg('both'))]).toEqual([true, true])
    expect([canReview(reg('chat')), canWork(reg('chat'))]).toEqual([false, false])
    expect([canReview(reg('term')), canWork(reg('term'))]).toEqual([false, false])
    expect([canReview(reg('gone')), canWork(reg('gone'))]).toEqual([true, true])
    expect(canWork({ command: 'hermes', args: ['acp'], preset: 'hermes' })).toBe(true)
  })
  it('keeps a declared reviewer chosen while the list is unread', () => {
    const r = { id: 'ext_0a1b2c3d', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:both' }
    expect(of([r], r.id).reviewBy).toBe(r.id)
  })
})
