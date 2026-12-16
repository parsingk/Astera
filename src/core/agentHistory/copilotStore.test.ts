import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copilotHome, copilotLastAnswer, listCopilotConversations, readCopilotTranscript } from './copilotStore'

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-copilot-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const ID = '45520a98-afa0-4f10-aa17-e2ed52cfc157'
/** A session folder as Copilot 1.0.128 leaves it: workspace.yaml, and events.jsonl once something was asked. */
function write(id: string, yaml: Record<string, string>, events?: unknown[], at?: string): void {
  const d = path.join(home, 'session-state', id)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'workspace.yaml'), Object.entries({ id, client_name: 'github/cli', user_named: 'false', ...yaml }).map(([k, v]) => `${k}: ${v}\n`).join(''))
  if (events === undefined) return
  const file = path.join(d, 'events.jsonl')
  fs.writeFileSync(file, events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n')
  if (at !== undefined) fs.utimesSync(file, new Date(at), new Date(at))
}
const user = (content: string, more: Record<string, unknown> = {}): unknown => ({ type: 'user.message', data: { content, transformedContent: `<current_datetime/>${content}`, ...more }, timestamp: '2026-12-16T13:33:10.173Z' })
const answer = (content: string, more: Record<string, unknown> = {}): unknown => ({ type: 'assistant.message', data: { content, toolRequests: [] }, timestamp: '2026-12-16T13:33:40.000Z', ...more })
const START = { type: 'session.start', data: { sessionId: ID } }

describe('copilotHome', () => {
  it('is the account folder, what the environment names, or ~/.copilot', () => {
    expect(copilotHome({}, '/h/me')).toBe(path.join('/h/me', '.copilot'))
    expect(copilotHome({ COPILOT_HOME: '/c' }, '/h/me')).toBe('/c')
    expect(copilotHome({ COPILOT_HOME: '/c' }, '/h/me', '/h/me/.copilot-accounts/work')).toBe('/h/me/.copilot-accounts/work')
  })
})

describe('listCopilotConversations', () => {
  it('lists what was asked, under its name and folder, dated by its last line', async () => {
    write(ID, { cwd: 'F:\\work\\쿠폰', name: "'Fix: the coupon'", updated_at: '2026-12-16T13:33:10.156Z' }, [START, user('Fix: the coupon')], '2026-12-16T14:00:00.000Z')
    expect(await listCopilotConversations(home, {})).toEqual([
      { kind: 'copilot', store: 'copilot', id: ID, title: 'Fix: the coupon', folder: 'F:\\work\\쿠폰', updatedAt: '2026-12-16T14:00:00.000Z' }
    ])
  })

  it('leaves out one nobody asked anything in, and a folder it cannot read', async () => {
    write('11111111-2222-4333-8444-555555555555', { cwd: '/w' })
    write('22222222-2222-4333-8444-555555555555', { name: 'no folder' }, [START])
    fs.mkdirSync(path.join(home, 'session-state', 'empty'))
    expect(await listCopilotConversations(home, {})).toEqual([])
  })

  it('is empty with no store, and rejects when the store is there but cannot be read', async () => {
    expect(await listCopilotConversations(path.join(home, 'none'), {})).toEqual([])
    fs.writeFileSync(path.join(home, 'session-state'), 'a file')
    await expect(listCopilotConversations(home, {})).rejects.toThrow()
  })
})

describe('what was said', () => {
  it('is the person\'s words and the agent\'s, without what Copilot or a sub-agent added', async () => {
    write(ID, { cwd: '/w' }, [START, user('hi'), user('a skill\'s text', { source: 'skill-pdf' }), answer(''), answer('sub', { agentId: 'a1' }), answer(' hello '), '{"half'])
    expect(await readCopilotTranscript(home, ID, 10)).toEqual({
      messages: [{ role: 'user', text: 'hi', timestamp: '2026-12-16T13:33:10.173Z' }, { role: 'assistant', text: 'hello', timestamp: '2026-12-16T13:33:40.000Z' }],
      truncated: false
    })
    expect(await readCopilotTranscript(home, ID, 1)).toMatchObject({ messages: [{ text: 'hello' }], truncated: true })
    expect(await readCopilotTranscript(home, '../..', 10)).toEqual({ messages: [], truncated: false })
  })

  it('the last answer is the newest turn\'s, none when that turn has none yet', async () => {
    write(ID, { cwd: '/w' }, [user('1'), answer('one'), user('2'), answer('two'), answer('')])
    expect(await copilotLastAnswer(home, ID)).toBe('two')
    write(ID, { cwd: '/w' }, [user('1'), answer('one'), user('2')])
    expect(await copilotLastAnswer(home, ID)).toBeNull()
    expect(await copilotLastAnswer(home, 'missing')).toBeNull()
  })
})
