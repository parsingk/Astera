import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentLastAnswer } from './lastAnswer'

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-answer-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const pi = (dir: string, answer: string): void => {
  const d = path.join(dir, 'sessions', 'w')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 't_c1.jsonl'), [{ type: 'session', id: 'c1', cwd: '/w' }, { type: 'message', id: 'a', parentId: null, message: { role: 'assistant', content: answer } }].map((x) => JSON.stringify(x)).join('\n'))
}

describe('agentLastAnswer', () => {
  it("is read from the agent's own folder: the PC's, the one its environment names, an account's", async () => {
    pi(path.join(home, '.pi', 'agent'), 'the PC')
    pi(path.join(home, 'named'), 'named')
    pi(path.join(home, 'account'), 'the account')
    const o = { env: {}, homedir: home, ownDir: null }
    expect(await agentLastAnswer('pi', 'c1', o)).toBe('the PC')
    expect(await agentLastAnswer('pi', 'c1', { ...o, env: { PI_CODING_AGENT_DIR: path.join(home, 'named') } })).toBe('named')
    expect(await agentLastAnswer('pi', 'c1', { ...o, ownDir: path.join(home, 'account') })).toBe('the account')
  })
  it('is none for an agent with nothing kept', async () => {
    for (const kind of ['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'opencode'] as const) expect(await agentLastAnswer(kind, 'c1', { env: {}, homedir: home, ownDir: null }), kind).toBeNull()
  })
})
