// Agent requests waiting for the person (plugin agent tools design §3, Review Focus 1): a change an agent asked for is
// posted to the panels and waits for the person's Run or Decline on its card. It ends `not-approved` when Astera's
// approval ends, is claimed by one Run only, and leaves the panels' list once, whatever ended it.
import { describe, it, expect } from 'vitest'

const { createAgentRequests, CLAIM_MS } = await import('../lib/agentRequests.mjs')

const REQ = {
  kind: 'write',
  profileId: 'abcd1234',
  profileName: 'Local',
  database: 'shop',
  sql: "UPDATE items SET name = 'x' WHERE id = 1",
  autoCommits: false,
  agent: { name: 'fix-orders', vendor: 'claude' },
  project: 'p0000abcd',
  projectName: 'shop',
  root: 'C:\\shop',
  expiresAt: 600_000
}

function rig() {
  let clock = 0
  let ids = 0
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  let tid = 0
  const posted: Array<Record<string, any>> = []
  const r = createAgentRequests({
    post: async (m: Record<string, any>) => void posted.push(m),
    now: () => clock,
    newId: () => `req-${++ids}`,
    setTimeout: ((fn: () => void, ms: number) => {
      timeouts.set(++tid, { at: clock + ms, fn })
      return tid
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => void timeouts.delete(id)) as unknown as typeof clearTimeout
  })
  const advance = async (ms: number) => {
    clock += ms
    for (const [id, x] of [...timeouts])
      if (x.at <= clock) {
        timeouts.delete(id)
        x.fn()
      }
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return { r, posted, advance }
}

describe('agent requests', () => {
  // Final review I3: Run claims it, and a write that never starts after that still ends
  it('ends a claimed request that never started, and leaves one that did to its run', async () => {
    const { r, advance } = rig()
    const lost = r.add(REQ)
    r.claim('req-1')
    await advance(CLAIM_MS)
    expect(await lost).toEqual({ state: 'not-run', detail: 'Run was pressed in Database Explorer, but the write never started' })
    const ran = r.add({ ...REQ, expiresAt: 10_000_000 })
    r.claim('req-2')
    r.started('req-2')
    await advance(CLAIM_MS)
    r.settle('req-2', { state: 'committed', affectedRows: 2 })
    expect(await ran).toEqual({ state: 'committed', affectedRows: 2 })
  })

  it('posts a request to the panels and answers not-approved when Astera’s approval ends (Review Focus 1)', async () => {
    const { r, posted, advance } = rig()
    const outcome = r.add(REQ)
    expect(posted).toEqual([
      {
        v: 1,
        type: 'agent.request',
        request: { id: 'req-1', kind: 'write', profileId: 'abcd1234', profileName: 'Local', database: 'shop', sql: REQ.sql, autoCommits: false, agent: REQ.agent, project: 'p0000abcd', projectName: 'shop', expiresAt: 600_000 }
      }
    ])
    expect(r.pending('p0000abcd').map((x: { id: string }) => x.id)).toEqual(['req-1'])
    await advance(599_000)
    expect(r.pending('p0000abcd')).toHaveLength(1)
    await advance(1000)
    expect(await outcome).toEqual({ state: 'not-approved', detail: 'nobody approved it in Database Explorer in time' })
    expect(posted.at(-1)).toEqual({ v: 1, type: 'agent.request-end', id: 'req-1' })
    expect(r.pending('p0000abcd')).toEqual([])
  })

  it('is claimed by one Run only, and ends with what its run settles', async () => {
    const { r, posted, advance } = rig()
    const outcome = r.add(REQ)
    const claimed = r.claim('req-1')
    expect(claimed).toMatchObject({ id: 'req-1', profileId: 'abcd1234', sql: REQ.sql, root: 'C:\\shop' })
    expect(r.claim('req-1')).toBeNull()
    expect(r.decline('req-1')).toBe(false)
    expect(posted.filter((m) => m.type === 'agent.request-end')).toEqual([{ v: 1, type: 'agent.request-end', id: 'req-1' }])
    // Claimed and started, it runs past the approval's end: the run settles it
    r.started('req-1')
    await advance(700_000)
    r.settle('req-1', { state: 'committed', affectedRows: 1 })
    expect(await outcome).toEqual({ state: 'committed', affectedRows: 1 })
    expect(posted.filter((m) => m.type === 'agent.request-end')).toHaveLength(1)
    expect(r.claim('nope')).toBeNull()
  })

  it('declines a waiting request, and counts the ones waiting in other projects', async () => {
    const { r, posted } = rig()
    const mine = r.add(REQ)
    const other = r.add({ ...REQ, project: 'p0000ffff', projectName: 'other' })
    expect(r.pending('p0000abcd').map((x: { id: string }) => x.id)).toEqual(['req-1'])
    expect(r.elsewhere('p0000abcd')).toBe(1)
    expect(r.decline('req-1')).toBe(true)
    expect(await mine).toEqual({ state: 'declined', detail: 'the person declined it in Database Explorer' })
    expect(posted.at(-1)).toEqual({ v: 1, type: 'agent.request-end', id: 'req-1' })
    r.stopAll()
    expect(await other).toEqual({ state: 'not-run', detail: 'Database Explorer stopped before it ran' })
  })
})
