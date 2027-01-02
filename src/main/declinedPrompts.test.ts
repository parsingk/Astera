// A question closed with Esc (IDE-04): Claude Code 2.1.358 runs no hook for it, and writes the refused call's result to
// its transcript at once (measured 2027-01-02, a real CLI against a model on this computer)
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAttentionState } from '../core/sessions/attention'
import { createPendingPromptState } from '../core/sessions/pendingPrompt'
import { createDeclinedPrompts } from './declinedPrompts'

const FILE = '/home/u/.claude/projects/p/s.jsonl'
const ask = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_2', tool_input: { questions: [] }, transcript_path: FILE }
const shown = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission', transcript_path: FILE }
const result = (id: string): string => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', is_error: true, content: 'The tool use was rejected', tool_use_id: id }] } })

/** The session's hook file, as the app that was there before it left it. */
const HOOKS = '/profile/hook-events/s.jsonl'

function setup() {
  const attention = createAttentionState()
  const pendingPrompt = createPendingPromptState()
  const ticks = new Set<() => void>()
  const read: string[] = []
  const box: { lines: string[] | null; hooks: object[] | null } = { lines: [], hooks: null }
  const declined = createDeclinedPrompts({
    attention,
    pendingPrompt,
    hookFile: (id) => `/profile/hook-events/${id}.jsonl`,
    tail: (file) => Promise.resolve(file === HOOKS ? (box.hooks?.map((h) => JSON.stringify(h)) ?? null) : box.lines),
    follow: (file) => () => (read.push(file), Promise.resolve(box.lines)),
    every: (fn) => (ticks.add(fn), () => void ticks.delete(fn))
  })
  const hook = (p: object): void => {
    attention.onHookEvent('s', p)
    pendingPrompt.onHookEvent('s', p)
    declined.onHookEvent('s', p)
  }
  const tick = async (): Promise<void> => {
    for (const t of [...ticks]) t()
    await new Promise((r) => setTimeout(r, 0))
  }
  return { attention, pendingPrompt, declined, hook, tick, ticks, read, box }
}

describe('createDeclinedPrompts', () => {
  it('ends the wait, and the question with it, once the transcript has the result of the call', async () => {
    const s = setup()
    s.hook(ask)
    s.hook(shown)
    await s.tick()
    expect(s.attention.get('s')).toBe('waiting')
    s.box.lines = [result('toolu_2')]
    await s.tick()
    expect(s.attention.get('s')).toBe('idle')
    expect(s.pendingPrompt.get('s')).toBeNull()
    expect(s.read).toEqual([FILE, FILE])
    expect(s.ticks.size).toBe(0)
  })

  it('is not ended by the result of another call, nor by a transcript it cannot read', async () => {
    const s = setup()
    s.hook(ask)
    s.hook(shown)
    s.box.lines = [result('toolu_1')]
    await s.tick()
    s.box.lines = null
    await s.tick()
    expect(s.attention.get('s')).toBe('waiting')
  })

  it('reads nothing while nothing waits, and stops once the question is answered', async () => {
    const s = setup()
    s.hook(ask)
    expect(s.ticks.size).toBe(0)
    s.hook(shown)
    expect(s.ticks.size).toBe(1)
    s.hook({ hook_event_name: 'PostToolUse', tool_use_id: 'toolu_2', transcript_path: FILE })
    expect(s.ticks.size).toBe(0)
  })

  it('stops for a session that ended while it waited', async () => {
    const s = setup()
    s.hook(ask)
    s.hook(shown)
    s.attention.forget('s')
    await s.tick()
    expect(s.read).toEqual([])
    expect(s.ticks.size).toBe(0)
  })

  it('hears every hook event of the app', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    expect(index).toContain('const declined = createDeclinedPrompts({ attention, pendingPrompt, hookFile: (id) => hookEventsFileIn(core!.hookEventsDir, id) })')
    expect(index).toContain('declined.onHookEvent(sessionId, payload)')
  })

  it('leaves a question that came up while the last one was looked for', async () => {
    const s = setup()
    s.hook(ask)
    s.hook(shown)
    s.box.lines = [result('toolu_2')]
    for (const t of [...s.ticks]) t()
    s.hook({ hook_event_name: 'PostToolUse', tool_use_id: 'toolu_2' })
    s.hook({ ...ask, tool_use_id: 'toolu_3' })
    s.hook(shown)
    await new Promise((r) => setTimeout(r, 0))
    expect(s.attention.get('s')).toBe('waiting')
    expect(s.pendingPrompt.get('s')?.toolUseId).toBe('toolu_3')
  })
})

// The app came back to a session the Host kept: what it asked before is in its hook file alone
describe('createDeclinedPrompts: a session taken back', () => {
  const bash = { ...ask, tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'npm test' } }

  it('has its question again, as it stands, and hears it closed', async () => {
    const s = setup()
    const told: unknown[] = []
    s.attention.subscribe((_id, value, quiet) => void told.push([value, quiet]))
    s.box.hooks = [{ hook_event_name: 'UserPromptSubmit' }, bash, { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_1' }, ask, shown]
    await s.declined.takenBack('s')
    expect(s.attention.get('s')).toBe('waiting')
    expect(s.pendingPrompt.get('s')?.toolUseId).toBe('toolu_2')
    // Told before the app went: nobody is notified of it again
    expect(told).toEqual([['waiting', true]])
    s.box.lines = [result('toolu_2')]
    await s.tick()
    expect(s.attention.get('s')).toBe('idle')
    expect(s.pendingPrompt.get('s')).toBeNull()
  })

  it('has the call it is at, and no wait for it: whether leave for it is asked is the Host’s to see', async () => {
    const s = setup()
    s.box.hooks = [bash]
    await s.declined.takenBack('s')
    expect(s.pendingPrompt.get('s')?.toolUseId).toBe('toolu_1')
    expect(s.attention.get('s')).toBe('idle')
    // Seen on the screen, then refused
    s.attention.set('s', 'waiting', { quiet: true })
    s.box.lines = [result('toolu_1')]
    await s.tick()
    expect(s.attention.get('s')).toBe('idle')
  })

  it('asks nothing that was answered or closed while the app was away, or that cannot be read', async () => {
    for (const box of [
      { hooks: [ask, { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_2' }], lines: [] },
      { hooks: [ask, { hook_event_name: 'Stop' }], lines: [] },
      { hooks: [ask, shown, { hook_event_name: 'UserPromptSubmit' }], lines: [] },
      { hooks: [ask, shown], lines: [result('toolu_2')] },
      { hooks: [ask, shown], lines: null },
      { hooks: null, lines: [] },
      { hooks: [], lines: [] }
    ]) {
      const s = setup()
      Object.assign(s.box, box)
      await s.declined.takenBack('s')
      expect(s.attention.get('s')).toBe('idle')
      expect(s.pendingPrompt.get('s')).toBeNull()
    }
  })

  it('leaves what the session said since', async () => {
    for (const since of [{ ...ask, tool_use_id: 'toolu_3' }, { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_2' }, { hook_event_name: 'Stop' }]) {
      const s = setup()
      s.box.hooks = [ask, shown]
      const back = s.declined.takenBack('s')
      s.hook(since)
      await back
      expect(s.pendingPrompt.get('s')?.toolUseId).toBe('tool_use_id' in since && since.hook_event_name === 'PreToolUse' ? 'toolu_3' : undefined)
      expect(s.attention.get('s')).not.toBe('waiting')
    }
  })

  // What sessions wrote while no app was there stays on disk (statusline.ts): read back here, and told to nobody as news
  it('finds the hook files the app’s own watcher passes by', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    expect(index.slice(index.indexOf('const hookWatcher = new HookEventWatcher('), index.indexOf('hookWatcher.start()'))).toContain('{ startAtEnd: true }')
    expect(readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')).toMatch(/if \(back !== 'unknown'\) void core\.pruneStatusLinePayloads\(/)
  })

  it('is asked of every Claude session the Host gives back', () => {
    const ipc = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')
    expect(ipc.slice(ipc.indexOf('const takeSessionsBack = ')).split('\n').slice(0, 14).join('\n')).toContain('for (const id of back.sessions) void hostWiring?.declined?.takenBack(id)')
    expect(ipc).toContain('forgetAttentionOnExit(hostWiring?.declined, e.sessionId, e.exitCode)')
  })
})

it('keeps nothing of a session that ended', async () => {
  const s = setup()
  s.hook(ask)
  s.declined.forget('s')
  s.hook(shown)
  await s.tick()
  expect(s.read).toEqual([])
})

// Claude Code 2.1.358 writes what it will send next right behind the refused call's result: one line of 69 KB with nothing
// set up, and lines of several hundred KB where there are instructions and skills (measured 2027-01-02)
describe('createDeclinedPrompts, on real files', () => {
  const after = JSON.stringify({ type: 'attachment', attachment: { type: 'prompt_snapshot', text: 'x'.repeat(600_000) } })
  async function withFiles(run: (f: { transcript: string; hooks: string }) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(path.join(tmpdir(), 'declined-'))
    try {
      await run({ transcript: path.join(dir, 't.jsonl'), hooks: path.join(dir, 's.jsonl') })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const make = (hooks: string): { s: ReturnType<typeof createAttentionState>; pending: ReturnType<typeof createPendingPromptState>; declined: ReturnType<typeof createDeclinedPrompts>; tick: () => void } => {
    const s = createAttentionState()
    const pending = createPendingPromptState()
    let tick = (): void => {}
    const declined = createDeclinedPrompts({ attention: s, pendingPrompt: pending, hookFile: () => hooks, every: (fn) => ((tick = fn), () => {}) })
    return { s, pending, declined, tick: () => tick() }
  }

  it('finds the result behind whatever was written after it', () =>
    withFiles(async ({ transcript, hooks }) => {
      writeFileSync(transcript, `${after}\n`)
      const { s, pending, declined, tick } = make(hooks)
      for (const p of [{ ...ask, transcript_path: transcript }, { ...shown, transcript_path: transcript }]) {
        s.onHookEvent('s', p)
        pending.onHookEvent('s', p)
        declined.onHookEvent('s', p)
      }
      tick()
      await new Promise((r) => setTimeout(r, 50))
      expect(s.get('s')).toBe('waiting')
      appendFileSync(transcript, `${result('toolu_2')}\n${after}\n${after}\n`)
      await expect.poll(() => (tick(), s.get('s')), { timeout: 5_000 }).toBe('idle')
      expect(pending.get('s')).toBeNull()
    }))

  it('does not bring back a question that was closed while no app was there', () =>
    withFiles(async ({ transcript, hooks }) => {
      writeFileSync(hooks, [ask, shown].map((p) => `${JSON.stringify({ ...p, transcript_path: transcript })}\n`).join(''))
      writeFileSync(transcript, `${result('toolu_2')}\n${after}\n`)
      const { s, pending, declined } = make(hooks)
      await declined.takenBack('s')
      expect(pending.get('s')).toBeNull()
      expect(s.get('s')).not.toBe('waiting')
    }))
})
