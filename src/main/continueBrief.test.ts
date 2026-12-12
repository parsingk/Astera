// The continue memo (release step 7, Task 5; ruling 7): a conversation of any agent briefs a new session of another agent.
// The memo is the tab-resume handover memo (buildTabResumeText's) plus a SOURCE CONVERSATION line; an agent's conversation
// comes from its history preview (a copy of its store, read by the history index), a Claude or Codex one from its
// transcript. Fixtures only: no agent store and no real git are read.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildContinueBrief, continueBriefOf, continuePromptOf, continueSpawn } from './continueBrief'
import { buildTabResumeText, tabResumeLine } from '../core/orchestration/exec/resumePacket'
import { sanitizeResumePrompt } from '../core/sessions/commands'
import type { HistoryEntry, TranscriptMessage } from '../core/types'
import type { TranscriptResumeMaterial } from '../core/history/parser'
import type { Handoff } from '../core/handoff/types'
import type { GitResult } from '../core/worktrees/git'
import { git } from '../core/worktrees/git'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-continue-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

/** resumePacket.test.ts's fakeGit: the four calls readGitSummary makes, two files uncommitted. */
function fakeGit(overrides: Record<string, GitResult> = {}): typeof git {
  const table: Record<string, GitResult> = {
    'rev-parse HEAD': { ok: true, stdout: 'abc123', stderr: '' },
    'branch --show-current': { ok: true, stdout: 'main', stderr: '' },
    '--no-optional-locks -c core.quotepath=false status --short': { ok: true, stdout: ' M src/coupon.ts\n?? src/coupon.test.ts\n', stderr: '' },
    '-c diff.autoRefreshIndex=false -c core.quotepath=false diff HEAD --stat': { ok: true, stdout: '1 file changed, 3 insertions(+)', stderr: '' },
    ...overrides
  }
  return (async (args: string[]) => {
    const r = table[args.join(' ')]
    if (!r) throw new Error(`fakeGit: unexpected invocation "${args.join(' ')}"`)
    return r
  }) as typeof git
}

const CWD = 'D:/shop'
const AGY_ID = '9f2c1e6a-1b2c-4d3e-8f90-123456789abc'
const agyEntry: HistoryEntry = {
  id: `agent:antigravity:${AGY_ID}`,
  accountId: 'agent:antigravity',
  sessionId: AGY_ID,
  projectPath: CWD,
  title: 'Coupon applied twice',
  updatedAt: '2026-12-12T09:00:00.000Z',
  filePath: '',
  awaitingReply: false,
  rootUuid: null,
  agent: { kind: 'antigravity', store: 'agy', steps: 4 }
}
const OC_ID = 'ses_a1B2c3D4e5F6g7H8i9J0k1L2m3'
const opencodeEntry: HistoryEntry = {
  ...agyEntry,
  id: `agent:opencode:${OC_ID}`,
  accountId: 'agent:opencode',
  sessionId: OC_ID,
  agent: { kind: 'opencode', store: 'opencode-v2' }
}
const claudeEntry: HistoryEntry = {
  id: 'acc_c:7c0ffee0-0000-4000-8000-000000000001',
  accountId: 'acc_c',
  sessionId: '7c0ffee0-0000-4000-8000-000000000001',
  projectPath: CWD,
  title: 'the coupon bug',
  updatedAt: '2026-12-12T09:00:00.000Z',
  filePath: 'C:/Users/p/.claude/projects/D--shop/7c0ffee0-0000-4000-8000-000000000001.jsonl',
  awaitingReply: false,
  rootUuid: null
}

const fourMessages: TranscriptMessage[] = [
  { role: 'user', text: 'Fix the coupon that is applied twice at checkout.' },
  { role: 'assistant', text: 'applyCoupon runs on both the cart and the order total.' },
  { role: 'user', text: 'Also add a test for it.' },
  { role: 'assistant', text: 'z'.repeat(800) }
]

const agentDeps = (messages: TranscriptMessage[] | null, over: Record<string, unknown> = {}) => ({
  dir,
  cwd: CWD,
  preview: vi.fn(async () => (messages === null ? null : { messages, truncated: false })),
  git: fakeGit(),
  ...over
})

describe('buildContinueBrief — an Antigravity or OpenCode conversation', () => {
  it("briefs from its preview: the requests, the tail, the source line and git's files, within the tail's limits", async () => {
    const d = agentDeps(fourMessages)
    const brief = await buildContinueBrief(agyEntry, d)
    expect(brief).not.toBeNull()
    const { text, path: file, pointer } = brief!
    expect(d.preview).toHaveBeenCalledWith(agyEntry.id)
    // The requests, oldest first, and the tail
    expect(text).toContain('RECENT REQUESTS')
    expect(text).toContain('- Fix the coupon that is applied twice at checkout.\n- Also add a test for it.')
    expect(text).toContain('CONVERSATION TAIL (most recent last)\n[user] Fix the coupon that is applied twice at checkout.\n[assistant] applyCoupon runs on both')
    expect(text).toContain('CONVERSATION TITLE\nCoupon applied twice')
    expect(text).toContain(`SOURCE CONVERSATION\nAntigravity conversation ${AGY_ID} (agy)`)
    // No file list in the conversation: git's, under its own heading
    expect(text).toContain('UNCOMMITTED CHANGES (from git)\n- src/coupon.ts\n- src/coupon.test.ts')
    expect(text).not.toContain('FILES TOUCHED IN THIS CONVERSATION')
    expect(text).not.toContain('LAST COMMAND')
    // A message is cut at the tail's limit
    expect(text).toContain('z'.repeat(500) + '…')
    expect(text).not.toContain('z'.repeat(501))
    // The memo is the file; the pointer is the one line that names it
    expect(path.dirname(file)).toBe(dir)
    expect(await fs.readFile(file, 'utf8')).toBe(text)
    expect(pointer).toBe(tabResumeLine(file))
    expect(pointer).not.toContain('\n')
  })

  it('an OpenCode conversation names its store', async () => {
    const brief = await buildContinueBrief(opencodeEntry, agentDeps(fourMessages))
    expect(brief!.text).toContain(`SOURCE CONVERSATION\nOpenCode conversation ${OC_ID} (opencode-v2)`)
  })

  it('never carries more than the last 6 messages and the last 5 requests of a long conversation', async () => {
    const long: TranscriptMessage[] = Array.from({ length: 14 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `${i % 2 === 0 ? 'ask' : 'answer'}-${String(i).padStart(2, '0')}`
    }))
    const { text } = (await buildContinueBrief(agyEntry, agentDeps(long)))!
    // The 7 requests are ask-00 … ask-12: the last 5 are kept
    for (const gone of ['ask-00', 'ask-02', 'answer-01', 'answer-03', 'answer-05', 'answer-07']) expect(text).not.toContain(gone)
    for (const kept of ['ask-04', 'ask-12', 'answer-09', 'answer-13']) expect(text).toContain(kept)
    const tailLines = text.split('CONVERSATION TAIL (most recent last)\n')[1].split('\n\n')[0].split('\n')
    expect(tailLines).toHaveLength(6)
  })

  it('redacts a credential in a message and keeps a long title to one message’s length', async () => {
    const secret = 'sk-ant-api03-FAKESECRETVALUE1234567890abcdefghijkl'
    const { text } = (await buildContinueBrief(
      { ...agyEntry, title: `token=${secret} ${'t'.repeat(900)}` },
      agentDeps([{ role: 'user', text: `Use token=${secret} for the API.` }])
    ))!
    expect(text).not.toContain(secret)
    expect(text).toContain('[REDACTED]')
    expect(text).not.toContain('t'.repeat(501))
  })

  it('an empty preview, a missing one, and one that cannot be read brief nothing and write nothing', async () => {
    const log = vi.fn()
    expect(await buildContinueBrief(agyEntry, agentDeps([], { log }))).toBeNull()
    expect(await buildContinueBrief(agyEntry, agentDeps(null, { log }))).toBeNull()
    const unread = agentDeps(fourMessages, { log, preview: vi.fn(async () => Promise.reject(new Error('SQLITE_BUSY'))) })
    expect(await buildContinueBrief(agyEntry, unread)).toBeNull()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('SQLITE_BUSY'))
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('writes each memo under a fresh name: two briefs of one conversation are two files', async () => {
    const a = (await buildContinueBrief(agyEntry, agentDeps(fourMessages)))!
    const b = (await buildContinueBrief(agyEntry, agentDeps(fourMessages)))!
    expect(a.path).not.toBe(b.path)
    expect(path.basename(a.path)).not.toContain(AGY_ID)
    expect((await fs.readdir(dir)).sort()).toEqual([path.basename(a.path), path.basename(b.path)].sort())
  })

  it("does not read the handoff store for an agent's conversation: its memos are not keyed by it", async () => {
    const readHandoff = vi.fn(() => ({ state: 'none' as const }))
    const { text } = (await buildContinueBrief(agyEntry, agentDeps(fourMessages, { readHandoff })))!
    expect(readHandoff).not.toHaveBeenCalled()
    expect(text).not.toContain('HANDOFF MEMO')
  })
})

describe('buildContinueBrief — a Claude or Codex conversation', () => {
  const material: TranscriptResumeMaterial = {
    title: 'fix-coupon',
    requests: ['Fix the coupon that is applied twice at checkout.'],
    editedFiles: ['src/coupon.ts'],
    tail: [{ role: 'assistant', text: 'applyCoupon runs twice.' }],
    lastCommand: { command: 'npm test', failed: true, excerpt: '1 failed' }
  }
  const memo: Handoff = {
    version: 1,
    sessionId: claudeEntry.sessionId,
    projectPath: CWD,
    provider: 'claude',
    createdAt: '2026-12-12T08:00:00.000Z',
    git: { branch: 'main', head: 'abc123' },
    completed: [],
    currentProblems: [],
    nextActions: ['add the regression test'],
    constraints: [],
    decisions: [],
    verification: [],
    relevantFiles: []
  }

  it('is the memo buildTabResumeText builds today, plus the source line', async () => {
    const readTranscript = vi.fn(async () => material)
    const readHandoff = vi.fn(() => ({ state: 'found' as const, memo }))
    const brief = (await buildContinueBrief(claudeEntry, { dir, cwd: CWD, provider: 'claude', preview: vi.fn(), git: fakeGit(), readTranscript, readHandoff }))!
    const todayDir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-continue-today-'))
    try {
      const line = await buildTabResumeText(claudeEntry.sessionId, 'handover', {
        cwd: CWD,
        provider: 'claude',
        transcriptPath: claudeEntry.filePath,
        git: fakeGit(),
        readTranscript: async () => material,
        readHandoff: () => ({ state: 'found', memo }),
        dir: todayDir
      })
      expect(line).not.toBeNull()
      const today = await fs.readFile(path.join(todayDir, `${claudeEntry.sessionId}.md`), 'utf8')
      // Fix round 1 (controller ruling): the session id, never the transcript's path
      const sourceSection = `SOURCE CONVERSATION\nClaude transcript ${claudeEntry.sessionId}\n\n`
      expect(brief.text).toContain(sourceSection)
      expect(brief.text.replace(sourceSection, '')).toBe(today)
    } finally {
      await fs.rm(todayDir, { recursive: true, force: true })
    }
    expect(readTranscript).toHaveBeenCalledWith(claudeEntry.filePath)
    // The memo the session left, looked up by the conversation's id as a history resume looks it up
    expect(readHandoff).toHaveBeenCalledWith(claudeEntry.sessionId)
    expect(brief.text).toContain('- add the regression test')
  })

  it('a Codex conversation is named a Codex transcript', async () => {
    const codexEntry = { ...claudeEntry, filePath: 'C:/Users/p/.codex/sessions/2026/12/12/rollout-x.jsonl' }
    const brief = (await buildContinueBrief(codexEntry, { dir, cwd: CWD, provider: 'codex', preview: vi.fn(), git: fakeGit(), readTranscript: async () => material }))!
    expect(brief.text).toContain(`SOURCE CONVERSATION\nCodex transcript ${codexEntry.sessionId}`)
    expect(brief.text).not.toContain(codexEntry.filePath)
  })

  it('a transcript with no conversation in it briefs nothing', async () => {
    const empty: TranscriptResumeMaterial = { title: 'x', requests: [], editedFiles: ['a.ts'], tail: [], lastCommand: null }
    expect(await buildContinueBrief(claudeEntry, { dir, cwd: CWD, provider: 'claude', preview: vi.fn(), git: fakeGit(), readTranscript: async () => empty })).toBeNull()
    expect(await fs.readdir(dir)).toEqual([])
  })
})

// Fix round 1 (controller ruling, spec §10.2): no part of the memo names a path into an account's folder. The source line
// names the session, not its transcript; a path into an account folder written anywhere in the conversation, its last
// command or its handoff memo is replaced, in either slash style and from the home folder (~) too.
describe('buildContinueBrief — no path into an account folder', () => {
  const HOME = 'C:\\Users\\p'
  const CLAUDE_DIR = 'C:\\Users\\p\\.claude-accounts\\person-at-example-com'
  const CODEX_DIR = 'C:\\Users\\p\\.codex'
  const accountDirs = [CLAUDE_DIR, CODEX_DIR]
  const transcript = `${CLAUDE_DIR}\\projects\\D--shop\\${claudeEntry.sessionId}.jsonl`
  const leaky: TranscriptResumeMaterial = {
    title: `read ${transcript}`,
    requests: [`Look at ${transcript} and C:/Users/p/.claude-accounts/person-at-example-com/settings.json`],
    editedFiles: ['src/coupon.ts'],
    tail: [{ role: 'assistant', text: `I read ~/.codex/sessions/2026/12/12/rollout-x.jsonl and c:\\users\\p\\.CODEX\\auth.json` }],
    lastCommand: { command: `type "${CLAUDE_DIR}\\.credentials.json"`, failed: false, excerpt: `${CODEX_DIR}\\config.toml read` }
  }
  const handoff: Handoff = {
    version: 1,
    sessionId: claudeEntry.sessionId,
    projectPath: CWD,
    provider: 'claude',
    createdAt: '2026-12-12T08:00:00.000Z',
    git: { branch: 'main', head: 'abc123' },
    completed: [],
    currentProblems: [],
    nextActions: [`compare with ${transcript}`],
    constraints: [],
    decisions: [],
    verification: [],
    relevantFiles: [transcript, 'src/coupon.ts']
  }
  const leaks = (text: string): string[] =>
    ['.claude-accounts', 'person-at-example-com', '.codex', '.CODEX', '.credentials', 'auth.json', 'config.toml', claudeEntry.filePath].filter((x) => text.includes(x))

  it('a Claude row: neither its transcript, nor any account folder in its material or its handoff memo', async () => {
    const entry = { ...claudeEntry, filePath: transcript }
    const brief = (await buildContinueBrief(entry, {
      dir,
      cwd: CWD,
      provider: 'claude',
      preview: vi.fn(),
      git: fakeGit(),
      accountDirs,
      homedir: HOME,
      readTranscript: async () => leaky,
      readHandoff: () => ({ state: 'found', memo: handoff })
    }))!
    expect(leaks(brief.text)).toEqual([])
    expect(brief.text).toContain('[account folder]')
    expect(brief.text).toContain(`SOURCE CONVERSATION\nClaude transcript ${claudeEntry.sessionId}`)
    // What is not a path into an account folder stays as it was
    expect(brief.text).toContain('- src/coupon.ts')
    expect(brief.text).toContain('Working directory: D:/shop')
    // The pointer names the app's own memo file, which is not in an account folder
    expect(brief.pointer).toContain(dir)
  })

  it("an agent row: an account folder named in its conversation or its title is replaced", async () => {
    const { text } = (await buildContinueBrief(
      { ...agyEntry, title: `about ${CODEX_DIR}\\history.jsonl` },
      agentDeps(
        [
          { role: 'user', text: `Why does ${CLAUDE_DIR}\\projects grow?` },
          { role: 'assistant', text: 'Because ~/.codex/sessions keeps every rollout; $HOME/.codex/log too.' }
        ],
        { accountDirs, homedir: HOME }
      )
    ))!
    expect(leaks(text)).toEqual([])
    expect(text).toContain('Why does [account folder] grow?')
  })

  it("a folder that only begins like an account folder's name is not one", async () => {
    const { text } = (await buildContinueBrief(
      agyEntry,
      agentDeps([{ role: 'user', text: 'Compare C:\\Users\\p\\.codex-old\\x and C:\\Users\\p\\.codexes' }], { accountDirs, homedir: HOME })
    ))!
    expect(text).toContain('C:\\Users\\p\\.codex-old\\x')
    expect(text).toContain('C:\\Users\\p\\.codexes')
  })
})

describe('continueBriefOf — what history.continueBrief answers', () => {
  const deps = (entries: HistoryEntry[], over: Record<string, unknown> = {}) => ({
    dir,
    preview: async () => ({ messages: fourMessages, truncated: false }),
    git: fakeGit(),
    entry: vi.fn(async (id: string) => entries.find((e) => e.id === id) ?? null),
    providerOf: vi.fn((accountId: string) => (accountId === 'acc_c' ? ('claude' as const) : null)),
    readTranscript: async () => ({ title: null, requests: ['go'], editedFiles: [], tail: [], lastCommand: null }),
    ...over
  })

  it('the brief of an entry, in the folder asked', async () => {
    const r = await continueBriefOf(agyEntry.id, 'D:/elsewhere', deps([agyEntry]))
    expect(r).toMatchObject({ pointer: expect.stringContaining(dir) })
    expect((r as { text: string }).text).toContain('Working directory: D:/elsewhere')
  })

  it('NOT_FOUND for an entry the history does not know, and for a Claude entry whose account is gone', async () => {
    expect(await continueBriefOf('agent:antigravity:nope', CWD, deps([agyEntry]))).toEqual({ error: 'NOT_FOUND' })
    const gone = { ...claudeEntry, id: 'acc_gone:s', accountId: 'acc_gone' }
    expect(await continueBriefOf(gone.id, CWD, deps([gone]))).toEqual({ error: 'NOT_FOUND' })
    // An index that throws looking it up is not found either
    expect(await continueBriefOf(agyEntry.id, CWD, deps([], { entry: async () => Promise.reject(new Error('boom')) }))).toEqual({ error: 'NOT_FOUND' })
  })

  it('NO_CONVERSATION when nothing of it can be read', async () => {
    expect(await continueBriefOf(agyEntry.id, CWD, deps([agyEntry], { preview: async () => ({ messages: [], truncated: false }) }))).toEqual({ error: 'NO_CONVERSATION' })
  })

  it('a Claude entry is read with its account’s provider', async () => {
    const r = await continueBriefOf(claudeEntry.id, CWD, deps([claudeEntry]))
    expect((r as { text: string }).text).toContain(`Claude transcript ${claudeEntry.sessionId}`)
  })
})

describe('continuePromptOf — what a spawn with continueFrom gives a new Claude or Codex session', () => {
  const brief = { path: 'C:/Users/p/AppData/Roaming/Astera/tab-resume/continue-1.md', pointer: tabResumeLine('C:/Users/p/AppData/Roaming/Astera/tab-resume/continue-1.md'), text: 'MEMO\n\nline two' }

  it('a terminal gets the pointer as its first prompt, sanitized for Codex', () => {
    expect(continuePromptOf(brief, { provider: 'claude', kind: 'terminal' })).toBe(brief.pointer)
    expect(continuePromptOf(brief, { provider: 'codex', kind: 'terminal' })).toBe(sanitizeResumePrompt(brief.pointer))
  })

  it('a chat gets the memo text', () => {
    expect(continuePromptOf(brief, { provider: 'claude', kind: 'chat' })).toBe(brief.text)
    expect(continuePromptOf(brief, { provider: 'codex', kind: 'chat' })).toBe(brief.text)
  })

  it('no brief rejects the spawn with its code: nothing is started', () => {
    expect(() => continuePromptOf({ error: 'NO_CONVERSATION' }, { provider: 'claude', kind: 'terminal' })).toThrow(/^NO_CONVERSATION: /)
    expect(() => continuePromptOf({ error: 'NOT_FOUND' }, { provider: 'claude', kind: 'terminal' })).toThrow(/^NOT_FOUND: /)
  })
})

// Fix round 1, Important 1: a Codex terminal is told the pointer on its command line, through the resume sanitizer. When
// the tab-resume folder's path holds " & | < > ^ % or a double space, the sanitizer would garble it into a file that is not
// there, so the continue is refused, as a history resume's smart start is refused in that state (historyResumePlan), and
// nothing is started.
describe('continuePromptOf — a pointer the sanitizer would garble', () => {
  for (const folder of ['C:/Users/R&D/AppData/Roaming/Astera/tab-resume', 'C:/Users/a  b/AppData/Roaming/Astera/tab-resume', 'C:/Users/100%/x']) {
    const file = `${folder}/continue-1.md`
    const brief = { path: file, pointer: tabResumeLine(file), text: 'MEMO' }

    it(`a Codex terminal is refused: ${folder}`, () => {
      expect(() => continuePromptOf(brief, { provider: 'codex', kind: 'terminal' })).toThrow(
        /^POINTER_MANGLED: refused, the briefing pointer would be mangled by the argv sanitizer/
      )
    })

    it(`a Claude terminal and any chat go on: neither passes the sanitizer: ${folder}`, () => {
      expect(continuePromptOf(brief, { provider: 'claude', kind: 'terminal' })).toBe(brief.pointer)
      expect(continuePromptOf(brief, { provider: 'codex', kind: 'chat' })).toBe('MEMO')
    })
  }
})

// Fix round 1, Minor 1: spawnSession's continueFrom step (ipc.ts calls continueSpawn first, before any guard, copy,
// prepare or spawn: continueFrom.wiring.test.ts holds that order).
describe('continueSpawn — the continueFrom step of a spawn', () => {
  const brief = { path: 'C:/A/tab-resume/continue-1.md', pointer: tabResumeLine('C:/A/tab-resume/continue-1.md'), text: 'MEMO\n\nline two' }
  const asked = {
    accountId: 'acc_x',
    cwd: 'D:/shop',
    schedule: { every: 5 },
    resumeSessionId: 'old-session',
    resumeThreadId: 'old-thread',
    resumeTranscriptPath: 'C:/Users/p/.claude/projects/x/old-session.jsonl',
    takeOverBackground: true,
    initialPrompt: 'something else',
    continueFrom: { entryId: 'agent:antigravity:9f' }
  }

  it('strips every resume id and the caller’s prompt, keeps the rest, and gives a terminal the pointer', async () => {
    const make = vi.fn(async () => brief)
    const log = vi.fn()
    const r = await continueSpawn(asked, { provider: 'claude', brief: make, log })
    expect(make).toHaveBeenCalledWith('agent:antigravity:9f', 'D:/shop')
    expect(r.opts).toEqual({ accountId: 'acc_x', cwd: 'D:/shop', schedule: { every: 5 } })
    expect(r.prompt).toBe(brief.pointer)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('agent:antigravity:9f'))
  })

  it('gives a chat the text, and a Codex terminal the sanitized pointer', async () => {
    expect((await continueSpawn({ ...asked, kind: 'chat' }, { provider: 'codex', brief: async () => brief })).prompt).toBe(brief.text)
    expect((await continueSpawn(asked, { provider: 'codex', brief: async () => brief })).prompt).toBe(sanitizeResumePrompt(brief.pointer))
  })

  it('no memo refuses with NO_CONVERSATION (or NOT_FOUND), logged', async () => {
    const log = vi.fn()
    await expect(continueSpawn(asked, { provider: 'claude', brief: async () => ({ error: 'NO_CONVERSATION' as const }), log })).rejects.toThrow(/^NO_CONVERSATION: /)
    await expect(continueSpawn(asked, { provider: 'claude', brief: async () => ({ error: 'NOT_FOUND' as const }), log })).rejects.toThrow(/^NOT_FOUND: /)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('NO_CONVERSATION'))
  })

  it('a Codex terminal whose memo folder the sanitizer would garble is refused with the words a history resume logs', async () => {
    const amp = await fs.mkdtemp(path.join(dir, 'R&D '))
    const log = vi.fn()
    const make = (entryId: string, cwd: string) =>
      continueBriefOf(entryId, cwd, {
        dir: amp,
        preview: async () => ({ messages: fourMessages, truncated: false }),
        git: fakeGit(),
        entry: async () => agyEntry,
        providerOf: () => null
      })
    await expect(continueSpawn({ ...asked, continueFrom: { entryId: agyEntry.id } }, { provider: 'codex', brief: make, log })).rejects.toThrow(/^POINTER_MANGLED: /)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('the briefing pointer would be mangled by the argv sanitizer'))
    // A Claude terminal in the same state goes on, as a history resume's does
    expect((await continueSpawn({ ...asked, continueFrom: { entryId: agyEntry.id } }, { provider: 'claude', brief: make })).prompt).toContain(amp)
  })

  it('a continueFrom with no entry id is refused before any memo is asked for', async () => {
    const make = vi.fn(async () => brief)
    for (const continueFrom of [{}, { entryId: '' }, { entryId: 7 }, 'x', null])
      await expect(continueSpawn({ ...asked, continueFrom }, { provider: 'claude', brief: make })).rejects.toThrow(/continueFrom/)
    expect(make).not.toHaveBeenCalled()
  })
})
