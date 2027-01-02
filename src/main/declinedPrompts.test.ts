// A question closed with Esc (IDE-04): Claude Code 2.1.358 runs no hook for it, and writes the refused call's result to
// its transcript at once (measured 2027-01-02, a real CLI against a model on this computer)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createAttentionState } from '../core/sessions/attention'
import { createPendingPromptState } from '../core/sessions/pendingPrompt'
import { createDeclinedPrompts } from './declinedPrompts'

const FILE = '/home/u/.claude/projects/p/s.jsonl'
const ask = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_2', tool_input: { questions: [] }, transcript_path: FILE }
const shown = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission', transcript_path: FILE }
const result = (id: string): string => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', is_error: true, content: 'The tool use was rejected', tool_use_id: id }] } })

function setup() {
  const attention = createAttentionState()
  const pendingPrompt = createPendingPromptState()
  const ticks = new Set<() => void>()
  const read: string[] = []
  const box: { lines: string[] | null } = { lines: [] }
  const declined = createDeclinedPrompts({
    attention,
    pendingPrompt,
    tail: (file) => (read.push(file), Promise.resolve(box.lines)),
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
  return { attention, pendingPrompt, hook, tick, ticks, read, box }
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
    expect(index).toContain('const declined = createDeclinedPrompts({ attention, pendingPrompt })')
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
