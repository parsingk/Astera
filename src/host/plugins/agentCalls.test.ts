// The log of agent tool calls (plugin agent tools design §5): the last 200 calls of each plugin, none older than 7
// days, newest first, read per project; removed with the plugin's data.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, promises as fs, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENT_CALLS_DAYS, AGENT_CALLS_MAX, createAgentCallLog, type AgentCallEntry } from './agentCalls'
import { agentCallsFile, forgetPluginData, keepPluginDataForDev } from './pluginData'
import { pluginsRoot } from './registry'
import { mkdirSync } from 'node:fs'

const DAY = 86_400_000
let profile = ''
beforeEach(() => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'agent-calls-'))
  for (const folder of ['db', 'dev']) mkdirSync(path.join(pluginsRoot(profile), 'installed', folder), { recursive: true })
})
afterEach(() => rmSync(profile, { recursive: true, force: true }))

const entry = (n: number, over: Partial<AgentCallEntry> = {}): AgentCallEntry => ({
  at: n,
  project: 'C:\\Work\\A',
  session: 'ses1',
  agent: 'fix-orders',
  vendor: 'claude',
  tool: 'query',
  effect: 'read',
  summary: `call ${n}`,
  outcome: 'done',
  ...over
})

describe('the agent call log', () => {
  it('keeps the last 200 calls of a plugin and none older than 7 days, newest first', async () => {
    let t = 0
    const log = createAgentCallLog({ profileDir: profile, now: () => t })
    for (let i = 1; i <= 230; i++) {
      t = i
      await log.append('db', entry(i))
    }
    const all = await log.read('db', null)
    expect(all).toHaveLength(AGENT_CALLS_MAX)
    expect(all[0].summary).toBe('call 230')
    expect(all.at(-1)?.summary).toBe('call 31')
    t = 231 + AGENT_CALLS_DAYS * DAY
    expect(await log.read('db', null)).toEqual([])
    expect(AGENT_CALLS_MAX).toBe(200)
    expect(AGENT_CALLS_DAYS).toBe(7)
  })

  it('reads one project’s calls, comparing paths as the platform does, and the calls that named no project', async () => {
    const log = createAgentCallLog({ profileDir: profile, now: () => 10 })
    await log.append('db', entry(1))
    await log.append('db', entry(2, { project: 'D:\\Other' }))
    await log.append('db', entry(3, { project: null }))
    const mine = await log.read('db', process.platform === 'win32' ? 'c:\\work\\a' : 'C:\\Work\\A')
    expect(mine.map((e) => e.summary)).toEqual(['call 3', 'call 1'])
  })

  // Final review M12: a call that ends after its plugin was removed does not make its log again
  it('keeps no log for a plugin that is not installed', async () => {
    const log = createAgentCallLog({ profileDir: profile, now: () => 10 })
    await log.append('gone', entry(1))
    expect(await log.read('gone', null)).toEqual([])
    await expect(fs.stat(agentCallsFile(profile, 'gone'))).rejects.toThrow()
  })

  it('cuts a long summary and survives a line cut short', async () => {
    const log = createAgentCallLog({ profileDir: profile, now: () => 10 })
    await log.append('db', entry(1, { summary: 'x'.repeat(2000) }))
    await fs.appendFile(agentCallsFile(profile, 'db'), '{"at":2,"tool":"q\n')
    await log.append('db', entry(3))
    const all = await log.read('db', null)
    expect(all.map((e) => e.at)).toEqual([3, 1])
    expect(all[1].summary.length).toBeLessThanOrEqual(500)
  })

  it('is removed with the plugin’s data and on a dev unregister', async () => {
    const log = createAgentCallLog({ profileDir: profile, now: () => 10 })
    await log.append('db', entry(1))
    await forgetPluginData(profile, 'db')
    expect(await log.read('db', null)).toEqual([])
    await log.append('dev', entry(1))
    await keepPluginDataForDev(profile, 'dev', { id: 'dev', path: '/src', keptAt: 1 })
    expect(await log.read('dev', null)).toEqual([])
  })
})
