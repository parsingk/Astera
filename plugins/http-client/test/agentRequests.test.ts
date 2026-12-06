// Requests agents asked HTTP API Client to send, waiting for the person (HTTP Client agent tools design §5): posted to
// the panels, listed for a panel that opens later, sent once when the person presses Send, declined, or ended when
// Astera's approval ends.
import { describe, it, expect, vi } from 'vitest'

const { createAgentRequests } = await import('../lib/agentRequests.mjs')

const input = (over: Record<string, unknown> = {}) => ({
  method: 'POST',
  url: 'https://api.example.com/v1/orders',
  headers: { 'Content-Type': 'application/json' },
  body: '{"sku":"x"}',
  bodyKind: 'json',
  origin: 'https://api.example.com',
  environment: null,
  saved: null,
  agent: { name: 'backend-fix', vendor: 'claude' },
  projectName: 'shop',
  req: { method: 'POST', url: 'https://api.example.com/v1/orders', headers: { 'Content-Type': 'application/json' }, body: '{"sku":"x"}', timeoutMs: 30_000, id: 'q1' },
  expiresAt: Date.now() + 60_000,
  ...over
})

function rig() {
  const posts: Array<Record<string, any>> = []
  let n = 0
  const requests = createAgentRequests({ post: async (m: Record<string, any>) => void posts.push(m), now: Date.now, newId: () => `ar${++n}`, setTimeout, clearTimeout })
  return { requests, posts }
}

describe('requests waiting for the person', () => {
  it('posts a request to the panels and lists it, without what only the Host code sends', async () => {
    const { requests, posts } = rig()
    void requests.add(input())
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ v: 1, type: 'agent.request', request: { id: 'ar1', method: 'POST', projectName: 'shop', agent: { name: 'backend-fix', vendor: 'claude' } } })
    expect(posts[0].request.req).toBeUndefined()
    expect(requests.pending()).toEqual([posts[0].request])
  })

  it('a decline ends it declined and takes it out of the panels once', async () => {
    const { requests, posts } = rig()
    const outcome = requests.add(input())
    expect(requests.decline('ar1')).toBe(true)
    expect(await outcome).toMatchObject({ state: 'declined' })
    expect(requests.decline('ar1')).toBe(false)
    expect(posts.filter((p) => p.type === 'agent.request-end')).toEqual([{ v: 1, type: 'agent.request-end', id: 'ar1' }])
    expect(requests.pending()).toEqual([])
  })

  it('ends it not approved when Astera’s approval ends', async () => {
    const { requests } = rig()
    const outcome = requests.add(input({ expiresAt: Date.now() + 30 }))
    expect(await outcome).toMatchObject({ state: 'not-approved' })
  })

  it('a claim takes it once, out of the panels, and its send settles it', async () => {
    const { requests, posts } = rig()
    const outcome = requests.add(input({ expiresAt: Date.now() + 40 }))
    const claimed = requests.claim('ar1')
    expect(claimed?.req.url).toBe('https://api.example.com/v1/orders')
    expect(requests.claim('ar1')).toBeNull()
    expect(requests.decline('ar1')).toBe(false)
    expect(posts.filter((p) => p.type === 'agent.request-end')).toHaveLength(1)
    // Astera's approval ending no longer ends a request being sent
    await new Promise((r) => setTimeout(r, 80))
    requests.settle('ar1', { state: 'done', answer: { summary: 's', data: {} } })
    expect(await outcome).toMatchObject({ state: 'done' })
  })

  it('stopping ends the waiting ones as not run', async () => {
    const { requests } = rig()
    const outcome = requests.add(input())
    requests.stopAll()
    expect(await outcome).toMatchObject({ state: 'not-run' })
    void vi
  })
})
