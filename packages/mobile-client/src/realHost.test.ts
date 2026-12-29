// The client against a real Host, its registry on disk and a real Gateway on loopback (Mobile M2 design §11): what "done"
// means. The connection cut at every step of a change is in realHost.cuts.test.ts.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { until } from '../../../src/host/placements/testHost'
import { furnished, pair, phone, titles } from '../test/realHost'
import type { Talk, View } from './index'

describe('a phone and a computer', () => {
  it('pair, show what the phone was given, and stay current through a cut', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await until(() => expect(p.of(c.h).sessions.value?.map((s) => s.id)).toEqual(['ses_studio']))
    expect(titles(p, c.h)).toEqual(['studio job'])
    expect(p.of(c.h).projects.value?.map((x) => x.id)).toEqual([c.project])
    expect(p.of(c.h).state).toMatchObject({ at: 'live', ready: { displayName: 'studio', bootId: 'b1b1b1b1b1b1' } })

    await c.h.ok('jobs-create', { objective: 'made at the desk', cwd: c.mine })
    await until(() => expect(titles(p, c.h)).toContain('made at the desk'))

    await c.h.unplug()
    await until(() => expect(p.of(c.h).state.at).not.toBe('live'))
    expect(titles(p, c.h)).toHaveLength(2)
    await c.h.ok('jobs-create', { objective: 'made meanwhile', cwd: c.mine })
    await c.h.plug()
    await until(() => expect(titles(p, c.h)).toContain('made meanwhile'))
    expect(p.of(c.h).state.at).toBe('live')
  })

  it('read a conversation, and a message is typed once', async () => {
    const c = await furnished('studio')
    const file = path.join(c.mine, 'talk.jsonl')
    const line = (n: number, role: 'user' | 'assistant', text: string): string =>
      `${JSON.stringify({ type: role, uuid: `u${n}`, timestamp: '2026-12-30T00:00:00.000Z', message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })}\n`
    await fs.writeFile(file, line(1, 'user', 'hello') + line(2, 'assistant', 'hi there'))
    c.sessions.transcript = file
    const p = phone()
    await pair(p, c)
    const views: Array<View<Talk>> = []
    const said = (): string[] => (views.at(-1)?.value?.turns ?? []).flatMap((t) => t.parts.map((x) => (x.kind === 'text' ? `${t.role}: ${x.text}` : x.kind)))
    const talk = p.of(c.h).conversation('ses_studio', (v) => views.push(v))
    await until(() => expect(said()).toEqual(['user: hello', 'assistant: hi there']))
    await until(() => expect(views.at(-1)).toMatchObject({ problem: null, value: { available: true, more: false, facts: { alive: true, status: 'waiting', prompt: null, requests: [] } } }))
    await fs.appendFile(file, line(3, 'user', 'go on'))
    expect(await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'go on' }).end).toMatchObject({ at: 'done' })
    await until(() => expect(said().at(-1)).toBe('user: go on'))
    expect(c.sessions.typed).toEqual(['go on'])
    talk.close()
    // It works now: nothing is typed over it
    c.sessions.rows[0].state = 'working'
    expect(await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'again' }).end).toMatchObject({ at: 'refused', said: { say: 'not-waiting', reason: 'working' } })
    expect(c.sessions.typed).toEqual(['go on'])
  })

  it('is not typed into while it asks for something, and left without its Enter when it began to meanwhile', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    const send = () => p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'yes' }).end
    c.sessions.prompt = 'permission'
    expect(await send()).toMatchObject({ at: 'refused', said: { say: 'not-waiting', reason: 'prompt' } })
    c.sessions.prompt = null
    c.sessions.typing = () => void (c.sessions.prompt = 'permission')
    expect(await send()).toMatchObject({ at: 'refused', said: { say: 'left-in-input' } })
    expect(c.sessions.typed).toEqual([])
  })

  it('removed on the computer, ends there and keeps nothing', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await until(() => expect([...p.node.kept.keys()]).toContain(`names:${c.h.runtimeId}`))
    await c.h.ok('phones-revoke', { id: c.h.phones!.list()[0].id })
    await until(() => expect(p.of(c.h).state).toEqual({ at: 'ended', why: 'not-paired' }))
    await until(() => expect([...p.node.kept.keys()]).toEqual(['computers']))
    expect([p.node.keys.size, p.of(c.h).jobs.value]).toEqual([0, null])
  })

  it('removed on the phone, is not on the computer’s list either', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    expect(await c.h.ok('phones-status', {})).toMatchObject({ phones: [{ name: 'Pixel' }] })
    expect(await p.client.remove(c.h.runtimeId)).toEqual({ told: true })
    expect(await c.h.ok('phones-status', {})).toMatchObject({ phones: [] })
    expect([p.client.computers(), p.node.keys.size, [...p.node.kept.keys()]]).toEqual([[], 0, ['computers']])
  })

  it('given less while it is live, signs in again and shows less', async () => {
    const c = await furnished('studio')
    const p = phone()
    await pair(p, c)
    await c.h.ok('phones-set', { id: c.h.phones!.list()[0].id, grant: { actions: [], projects: [c.project], namesOnly: true } })
    await until(() => expect(p.of(c.h)).toMatchObject({ state: { at: 'live' }, grant: { actions: [], namesOnly: true } }))
    expect(p.of(c.h).may('sessions-send')).not.toBeNull()
    expect((await p.of(c.h).run('sessions-send', { id: 'ses_studio', text: 'x' }).end).at).toBe('refused')
    expect(c.sessions.typed).toEqual([])
  })
})

describe('two computers', () => {
  it('show and change each their own', async () => {
    const [a, b] = [await furnished('studio'), await furnished('laptop')]
    const p = phone()
    await pair(p, a)
    await pair(p, b)
    expect([titles(p, a.h), titles(p, b.h)]).toEqual([['studio job'], ['laptop job']])
    await b.h.ok('jobs-create', { objective: 'only here', cwd: b.mine })
    await until(() => expect(titles(p, b.h)).toContain('only here'))
    expect(titles(p, a.h)).toEqual(['studio job'])
    expect(await p.of(a.h).run('sessions-send', { id: 'ses_studio', text: 'to the studio' }).end).toMatchObject({ at: 'done' })
    // A session of the one is none on the other
    expect(await p.of(b.h).run('sessions-send', { id: 'ses_studio', text: 'nowhere' }).end).toMatchObject({ at: 'refused', said: { say: 'gone' } })
    expect([a.sessions.typed, b.sessions.typed]).toEqual([['to the studio'], []])
    await a.h.unplug()
    await until(() => expect(p.of(a.h).state.at).not.toBe('live'))
    expect(p.of(b.h).state.at).toBe('live')
  })

  it('a question answered at the desk first is told with that answer (AMC-34)', async () => {
    const c = await furnished('studio')
    const task = (await c.h.ok('tasks-add', { job: c.job, title: 'one', spec: 'do it', account: 'acc_claude' })).id as string
    const run = (await c.h.ok('jobs-run', { id: c.job })).id as string
    const mine = c.h.state().tasks.find((t) => t.runId === run && t.id !== task)!.id
    const gate = (await c.h.ok('gate-create', { task: mine, question: 'Go on?' })).id as string
    const p = phone()
    await pair(p, c)
    // The Task it holds cannot start, which is a question of its own
    const open = (): string[] => (p.of(c.h).questions.value ?? []).map((q) => q.id)
    await until(() => expect(p.of(c.h).questions.value?.find((q) => q.id === gate)).toMatchObject({ question: 'Go on?' }))
    await c.h.ok('questions-answer', { id: gate, answer: 'no' })
    expect(await p.of(c.h).run('questions-answer', { id: gate, answer: 'yes' }).end).toEqual({ at: 'answered-before', answer: 'no' })
    await until(() => expect(open()).not.toContain(gate))
  })
})
