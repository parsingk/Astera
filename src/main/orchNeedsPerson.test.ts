// R3 gap 1 (2026-12-22 design): this computer's Job workers that wait on a person are marked as a remote one is, from the
// attention verdict main already keeps
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createWaitEdges, localNeedsPersonOf, openAttemptSessions, waitKindOf } from './orchNeedsPerson'
import type { Attention } from '../core/types'
import type { OrchState } from '../core/orchestration/state'
import type { Dispatch } from '../core/orchestration/types'

const attention = (v: Record<string, Attention>) => ({ get: (id: string): Attention => v[id] ?? 'idle' })

describe('localNeedsPersonOf', () => {
  const none = () => null
  it('says input for a prompted session that waits, and what for where that is known', () => {
    expect(localNeedsPersonOf({ attention: attention({ s1: 'waiting' }), prompted: () => true, kindOf: none })('s1')).toBe('input')
    expect(localNeedsPersonOf({ attention: attention({ s1: 'waiting' }), prompted: () => true, kindOf: () => 'permission' })('s1')).toBe('permission')
  })
  it('says nothing for a working or idle session', () => {
    const of = localNeedsPersonOf({ attention: attention({ s1: 'working', s2: 'idle' }), prompted: () => true, kindOf: () => 'permission' })
    expect([of('s1'), of('s2')]).toEqual([null, null])
  })
  it('says nothing for a session with no prompt source', () => {
    expect(localNeedsPersonOf({ attention: attention({ s1: 'waiting' }), prompted: () => false, kindOf: none })('s1')).toBeNull()
  })
})

describe('waitKindOf', () => {
  const of = (o: { tool?: string; host?: 'permission' | 'question'; agent?: 'permission' | 'question' }) =>
    waitKindOf({ pendingTool: () => o.tool, hostPrompt: () => o.host ?? null, agentPrompt: () => o.agent ?? null })('s')
  it('takes the question Claude Code shows over what the screen was read as', () => {
    expect(of({ tool: 'AskUserQuestion', host: 'permission' })).toBe('question')
  })
  it('takes the Host, then the agent terminal, then the call that is up', () => {
    expect(of({ tool: 'Bash', host: 'question' })).toBe('question')
    expect(of({ agent: 'permission' })).toBe('permission')
    expect(of({ tool: 'Bash' })).toBe('permission')
    expect(of({})).toBeNull()
  })
})

describe('openAttemptSessions', () => {
  const d = (id: string, sessionId: string, over: Partial<Dispatch> = {}): Dispatch =>
    ({ id, taskId: 't', sessionId, startedAt: 'T', provider: 'claude', accountId: 'a', cwd: '/p', specPath: '', workerState: 'ready', retained: false, ...over }) as Dispatch
  it('lists the sessions of open attempts only', () => {
    const s = { dispatches: [d('d1', 's1'), d('d2', 's2', { endedAt: 'T2' }), d('d3', 's3', { outcome: 'succeeded' })] } as unknown as OrchState
    expect([...openAttemptSessions(s)]).toEqual(['s1'])
  })
})

// R3 final review: a session's verdict moves between working and idle all the time; only a move into or out of waiting
// changes a Task's mark, so only that pushes the Jobs snapshot again
describe('createWaitEdges', () => {
  it('says a move into waiting and out of it, and nothing else', () => {
    const edge = createWaitEdges()
    expect(edge('s1', 'working')).toBe(false)
    expect(edge('s1', 'idle')).toBe(false)
    expect(edge('s1', 'waiting')).toBe(true)
    expect(edge('s1', 'waiting')).toBe(false)
    expect(edge('s2', 'working')).toBe(false)
    expect(edge('s1', 'working')).toBe(true)
    expect(edge('s1', 'idle')).toBe(false)
  })
})

describe('main wiring', () => {
  const src = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')
  it('main folds the waiting fact and pushes again when a worker starts or stops waiting', () => {
    const fold = src.slice(src.indexOf('const orchSnapshotOf = '), src.indexOf('const orchPushes = createOrchPush('))
    expect(fold).toContain('localNeedsPersonOf(')
    // A Codex terminal too, now that the Host's word on it reaches the verdict (IDE-04)
    expect(fold).not.toContain("=== 'claude'")
    expect(src).toContain('sessionAttention.pushed(m)')
    const sub = src.indexOf('attention.subscribe((sessionId, value) => {')
    expect(sub).toBeGreaterThan(-1)
    const body = src.slice(sub, src.indexOf('})', sub))
    expect(body).toContain('if (!waitEdges(sessionId, value)) return')
    expect(src).toContain('const waitEdges = createWaitEdges()')
    expect(body).toContain('openAttemptSessions(')
    expect(body).toContain('pushOrchState(')
  })
})
