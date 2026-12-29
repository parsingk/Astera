// A phone and the computers of the tests against a real Host: each a Host of its own with a real Gateway on loopback, and the
// client over a real socket.
import { afterEach, expect } from 'vitest'
import type { HostSession } from '../../../src/core/orchestration/command'
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { startTestHost, until, type TestHost, type TestSessions } from '../../../src/host/placements/testHost'
import { createMobileClient, type ComputerView, type PairStep } from '../src/index'
import { nodePlatform } from './nodePlatform'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const row = (id: string, cwd: string): HostSession => ({ id, kind: 'terminal', title: id, accountId: 'acc_claude', cwd, alive: true, state: 'waiting', provider: 'claude', sources: { status: 'hooks', prompt: 'hooks', usage: 'statusline', conversation: 'transcript' } }) as HostSession

/** A computer with two projects, a session and a Job in each. */
export async function computer(name: string, o: { at?: TestHost['folders']; port?: number; bootId?: string; sessions?: TestSessions } = {}) {
  const sessions: TestSessions = o.sessions ?? { rows: [], typed: [] }
  const h = await startTestHost({ name, events: true, bootId: o.bootId ?? 'b1b1b1b1b1b1', gateway: { ...(o.port ? { port: o.port } : {}) }, sessions, ...(o.at ? { at: o.at } : {}) }, cleanups)
  return { h, sessions }
}
export async function furnished(name: string) {
  const c = await computer(name)
  const [mine, other] = [await c.h.repo(`${name}-mine`), await c.h.repo(`${name}-other`)]
  const project = await c.h.addProject(mine)
  await c.h.addProject(other)
  c.sessions.rows.push(row(`ses_${name}`, mine), row('ses_hidden', other))
  const job = (await c.h.ok('jobs-create', { objective: `${name} job\nits own words`, cwd: mine })).id as string
  await c.h.ok('jobs-create', { objective: 'hidden job', cwd: other })
  return { ...c, mine, project, job }
}
export type Furnished = Awaited<ReturnType<typeof furnished>>
export const all = (project: string): PhoneGrant => ({ actions: ['reply', 'approve', 'control', 'start'], projects: [project], namesOnly: false })

export function phone() {
  const node = nodePlatform()
  const client = createMobileClient({ platform: node.platform, version: '1.0.0', os: 'android' })
  cleanups.push(() => client.close())
  return { node, client, of: (h: TestHost): ComputerView => client.computers().find((c) => c.runtimeId === h.runtimeId)! }
}
export type Phone = ReturnType<typeof phone>

/** The person compares the digits on both screens and lets it in. */
export async function pair(p: Phone, c: Furnished, grant = all(c.project)): Promise<void> {
  await p.client.load()
  const { id, text } = c.h.qr()
  const steps: PairStep[] = []
  const pairing = p.client.pair(text, 'Pixel', (s) => steps.push(s))
  const digits = await until(() => {
    const [s, there] = [steps.at(-1), c.h.phones!.offerState(id)]
    if (s?.at !== 'confirm' || there.state !== 'asked') throw new Error(`${s?.at} ${there.state}`)
    expect(s.digits).toBe(there.digits)
    return there.digits
  })
  expect((await c.h.phones!.answer({ id, digits, accept: true, grant })).ok).toBe(true)
  expect((await pairing.done).at).toBe('paired')
  await until(() => expect(p.of(c.h).jobs).toMatchObject({ kept: false, problem: null, value: expect.anything() }))
}
export const titles = (p: Phone, h: TestHost): string[] | undefined => p.of(h).jobs.value?.map((j) => j.title)
