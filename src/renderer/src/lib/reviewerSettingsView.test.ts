import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import {
  argsOfLine,
  fieldsOfLine,
  lineOfReviewer,
  lineOfArgs,
  probeText,
  addedReviewerOf,
  reviewerChoicesOf,
  workerChoicesOf,
  reviewerChipName,
  showsOpencodeHint,
  externalNameOf,
  withReviewerAdded,
  withReviewerEdited,
  withChoiceKept,
  withReviewByModel,
  withRequireDifferentModel,
  withReviewerRemoved,
  withSearchJoined,
  withoutKey
} from './reviewerSettingsView'
import { MAX_EXTERNAL_REVIEWERS, reviewerSettingsOf, type ExternalReviewer, type ReviewerSettings } from '../../../core/settings/externalReviewers'

const rv = (n: number, over: Partial<ExternalReviewer> = {}): ExternalReviewer => ({
  id: `ext_0000000${n}`,
  name: `Reviewer ${n}`,
  command: 'agent',
  args: ['--acp'],
  ...over
})
const empty: ReviewerSettings = { reviewers: [], reviewBy: null }
const narrowed = (s: ReviewerSettings): ReviewerSettings =>
  reviewerSettingsOf({ externalReviewers: s.reviewers, reviewBy: s.reviewBy })

// Hermes (spec 2026-12-19, the person's decision): it is no reviewer, so Settings' 검토자 select does not offer it, while
// its row stays in the list below for work
describe('reviewerChoicesOf', () => {
  it('offers every registration but Hermes, in their order', () => {
    const s = reviewerSettingsOf({
      externalReviewers: [
        { id: 'ext_0000000a', name: 'Hermes Agent', command: 'hermes', args: ['acp'], preset: 'hermes' },
        { id: 'ext_0000000b', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] },
        { id: 'ext_0000000c', name: 'My Agent', command: '/opt/a', args: [] }
      ],
      reviewBy: null
    })
    expect(reviewerChoicesOf(s).map((r) => r.id)).toEqual(['ext_0000000b', 'ext_0000000c'])
    expect(reviewerChoicesOf(null)).toEqual([])
  })
})

// Provider plugin SDK §7: a plugin's agent reviews or works only with a chat side and the role its plugin claims, and is
// offered only while it can start; the reviewer already chosen stays shown, so the person sees what is set
describe('a plugin\u2019s agent in the reviewer and worker choices', () => {
  const agent = (id: string, roles: string[], more: Record<string, unknown> = {}) => ({ id, name: id, publisher: 'Acme', command: `${id}-agent`, roles, acp: { args: ['acp'] }, ...more })
  const reg = (n: number, plugin: string): ExternalReviewer => ({ id: `ext_0000001${n}`, name: plugin, command: '', args: [], plugin })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('offers one whose plugin claims the role and that can start, and the chosen reviewer whatever it is', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [
      { id: '@acme/a', displayName: 'A', enabled: true, status: 'ready', dir: '/p/a', permissions: ['agents.register'], contributes: { agents: [agent('both', ['interactive', 'worker', 'reviewer']), agent('chat', ['interactive']), agent('term', ['interactive', 'worker', 'reviewer'], { acp: undefined, terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' } })] } },
      { id: '@acme/off', displayName: 'Off', enabled: false, status: 'ready', dir: '/p/o', permissions: ['agents.register'], contributes: { agents: [agent('off', ['interactive', 'worker', 'reviewer'])] } }
    ] }))
    const regs = [reg(0, '@acme/a:both'), reg(1, '@acme/a:chat'), reg(2, '@acme/a:term'), reg(3, '@acme/off:off'), reg(4, '@acme/gone:x'), rv(5)]
    expect(reviewerChoicesOf({ reviewers: regs, reviewBy: null }).map((r) => r.id)).toEqual(['ext_00000010', 'ext_00000005'])
    expect(reviewerChoicesOf({ reviewers: regs, reviewBy: 'ext_00000013' }).map((r) => r.id)).toEqual(['ext_00000010', 'ext_00000013', 'ext_00000005'])
    expect(workerChoicesOf(regs).map((r) => r.id)).toEqual(['ext_00000010', 'ext_00000005'])
    // New Task offers its external workers by this rule
    const task = readFileSync(new URL('../components/NewTaskModal.tsx', import.meta.url), 'utf8')
    expect(task).toContain('workerChoicesOf(s.reviewers).map((r) =>')
    // Each with its agent's logo, a plugin's agent's its plugin's, as New Session draws them
    expect(task).toContain("icon: <AgentBadge kind={agentBadgeKindOf(a.catalogId) ?? 'custom'} agentId={a.catalogId} />")
    expect(readFileSync(new URL('../components/ReviewerSettings.tsx', import.meta.url), 'utf8')).toContain(
      "...reviewerChoicesOf(settings).map((r) => ({ value: r.id, label: r.name, icon: <AgentBadge kind={agentBadgeKindOf(catalogIdOf(r)) ?? 'custom'} agentId={catalogIdOf(r)} /> }))"
    )
  })
})

describe('withReviewerAdded', () => {
  it('adds with a fresh id, trimmed, and the result survives the store narrowing unchanged', () => {
    const r = withReviewerAdded(empty, { name: '  Gemini CLI ', command: ' gemini ', args: ['--acp'] })
    if ('error' in r) throw new Error('unexpected')
    expect(r.reviewers).toHaveLength(1)
    expect(r.reviewers[0]).toMatchObject({ name: 'Gemini CLI', command: 'gemini', args: ['--acp'] })
    expect(r.reviewers[0].id).toMatch(/^ext_[0-9a-f]{8}$/)
    expect(r.reviewBy).toBeNull()
    expect(narrowed(r)).toEqual(r)
  })

  it('keeps the preset an agent is added from, and the store keeps it too', () => {
    const r = withReviewerAdded(empty, { name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    if ('error' in r) throw new Error('unexpected')
    expect(r.reviewers[0].preset).toBe('opencode')
    expect(narrowed(r)).toEqual(r)
    const custom = withReviewerAdded(empty, { name: 'Mine', command: 'mine', args: [] })
    if ('error' in custom) throw new Error('unexpected')
    expect(custom.reviewers[0]).not.toHaveProperty('preset')
  })

  it.each([
    ['empty name', { name: '   ', command: 'x', args: [] as string[] }, 'name'],
    ['41 character name', { name: 'a'.repeat(41), command: 'x', args: [] as string[] }, 'name'],
    ['two-line name', { name: 'a\nb', command: 'x', args: [] as string[] }, 'name'],
    ['empty command', { name: 'A', command: '  ', args: [] as string[] }, 'command'],
    ['two-line command', { name: 'A', command: 'a\nb', args: [] as string[] }, 'command'],
    ['21 args', { name: 'A', command: 'x', args: Array.from({ length: 21 }, () => 'a') }, 'command'],
    // Final fix wave A2: a relative path would run a program from the reviewed folder
    ['a relative command path', { name: 'A', command: './agent', args: [] as string[] }, 'command'],
    ['a relative command path with a backslash', { name: 'A', command: ['bin', 'agent'].join(String.fromCharCode(92)), args: [] as string[] }, 'command']
  ])('refuses %s', (_label, input, error) => {
    expect(withReviewerAdded(empty, input)).toEqual({ error })
  })

  it('accepts a 40 character name and 20 args', () => {
    const r = withReviewerAdded(empty, { name: 'a'.repeat(40), command: 'x', args: Array.from({ length: 20 }, () => 'a') })
    expect('error' in r).toBe(false)
  })

  it('refuses past the limit', () => {
    const full: ReviewerSettings = {
      reviewers: Array.from({ length: MAX_EXTERNAL_REVIEWERS }, (_, i) => rv(i)),
      reviewBy: null
    }
    expect(withReviewerAdded(full, { name: 'A', command: 'x', args: [] })).toEqual({ error: 'limit' })
  })

  it('keeps the choice', () => {
    const s: ReviewerSettings = { reviewers: [rv(1)], reviewBy: rv(1).id }
    const r = withReviewerAdded(s, { name: 'B', command: 'x', args: [] })
    if ('error' in r) throw new Error('unexpected')
    expect(r.reviewBy).toBe(rv(1).id)
    expect(r.reviewers).toHaveLength(2)
  })
})

// G3 (fix round 2): adding an agent again over a hidden registration of the same agent (Settings > 계정's ×) shows that
// one again; no second row of the same name. The form's name is taken. Its command line stays the registration's own when
// the form says the preset's own line (what picking the preset fills); a command line the person typed replaces it, as an
// edit would, so one the start-up search found becomes the person's. It takes no room, so the limit does not refuse it.
describe('withReviewerAdded over a hidden registration of the same agent', () => {
  const AGY: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity', source: 'detected', hidden: true }
  it('shows the hidden one again, its own command line kept, from the preset’s line', () => {
    const r = withReviewerAdded({ reviewers: [rv(1), AGY], reviewBy: null }, { name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' })
    if ('error' in r) throw new Error(r.error)
    expect(r.reviewers).toEqual([rv(1), { id: AGY.id, name: 'Google Antigravity', command: AGY.command, args: ['acp'], preset: 'antigravity', source: 'detected' }])
    expect(narrowed(r)).toEqual(r)
  })
  it('takes a command line the person typed, as an edit would', () => {
    const r = withReviewerAdded({ reviewers: [AGY], reviewBy: null }, { name: 'Antigravity', command: 'D:\\tools\\agy.exe', args: ['acp', '--x'], preset: 'antigravity' })
    if ('error' in r) throw new Error(r.error)
    expect(r.reviewers).toEqual([{ id: AGY.id, name: 'Antigravity', command: 'D:\\tools\\agy.exe', args: ['acp', '--x'], preset: 'antigravity', source: 'manual' }])
  })
  it('reads the agent from the command line too, the custom form included, and takes no room', () => {
    const full: ReviewerSettings = { reviewers: [...Array.from({ length: MAX_EXTERNAL_REVIEWERS - 1 }, (_, i) => rv(i)), AGY], reviewBy: null }
    const r = withReviewerAdded(full, { name: 'Antigravity', command: 'agy', args: ['acp'] })
    if ('error' in r) throw new Error(r.error)
    expect(r.reviewers).toHaveLength(MAX_EXTERNAL_REVIEWERS)
    expect(r.reviewers.filter((x) => x.hidden === true)).toEqual([])
  })
  it('adds a new one for another agent, or when none of that agent is hidden', () => {
    const shown = { ...AGY, hidden: undefined }
    const r = withReviewerAdded({ reviewers: [AGY], reviewBy: null }, { name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    if ('error' in r) throw new Error(r.error)
    expect(r.reviewers.map((x) => x.name)).toEqual(['Antigravity', 'OpenCode'])
    expect(r.reviewers[0].hidden).toBe(true)
    const again = withReviewerAdded({ reviewers: [shown], reviewBy: null }, { name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' })
    if ('error' in again) throw new Error(again.error)
    expect(again.reviewers).toHaveLength(2)
  })
  // Custom agents: the variables are the registration's, so one shown again keeps them (and main keeps their secret values)
  it('keeps the variables of the one shown again, whichever command line it takes', () => {
    const env: ExternalReviewer['env'] = [{ name: 'MY_API_KEY', secret: true }, { name: 'MODE', secret: false, value: 'fast' }]
    for (const command of ['agy', 'D:\\tools\\agy.exe']) {
      const r = withReviewerAdded({ reviewers: [{ ...AGY, env }], reviewBy: null }, { name: 'Antigravity', command, args: ['acp'], preset: 'antigravity' })
      if ('error' in r) throw new Error(r.error)
      expect(r.reviewers[0].env, command).toEqual(env)
      expect(narrowed(r)).toEqual(r)
    }
  })
})

// The registration an add makes, for its confirm: a new id, or a hidden one shown again
describe('addedReviewerOf', () => {
  const AGY: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity', hidden: true }
  it('finds the new registration of an add', () => {
    const s: ReviewerSettings = { reviewers: [rv(1)], reviewBy: null }
    const r = withReviewerAdded(s, { name: 'Mine', command: 'mine', args: [] })
    if ('error' in r) throw new Error(r.error)
    expect(addedReviewerOf(s, r)).toBe(r.reviewers[1])
  })
  it('finds a hidden registration an add shows again', () => {
    const s: ReviewerSettings = { reviewers: [rv(1), AGY], reviewBy: null }
    const r = withReviewerAdded(s, { name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' })
    if ('error' in r) throw new Error(r.error)
    expect(addedReviewerOf(s, r)).toMatchObject({ id: AGY.id, name: 'Antigravity' })
  })
  it('finds none when nothing was added', () => {
    const s: ReviewerSettings = { reviewers: [rv(1), AGY], reviewBy: null }
    expect(addedReviewerOf(s, s)).toBeUndefined()
  })
})

// Final fix wave E3: a saved edit drops the reviewer's shown Test result
describe('withoutKey', () => {
  it('drops one entry and keeps the rest, leaving the input as it was', () => {
    const results = { a: { ok: true, text: 'x' }, b: { ok: false, text: 'y' } }
    expect(withoutKey(results, 'a')).toEqual({ b: { ok: false, text: 'y' } })
    expect(withoutKey(results, 'c')).toEqual(results)
    expect(results).toHaveProperty('a')
  })
})

describe('withReviewerRemoved', () => {
  it('returns the choice to automatic when the chosen one goes', () => {
    const s: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(1).id }
    expect(withReviewerRemoved(s, rv(1).id)).toEqual({ reviewers: [rv(2)], reviewBy: null })
  })
  it('keeps the choice when another goes', () => {
    const s: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(1).id }
    expect(withReviewerRemoved(s, rv(2).id)).toEqual({ reviewers: [rv(1)], reviewBy: rv(1).id })
  })
  it('ignores an unknown id', () => {
    const s: ReviewerSettings = { reviewers: [rv(1)], reviewBy: null }
    expect(withReviewerRemoved(s, 'ext_ffffffff')).toEqual(s)
  })
})

describe('withReviewerEdited', () => {
  it('keeps where the agent came from and whether it is hidden through an edit', () => {
    const agy = rv(1, { name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity', source: 'detected', hidden: true })
    expect(withReviewerEdited({ reviewers: [agy], reviewBy: null }, { id: agy.id, name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'] })).toEqual({ reviewers: [agy], reviewBy: null })
  })
  // F3: the start-up search follows a program it registered that moved, and never one the person typed. A program typed
  // here over a found one is the person's from then on; a name or arguments edited leave it the search's.
  it('makes a found agent the person’s once its program is typed here, and keeps it found for a name or arguments', () => {
    const agy = rv(1, { name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity', source: 'detected' })
    const typed = withReviewerEdited({ reviewers: [agy], reviewBy: null }, { id: agy.id, name: 'Antigravity', command: 'D:\\agy.exe', args: ['acp'] })
    expect(typed).toEqual({ reviewers: [{ ...agy, command: 'D:\\agy.exe', source: 'manual' }], reviewBy: null })
    expect(narrowed(typed as ReviewerSettings)).toEqual(typed)
    const renamed = withReviewerEdited({ reviewers: [agy], reviewBy: null }, { id: agy.id, name: 'Agy', command: 'C:\\agy\\agy.exe', args: ['acp', '-v'] })
    expect(renamed).toEqual({ reviewers: [{ ...agy, name: 'Agy', args: ['acp', '-v'] }], reviewBy: null })
  })
  it('replaces the reviewer by id, trimmed, keeping the choice', () => {
    const s: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(2).id }
    const r = withReviewerEdited(s, { ...rv(2), name: ' New ', command: ' cmd ', args: ['a b'] })
    expect(r).toEqual({ reviewers: [rv(1), { ...rv(2), name: 'New', command: 'cmd', args: ['a b'] }], reviewBy: rv(2).id })
    expect(narrowed(r as ReviewerSettings)).toEqual(r)
  })
  it('keeps the preset the agent was added from through an edit of its line', () => {
    const oc = rv(1, { name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' })
    const r = withReviewerEdited({ reviewers: [oc], reviewBy: null }, { id: oc.id, name: 'OpenCode', command: 'opencode', args: ['acp', '--print-logs'] })
    expect(r).toEqual({ reviewers: [{ ...oc, args: ['acp', '--print-logs'] }], reviewBy: null })
    expect(narrowed(r as ReviewerSettings)).toEqual(r)
  })
  // Custom agents (Task 8 left it behind): the row's edit, which carries no variables, used to drop them in `cleaned`,
  // and main then tidied the secret values of the variables gone
  it('an edit keeps the registration’s env', () => {
    const R = rv(1, { env: [{ name: 'MY_API_KEY', secret: true }, { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }] })
    const S: ReviewerSettings = { reviewers: [R], reviewBy: null }
    expect((withReviewerEdited(S, { id: R.id, name: 'X', command: R.command, args: R.args }) as ReviewerSettings).reviewers[0].env).toEqual(R.env)
    // A command line edited keeps them too, and the result survives the store narrowing
    const moved = withReviewerEdited(S, { id: R.id, name: R.name, command: 'other', args: ['--acp'] }) as ReviewerSettings
    expect(moved.reviewers[0]).toEqual({ ...R, command: 'other' })
    expect(narrowed(moved)).toEqual(moved)
  })
  it('an edit that carries variables (the 자세히 dialog) sets them, and an empty list removes them', () => {
    const R = rv(1, { env: [{ name: 'MY_API_KEY', secret: true }] })
    const S: ReviewerSettings = { reviewers: [R], reviewBy: null }
    const env: ExternalReviewer['env'] = [{ name: 'MODE', secret: false, value: 'fast' }, { name: 'MY_API_KEY', secret: true }]
    const set = withReviewerEdited(S, { ...R, env }) as ReviewerSettings
    expect(set.reviewers[0]).toEqual({ ...R, env })
    expect(narrowed(set)).toEqual(set)
    const none = withReviewerEdited(S, { ...R, env: [] }) as ReviewerSettings
    expect(none.reviewers[0]).toEqual(rv(1))
    expect(none.reviewers[0]).not.toHaveProperty('env')
    // A registration with none stays with none through a row edit
    expect((withReviewerEdited({ reviewers: [rv(2)], reviewBy: null }, { ...rv(2), name: 'Y' }) as ReviewerSettings).reviewers[0]).not.toHaveProperty('env')
  })
  it.each([
    [{ name: '', command: 'x' }, 'name'],
    [{ name: 'A', command: '' }, 'command'],
    [{ name: 'A', command: 'tools/agent' }, 'command']
  ])('refuses %j', (over, error) => {
    expect(withReviewerEdited({ reviewers: [rv(1)], reviewBy: null }, { ...rv(1), ...over })).toEqual({ error })
  })
})

describe('args line', () => {
  it.each([
    ['', []],
    ['--acp', ['--acp']],
    ['  acp   --verbose ', ['acp', '--verbose']],
    ['--dir "C:\\My Projects\\x" --flag', ['--dir', 'C:\\My Projects\\x', '--flag']],
    ['--name="a b"', ['--name=a b']],
    ['a "" b', ['a', '', 'b']],
    // A backslash is always a literal character, also right before a closing quote
    ['--root "C:\\Program Files\\x\\" --acp', ['--root', 'C:\\Program Files\\x\\', '--acp']],
    ['--root="C:\\a b\\"', ['--root=C:\\a b\\']],
    // Two quotes in a row inside a quoted section are one quote
    ['"say ""hi""" x', ['say "hi"', 'x']]
  ])('parses %j', (line, args) => {
    expect(argsOfLine(line)).toEqual(args)
  })

  it.each([
    [[]],
    [['--acp']],
    [['--dir', 'C:\\My Projects\\x', '--flag']],
    [['a b', 'c', '']],
    [['--name=a b']],
    [['say "hi"', 'x']],
    [['C:\\Program Files\\x\\']],
    [['a b\\', 'c']],
    [['']],
    [['--k=v w']],
    [['\\\\server\\share\\dir with space\\']],
    [['plain', '--acp']],
    [['"']],
    [['a\\"b']]
  ])('round trips %j', (args) => {
    expect(argsOfLine(lineOfArgs(args))).toEqual(args)
  })

  it('writes an arg with a space in quotes', () => {
    expect(lineOfArgs(['a b', 'c'])).toBe('"a b" c')
  })

  it('leaves a plain arg and a backslash path without spaces unquoted', () => {
    expect(lineOfArgs(['--acp', 'C:\\tools\\agent.cmd'])).toBe('--acp C:\\tools\\agent.cmd')
  })
})

describe('reviewerChipName', () => {
  it('leaves 20 characters alone and cuts longer with an ellipsis', () => {
    expect(reviewerChipName('a'.repeat(20))).toBe('a'.repeat(20))
    expect(reviewerChipName('a'.repeat(21))).toBe('a'.repeat(20) + '…')
  })
})

describe('externalNameOf', () => {
  it('names an external reviewer, an external agent (its id until its name is read), and nothing else', () => {
    expect(externalNameOf({ externalReviewer: { id: 'ext_1', name: 'Gemini CLI' } })).toBe('Gemini CLI')
    expect(externalNameOf({ externalAgent: { id: 'ext_2', name: 'OpenCode' } })).toBe('OpenCode')
    expect(externalNameOf({ externalAgent: { id: 'ext_2', name: '' } })).toBe('ext_2')
    expect(externalNameOf({})).toBeUndefined()
  })
})

describe('probeText', () => {
  const t = (key: string, p?: Record<string, unknown>): string => `${key} ${JSON.stringify(p ?? {})}`
  it('names the agent by title, else name, with the version', () => {
    expect(probeText({ ok: true, agent: { title: 'Gemini', name: 'g', version: '1.2' } }, t as never)).toBe(
      'settings.reviewer.test.ok {"agent":"Gemini 1.2"}'
    )
    expect(probeText({ ok: true, agent: { name: 'g' } }, t as never)).toBe('settings.reviewer.test.ok {"agent":"g"}')
    expect(probeText({ ok: true, agent: {} }, t as never)).toBe('settings.reviewer.test.ok {"agent":""}')
  })
  it('falls back to the version the agent printed when its info has none', () => {
    expect(probeText({ ok: true, agent: { name: 'OpenCode' }, cliVersion: '1.19.6' }, t as never)).toBe('settings.reviewer.test.ok {"agent":"OpenCode 1.19.6"}')
    expect(probeText({ ok: true, agent: { name: 'OpenCode', version: '1.19.6' }, cliVersion: '1.19.6' }, t as never)).toBe('settings.reviewer.test.ok {"agent":"OpenCode 1.19.6"}')
  })
  it('words an agent older than its minimum with both versions', () => {
    expect(probeText({ ok: false, kind: 'too-old', message: 'm', version: '0.9.0', min: '1.0.0' }, t as never)).toBe(
      'settings.reviewer.test.too-old {"version":"0.9.0","min":"1.0.0"}'
    )
  })
  it.each([
    ['not-found', 'settings.reviewer.test.not-found {}'],
    ['timeout', 'settings.reviewer.test.timeout {}'],
    ['unsupported-version', 'settings.reviewer.test.unsupported-version {}'],
    ['sign-in', 'settings.reviewer.test.sign-in {"message":"m"}'],
    ['exited', 'settings.reviewer.test.failed {"message":"m"}'],
    ['violation', 'settings.reviewer.test.failed {"message":"m"}'],
    ['protocol', 'settings.reviewer.test.failed {"message":"m"}']
  ] as const)('words %s', (kind, text) => {
    expect(probeText({ ok: false, kind, message: 'm' }, t as never)).toBe(text)
  })
  // Ruling R1: the launch gate's refusal, by its code, naming the registration
  it.each([
    ['AGENT_UNTRUSTED', 'agents.refusal.untrusted {"agent":"My agent"}'],
    ['AGENT_SECRET_MISSING', 'agents.refusal.secretMissing {"agent":"My agent","names":""}'],
    ['AGENT_TRUST_UNAVAILABLE', 'agents.refusal.unavailable {"agent":"My agent"}']
  ] as const)('words a refusal %s with the registration name', (code, text) => {
    expect(probeText({ ok: false, kind: 'refused', code, message: 'm' }, t as never, 'My agent')).toBe(text)
  })
  it('words a refusal with an empty name when the caller does not know it', () => {
    expect(probeText({ ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'm' }, t as never)).toBe('agents.refusal.untrusted {"agent":""}')
  })
  // Ruling R6: the refusal names the secrets that are missing
  it('names the missing secrets of a refusal, joined with a comma', () => {
    expect(probeText({ ok: false, kind: 'refused', code: 'AGENT_SECRET_MISSING', message: 'm', missing: ['MY_API_KEY', 'OTHER_TOKEN'] }, t as never, 'My agent')).toBe(
      'agents.refusal.secretMissing {"agent":"My agent","names":"MY_API_KEY, OTHER_TOKEN"}'
    )
  })
})

describe('showsOpencodeHint', () => {
  const settings = (reviewers: ExternalReviewer[]): ReviewerSettings => ({ reviewers, reviewBy: null })
  it('shows while an OpenCode is registered, by its key or by its command line', () => {
    expect(showsOpencodeHint(settings([rv(1, { command: 'opencode', args: ['acp'], preset: 'opencode' })]), 'custom')).toBe(true)
    expect(showsOpencodeHint(settings([rv(1, { command: 'opencode', args: ['acp'] })]), 'custom')).toBe(true)
  })
  it('shows while OpenCode is picked in the add form', () => {
    expect(showsOpencodeHint(settings([]), 'opencode')).toBe(true)
  })
  it('stays hidden for other agents', () => {
    expect(showsOpencodeHint(settings([rv(1, { command: 'gemini', args: ['--acp'] })]), 'gemini')).toBe(false)
    expect(showsOpencodeHint(null, 'custom')).toBe(false)
  })
})

describe('the command line', () => {
  const WIN = ['C:', 'Program Files', 'g.exe'].join(String.fromCharCode(92))
  it('splits into command and args, and a path with a space stays one command', () => {
    expect(fieldsOfLine('G', 'gemini --acp')).toEqual({ name: 'G', command: 'gemini', args: ['--acp'] })
    expect(fieldsOfLine('G', '"' + WIN + '" acp')).toEqual({ name: 'G', command: WIN, args: ['acp'] })
    expect(fieldsOfLine('G', '   ')).toEqual({ name: 'G', command: '', args: [] })
  })
  it('round trips a reviewer through its line', () => {
    for (const r of [rv(1), rv(2, { command: WIN, args: ['a b', 'c'] })]) {
      expect(fieldsOfLine(r.name, lineOfReviewer(r))).toEqual({ name: r.name, command: r.command, args: r.args })
    }
  })
})

// Settings > 검토자 shows the list at once and the start-up agent search's registrations join it when the search ends: a save
// writes the whole list back, so what the search registered must not be dropped by a list read before it
describe('withSearchJoined', () => {
  const agy = rv(9, { name: 'Antigravity', preset: 'antigravity', source: 'detected' })
  const before: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(1).id }
  const after: ReviewerSettings = { reviewers: [rv(1), rv(2), agy], reviewBy: rv(1).id }
  it('adds the registrations the search made to the list on screen, after its rows', () => {
    expect(withSearchJoined(before, before, after)).toEqual(after)
  })
  it('keeps the edits made on screen meanwhile: a removal stays removed, a rename stays, the choice stays', () => {
    const edited: ReviewerSettings = { reviewers: [{ ...rv(2), name: 'Mine' }], reviewBy: null }
    expect(withSearchJoined(edited, before, after)).toEqual({ reviewers: [{ ...rv(2), name: 'Mine' }, agy], reviewBy: null })
  })
  it('adds nothing twice, and gives the same list back when nothing joins', () => {
    expect(withSearchJoined(after, before, after)).toBe(after)
    expect(withSearchJoined(before, before, before)).toBe(before)
  })
  it('takes the whole list after a first read that failed, keeping a choice made on screen', () => {
    const empty: ReviewerSettings = { reviewers: [], reviewBy: null }
    expect(withSearchJoined(empty, null, after)).toEqual(after)
    expect(withSearchJoined({ reviewers: [rv(3)], reviewBy: rv(3).id }, null, after)).toEqual({ reviewers: [rv(3), rv(1), rv(2), agy], reviewBy: rv(3).id })
  })
})

// Model profiles design 3.7 (Ruling 18): the model profile Settings' reviewer reviews on goes with the reviewer it was picked for
describe('the reviewer model profile (reviewByModelProfile)', () => {
  const MP = 'mp_0123456789ab'
  const on: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(1).id, reviewByModelProfile: MP }

  it('withReviewByModel picks it beside the chosen reviewer, and clears it with an empty pick', () => {
    const { reviewByModelProfile: _m, ...off } = on
    expect(withReviewByModel(off, MP)).toEqual(on)
    expect(withReviewByModel(on, '')).toEqual(off)
    // Automatic has no reviewer to pick one for
    expect(withReviewByModel({ ...off, reviewBy: null }, MP)).toEqual({ ...off, reviewBy: null })
  })

  it('withChoiceKept keeps it while the choice stays, and drops it when the choice changes or goes to automatic', () => {
    expect(withChoiceKept(on, { ...on, reviewers: [rv(1), rv(2), rv(3)] })).toEqual({ ...on, reviewers: [rv(1), rv(2), rv(3)] })
    expect(withChoiceKept(on, { ...on, reviewBy: rv(2).id })).toEqual({ reviewers: [rv(1), rv(2)], reviewBy: rv(2).id })
    expect(withChoiceKept(on, { ...on, reviewBy: null })).toEqual({ reviewers: [rv(1), rv(2)], reviewBy: null })
  })

  it('removing the chosen reviewer drops it; removing another keeps it', () => {
    expect(withReviewerRemoved(on, rv(1).id)).toEqual({ reviewers: [rv(2)], reviewBy: null })
    expect(withReviewerRemoved(on, rv(2).id)).toEqual({ reviewers: [rv(1)], reviewBy: rv(1).id, reviewByModelProfile: MP })
  })

  it('a search joined after keeps it beside the same choice', () => {
    const agy = rv(3, { name: 'Antigravity' })
    expect(withSearchJoined(on, on, { ...on, reviewers: [...on.reviewers, agy] })).toEqual({ ...on, reviewers: [...on.reviewers, agy] })
  })
})

// Model profiles design 3.11 (controller ruling 19): 다른 모델 요구 is for every reviewer, so nothing about the choice drops it
describe('다른 모델 요구 (reviewRequireDifferentModel)', () => {
  const on: ReviewerSettings = { reviewers: [rv(1), rv(2)], reviewBy: rv(1).id, reviewRequireDifferentModel: true }
  const { reviewRequireDifferentModel: _r, ...off } = on

  it('withRequireDifferentModel ticks it as true and unticks it to absent, for automatic too', () => {
    expect(withRequireDifferentModel(off, true)).toEqual(on)
    expect(withRequireDifferentModel(on, false)).toEqual(off)
    expect(withRequireDifferentModel({ ...off, reviewBy: null }, true)).toEqual({ ...off, reviewBy: null, reviewRequireDifferentModel: true })
  })

  it('stays when the reviewer is chosen again, goes to automatic, or is removed, and when a search joins', () => {
    expect(withChoiceKept(on, { ...on, reviewBy: rv(2).id })).toEqual({ ...on, reviewBy: rv(2).id })
    expect(withChoiceKept(on, { ...on, reviewBy: null })).toEqual({ ...on, reviewBy: null })
    expect(withReviewerRemoved(on, rv(1).id)).toEqual({ reviewers: [rv(2)], reviewBy: null, reviewRequireDifferentModel: true })
    expect(withReviewerRemoved(on, rv(2).id)).toEqual({ reviewers: [rv(1)], reviewBy: rv(1).id, reviewRequireDifferentModel: true })
    const agy = rv(3, { name: 'Antigravity' })
    expect(withSearchJoined(on, on, { ...off, reviewers: [...on.reviewers, agy] })).toEqual({ ...on, reviewers: [...on.reviewers, agy] })
    expect(withSearchJoined({ ...on, reviewBy: null }, null, { ...off, reviewers: [agy] })).toEqual({ reviewers: [rv(1), rv(2), agy], reviewBy: rv(1).id, reviewRequireDifferentModel: true })
    // A first read that failed showed it off: the file's tick is taken, so the next save does not turn it off
    expect(withSearchJoined({ reviewers: [], reviewBy: null }, null, on)).toEqual(on)
    expect(withSearchJoined({ reviewers: [], reviewBy: null }, null, { reviewers: [], reviewBy: null, reviewRequireDifferentModel: true })).toEqual({ reviewers: [], reviewBy: null, reviewRequireDifferentModel: true })
    // Survives the store's narrowing unchanged
    expect(reviewerSettingsOf({ externalReviewers: on.reviewers, reviewBy: on.reviewBy, reviewRequireDifferentModel: true })).toEqual(on)
  })
})
