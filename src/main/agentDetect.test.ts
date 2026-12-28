import { describe, it, expect } from 'vitest'
import { createAgentDetection } from './agentDetect'
import { SEARCH_PROGRAMS, type AgentSearchRecord, type SearchProgram } from '../core/agents/agentSearch'
import { reviewerSettingsOf, type ExternalReviewer, type ReviewerSettings } from '../core/settings/externalReviewers'

const AGY = 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe'
const OC = 'C:\\Users\\me\\AppData\\Roaming\\npm\\opencode.cmd'
const seq = (): (() => string) => {
  let n = 0
  return () => `ext_${String(++n).padStart(8, '0')}`
}
const detectedAgy: ExternalReviewer = { id: 'ext_00000001', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }

type Acp = Exclude<SearchProgram, 'claude' | 'codex'>
function harness(o: { reviewers?: ExternalReviewer[]; located?: Partial<Record<Acp, string | null>>; native?: Partial<Record<'claude' | 'codex', string | null>>; files?: string[]; failSave?: boolean; failSearch?: boolean; reverse?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  let settings: ReviewerSettings = { reviewers: o.reviewers ?? [], reviewBy: null }
  const located: Partial<Record<Acp, string | null>> = { agy: AGY, opencode: OC, ...o.located }
  const calls: string[] = []
  const log: string[] = []
  const native = { claude: null, codex: null, ...o.native }
  const written: AgentSearchRecord[] = []
  const pending: Array<() => void> = []
  const later = <T,>(v: T): Promise<T> => o.reverse ? new Promise((r) => pending.push(() => r(v))) : Promise.resolve(v)
  const files = new Set(o.files ?? [AGY, OC])
  const port = createAgentDetection({
    platform: 'win32',
    env: o.env ?? { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
    locate: (p) => { calls.push(p); return later(located[p] ?? null) },
    locateNative: (c) => { calls.push(c); return later(native[c]) },
    writeSearch: async (r) => { if (o.failSearch) throw new Error('nope'); written.push(r) },
    exists: (f) => files.has(f),
    settings: {
      get: () => settings,
      change: async (fn) => {
        const n = fn(settings)
        if (n === settings) return
        if (o.failSave) throw Object.assign(new Error('disk'), { code: 'EIO' })
        settings = reviewerSettingsOf({ externalReviewers: n.reviewers, reviewBy: n.reviewBy })
      }
    },
    newId: seq(),
    now: () => new Date('2026-12-11T00:00:00Z'),
    log: (m) => log.push(m)
  })
  return { port, calls, log, written, pending, get settings() { return settings } }
}

describe('createAgentDetection', () => {
  it('refresh registers opencode found on PATH, and only says where agy is', async () => {
    const h = harness()
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([{ id: 'ext_00000001', name: 'OpenCode', command: OC, args: ['acp'], preset: 'opencode', source: 'detected' }])
    const st = await h.port.state()
    expect(st.presets.antigravity).toEqual({ found: true, path: AGY })
    expect(typeof st.searchedAt).toBe('string')
  })
  it('agy not on PATH is found at its default place on Windows', async () => {
    const h = harness({ located: { agy: null, opencode: null }, files: [AGY] })
    await h.port.refresh()
    expect((await h.port.state()).presets.antigravity).toEqual({ found: true, path: AGY })
  })
  it('a profile that already registers opencode by hand gets no second one', async () => {
    const hand = { id: 'ext_a9e70001', name: 'oc', command: 'opencode', args: ['acp'] }
    const h = harness({ reviewers: [hand] })
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([hand])
  })
  it('a path changed by hand is never rewritten by a later search', async () => {
    const manual: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: 'D:\\tools\\agy.exe', args: ['acp'], preset: 'antigravity', source: 'manual' }
    const h = harness({ reviewers: [manual], located: { opencode: null } })
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([manual])
  })
  it('agy removed after its registration: the registration stays and its command reads missing', async () => {
    const h = harness({ reviewers: [detectedAgy], located: { agy: null, opencode: null }, files: [] })
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([detectedAgy])
    const st = await h.port.state()
    expect(st.presets.antigravity.found).toBe(false)
    expect(st.commandExists['ext_00000001']).toBe(false)
  })
  // The person's answer (2026-12-12): a program that moved is followed when the app starts, and said once in the log
  it('a detected registration whose program moved is pointed at the path the search found, one log line each', async () => {
    const moved = 'D:\\tools\\agy\\agy.exe'
    const h = harness({ reviewers: [{ ...detectedAgy, hidden: true }], located: { agy: moved, opencode: null }, files: [moved] })
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([{ ...detectedAgy, command: moved, hidden: true }])
    expect((await h.port.state()).commandExists['ext_00000001']).toBe(true)
    expect(h.log.filter((l) => l.includes('ext_00000001'))).toEqual([`agent search: Antigravity (ext_00000001) moved: ${AGY} -> ${moved}`])
  })
  it('a path changed by hand whose program is gone is not followed', async () => {
    const manual: ExternalReviewer = { ...detectedAgy, command: 'D:\\old\\agy.exe', source: 'manual' }
    const h = harness({ reviewers: [manual], located: { opencode: null }, files: [AGY] })
    await h.port.refresh()
    expect(h.settings.reviewers).toEqual([manual])
    expect(h.log).toEqual([])
  })
  // Final review M4: `C:\tools\agy` with only `agy.exe` beside it read missing, yet resolveAgentCommand starts it
  it('on Windows a path without a launcher extension reads there when a launcher beside it is', async () => {
    const typed: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: 'D:\\tools\\agy', args: ['acp'], preset: 'antigravity', source: 'manual' }
    const h = harness({ reviewers: [typed], located: { agy: null, opencode: null }, files: ['D:\\tools\\agy.exe'] })
    expect((await h.port.state()).commandExists['ext_0000000a']).toBe(true)
  })
  // Ruling R17: the entry gate asks at once whether a registration's command is there. peek answers main's memory as it
  // stands while a search is still under way, and starts none: an absolute command by its file, a bare preset name as not
  // found until a search found it.
  it('peek answers at once while a search runs: an absolute command by its file, a bare preset name as not found yet', async () => {
    const there: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }
    const gone: ExternalReviewer = { id: 'ext_0000000b', name: 'OpenCode', command: OC, args: ['acp'], preset: 'opencode', source: 'detected' }
    const bare: ExternalReviewer = { id: 'ext_0000000c', name: 'agy', command: 'agy', args: ['acp'] }
    const h = harness({ reviewers: [there, gone, bare], files: [AGY], reverse: true })
    const search = h.port.refresh()
    let stateAnswered = false
    void h.port.state().then(() => (stateAnswered = true))
    await Promise.resolve()
    const peek = h.port.peek()
    expect(peek.commandExists).toEqual({ [there.id]: true, [gone.id]: false, [bare.id]: false })
    expect(peek.searchedAt).toBeNull()
    // The search's own seven lookups, and nothing asked for peek; state still waits for the search
    expect(h.calls).toHaveLength(SEARCH_PROGRAMS.length)
    expect(stateAnswered).toBe(false)
    h.pending.splice(0).forEach((r) => r())
    await search
    expect(h.calls).toHaveLength(SEARCH_PROGRAMS.length)
  })
  it('a second refresh while one runs shares it, and state waits for it without a search of its own', async () => {
    const h = harness()
    const a = h.port.refresh()
    const b = h.port.refresh()
    const s = h.port.state()
    await Promise.all([a, b, s])
    expect(h.calls).toHaveLength(SEARCH_PROGRAMS.length)
  })
  it('at the most registrations it adds nothing and logs it', async () => {
    const reviewers = Array.from({ length: 50 }, (_, i) => ({ id: `ext_100000${String(i).padStart(2, '0')}`, name: `C${i}`, command: 'copilot', args: ['--acp'] }))
    const h = harness({ reviewers })
    await h.port.refresh()
    expect(h.settings.reviewers).toHaveLength(50)
    expect(h.log.some((l) => l.includes('50'))).toBe(true)
  })
  it('a settings save that fails is logged and refresh still answers what it found', async () => {
    const h = harness({ failSave: true })
    const st = await h.port.refresh()
    expect(st.presets.antigravity).toEqual({ found: true, path: AGY })
    expect(st.searchedAt).not.toBeNull()
    expect(h.log.some((l) => l.includes('could not be saved') && l.includes('EIO'))).toBe(true)
    await expect(h.port.state()).resolves.toBeTruthy()
  })
  it('all the lookups start before any finishes, and the record holds found paths and nulls', async () => {
    const GEM = 'C:\\Users\\me\\AppData\\Roaming\\npm\\gemini.exe'
    const h = harness({ reverse: true, located: { gemini: GEM }, files: [AGY, OC, GEM], native: { claude: 'C:\\bin\\claude.exe' } })
    const p = h.port.refresh()
    await Promise.resolve()
    expect(h.calls).toHaveLength(12)
    expect(new Set(h.calls)).toEqual(new Set(['claude', 'codex', 'agy', 'opencode', 'gemini', 'copilot', 'dsh', 'hermes', 'grok', 'kimi', 'qwen', 'pi']))
    for (const done of [...h.pending].reverse()) done()
    await p
    expect(h.written).toEqual([{
      searchedAt: '2026-12-11T00:00:00.000Z',
      programs: { claude: 'C:\\bin\\claude.exe', codex: null, agy: AGY, opencode: OC, gemini: GEM, copilot: null, dsh: null, hermes: null, grok: null, kimi: null, qwen: null, pi: null }
    }])
  })
  it('Grok Build, Kimi Code, Qwen Code, Pi and DeepSeek Harness are found and said, and never registered: each is an account', async () => {
    const KIMI = 'C:\\Users\\me\\.kimi-code\\bin\\kimi.exe'
    const QWEN = 'C:\\Users\\me\\AppData\\Roaming\\npm\\qwen.cmd'
    const DSH = 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd'
    const h = harness({ located: { agy: null, opencode: null, qwen: QWEN, grok: null, pi: null, dsh: DSH }, files: [KIMI, QWEN, DSH], env: { USERPROFILE: 'C:\\Users\\me' } })
    const { presets } = await h.port.refresh()
    expect(presets).toMatchObject({ kimi: { found: true, path: KIMI }, qwen: { found: true, path: QWEN }, grok: { found: false, path: null }, pi: { found: false, path: null }, 'deepseek-harness': { found: true, path: DSH } })
    expect(h.settings.reviewers).toEqual([])
  })
  // dsh-tui is another program than the dsh a person confirmed: it is looked for beside that dsh only, said with the
  // search, and kept on each DeepSeek account the search made, where its path is confirmed with the rest (design, Terminal)
  describe('DeepSeek Harness and its dsh-tui', () => {
    const DSH = 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd'
    const TUI = 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd'
    const account: ExternalReviewer = { id: 'ext_00000d01', name: 'DeepSeek work', command: DSH, args: ['--profile', 'acp'], preset: 'deepseek-harness', source: 'detected' }
    it('says where dsh-tui is, beside the dsh it found, and nothing when it is not there', async () => {
      const there = harness({ located: { agy: null, opencode: null, dsh: DSH }, files: [DSH, TUI] })
      expect((await there.port.refresh()).presets['deepseek-harness']).toEqual({ found: true, path: DSH, terminal: TUI })
      const none = harness({ located: { agy: null, opencode: null, dsh: DSH }, files: [DSH, 'C:\\other\\dsh-tui.cmd'] })
      expect((await none.port.refresh()).presets['deepseek-harness']).toEqual({ found: true, path: DSH })
    })
    it('keeps it on each account the search made, installed or taken away since, and leaves a registration by hand as it is', async () => {
      const manual: ExternalReviewer = { ...account, id: 'ext_00000d02', name: 'Mine', source: 'manual' }
      const h = harness({ reviewers: [account, manual], located: { agy: null, opencode: null, dsh: DSH }, files: [DSH, TUI] })
      await h.port.refresh()
      expect(h.settings.reviewers).toEqual([{ ...account, terminal: TUI }, manual])
      const gone = harness({ reviewers: [{ ...account, terminal: TUI }], located: { agy: null, opencode: null, dsh: DSH }, files: [DSH] })
      await gone.port.refresh()
      expect(gone.settings.reviewers).toEqual([account])
      // One there already, the same: nothing is saved again
      const same = harness({ reviewers: [{ ...account, terminal: TUI }], located: { agy: null, opencode: null, dsh: DSH }, files: [DSH, TUI] })
      const before = same.settings
      await same.port.refresh()
      expect(same.settings).toBe(before)
    })
  })
  it('a found gemini is written but never registered', async () => {
    const GEM = 'C:\\tools\\gemini.exe'
    const h = harness({ located: { gemini: GEM }, files: [AGY, OC, GEM] })
    await h.port.refresh()
    expect(h.written[0].programs.gemini).toBe(GEM)
    expect(h.settings.reviewers.map((r) => r.preset)).toEqual(['opencode'])
  })
  it('a search file that cannot be written is logged and refresh still answers', async () => {
    const h = harness({ failSearch: true })
    const st = await h.port.refresh()
    expect(st.presets.antigravity.found).toBe(true)
    expect(h.log.some((l) => l.includes('agent-search.json could not be written'))).toBe(true)
  })
})
