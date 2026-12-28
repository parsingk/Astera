import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialectOf } from './dialect'
import { PI_ASK_CHOICES, PI_ASK_EXTENSION, PI_ASK_VARIABLE } from './piAsk'

type Answer = { block: true; reason: string } | undefined
type Handler = (event: { toolName: string; toolCallId: string; input: unknown }, ctx: unknown) => Promise<Answer>

let dir: string
let handler: Handler
let asked: Array<{ title: string; choices: string[]; options: unknown }>
let answer: string | undefined

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pi-ask-'))
  // As Pi loads it: the file itself, by its path
  const file = path.join(dir, 'ask.mjs')
  writeFileSync(file, PI_ASK_EXTENSION)
  const { default: extension } = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: (pi: unknown) => void }
  extension({ on: (name: string, h: Handler) => { if (name === 'tool_call') handler = h } })
  asked = []
  answer = undefined
  vi.stubEnv(PI_ASK_VARIABLE, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const ctx = { hasUI: true, ui: { select: async (title: string, choices: string[], options: unknown) => { asked.push({ title, choices, options }); return answer } } }
const call = (toolName: string, input: unknown): Promise<Answer> => handler({ toolName, toolCallId: 'call_1', input }, ctx)

describe('the question Astera has Pi ask before a tool runs', () => {
  it('is not asked for a plain read', async () => {
    for (const t of ['read', 'grep', 'find', 'ls']) expect(await call(t, { path: 'a' }), t).toBeUndefined()
    expect(asked).toEqual([])
  })

  it('names the command or the file, and only an allow lets it run', async () => {
    answer = PI_ASK_CHOICES.once
    expect(await call('bash', { command: 'mkdir a' })).toBeUndefined()
    expect(asked[0]).toMatchObject({ title: 'Allow bash?\nmkdir a', choices: ['Allow', 'Allow for this session', 'Reject'], options: { blockedKind: 'permission' } })
    for (const no of [PI_ASK_CHOICES.reject, undefined, 'something else']) {
      answer = no
      expect(await call('write', { path: 'note.txt', content: 'x'.repeat(50_000) })).toEqual({ block: true, reason: 'The person declined this.' })
    }
    expect(asked[1].title).toBe('Allow write?\nnote.txt')
    expect(asked).toHaveLength(4)
  })

  it('says so when what it shows is cut', async () => {
    await call('bash', { command: `${'a'.repeat(4000)}; rm -rf b` })
    expect(asked[0].title.endsWith(`${'a'.repeat(10)}\n… (10 more characters not shown)`)).toBe(true)
  })

  it('is asked each time after an allow for once, and once for the session: the same command, or any use of another tool', async () => {
    answer = PI_ASK_CHOICES.once
    await call('bash', { command: 'a' })
    await call('bash', { command: 'a' })
    expect(asked).toHaveLength(2)
    answer = PI_ASK_CHOICES.session
    await call('bash', { command: 'a' })
    await call('edit', { path: 'x' })
    expect(asked).toHaveLength(4)
    answer = PI_ASK_CHOICES.reject
    expect(await call('bash', { command: 'a' })).toBeUndefined()
    expect(await call('edit', { path: 'y' })).toBeUndefined()
    expect(asked).toHaveLength(4)
    expect(await call('bash', { command: 'a; b' })).toMatchObject({ block: true })
    expect(await call('write', { path: 'x' })).toMatchObject({ block: true })
  })

  it('runs nothing where nobody can be asked', async () => {
    expect(await handler({ toolName: 'bash', toolCallId: 'c', input: { command: 'a' } }, { ...ctx, hasUI: false })).toEqual({ block: true, reason: 'Nobody is here to allow this.' })
  })

  it('in a chat, is one its dialect reads', async () => {
    vi.stubEnv(PI_ASK_VARIABLE, 'acp')
    answer = PI_ASK_CHOICES.once
    await call('bash', { command: 'echo "a"\necho b' })
    await call('deploy', { to: 'prod' })
    const read = (i: number): unknown => dialectOf('pi')!.permission!({ toolCall: { toolCallId: 'pi-ui-1', title: asked[i].title, kind: 'other' }, options: [] }).toolCall
    expect(read(0)).toEqual({ toolCallId: 'call_1', title: 'echo "a"\necho b', kind: 'execute' })
    expect(read(1)).toEqual({ toolCallId: 'call_1', title: 'deploy {"to":"prod"}', kind: 'other' })
  })
})
