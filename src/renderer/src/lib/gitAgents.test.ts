import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Account, SessionInfo } from '../../../core/types'
import { PROVIDER_META } from '../../../core/providers/meta'

const confirmModal = vi.fn(async (_req: unknown) => true)
vi.mock('./confirm', () => ({ confirmModal: (req: unknown) => confirmModal(req) }))
const { agentsInFolder, askPastAgents, inFolder } = await import('./gitAgents')
const t = (key: string, p?: Record<string, unknown>): string => (p ? key + JSON.stringify(p) : key)

const account = (id: string, provider: 'claude' | 'codex'): Account => ({ id, label: id, configDir: `/cfg/${id}`, color: '#888', createdAt: '2026-12-01T00:00:00Z', provider })
const ACCOUNTS = [account('a-claude', 'claude'), account('a-codex', 'codex')]
const session = (over: Partial<SessionInfo>): SessionInfo => ({ id: 's1', accountId: 'a-claude', cwd: String.raw`C:\repo\src`, status: 'running', title: 'wide', ...over })
const ROOT = String.raw`C:\repo`

describe('inFolder', () => {
  it('tells a path inside a folder from one beside it', () => {
    expect(inFolder('C:/p', 'C:/p/a.txt', 'win32')).toBe(true)
    expect(inFolder('C:/p', 'C:/p', 'win32')).toBe(true)
    expect(inFolder('C:/p', 'C:/pa/a.txt', 'win32')).toBe(false)
    expect(inFolder(String.raw`C:\P`, 'c:/p/sub/a.txt', 'win32')).toBe(true)
    expect(inFolder('/home/P', '/home/p/a.txt', 'linux')).toBe(false)
  })
})

describe('agentsInFolder', () => {
  it('calls a busy Claude session inside the work tree working, and the same session idle only open', () => {
    expect(agentsInFolder(ROOT, [session({})], ACCOUNTS, { s1: true }, 'win32')).toEqual([{ id: 's1', name: 'wide', working: true }])
    expect(agentsInFolder(ROOT, [session({})], ACCOUNTS, { s1: false }, 'win32')).toEqual([{ id: 's1', name: 'wide', working: false }])
    expect(agentsInFolder(ROOT, [session({})], ACCOUNTS, {}, 'win32')).toEqual([{ id: 's1', name: 'wide', working: false }])
  })

  it('never calls a Codex session working: its busy signal is not trusted', () => {
    expect(agentsInFolder(ROOT, [session({ accountId: 'a-codex' })], ACCOUNTS, { s1: true }, 'win32')).toEqual([{ id: 's1', name: 'wide', working: false }])
  })

  it('leaves out an exited session and one in a sibling folder that shares the prefix', () => {
    expect(agentsInFolder(ROOT, [session({ status: 'exited' })], ACCOUNTS, { s1: true }, 'win32')).toEqual([])
    expect(agentsInFolder(ROOT, [session({ cwd: String.raw`C:\repo-other` })], ACCOUNTS, {}, 'win32')).toEqual([])
  })

  it('matches the work tree itself and a folder inside it in another case and slash on win32, but not on linux', () => {
    expect(agentsInFolder('c:/repo', [session({ cwd: String.raw`C:\Repo\sub` })], ACCOUNTS, {}, 'win32')).toHaveLength(1)
    expect(agentsInFolder(String.raw`C:\repo\\`, [session({ cwd: ROOT })], ACCOUNTS, {}, 'win32')).toHaveLength(1)
    expect(agentsInFolder('/home/u/repo', [session({ cwd: '/home/u/Repo/sub' })], ACCOUNTS, {}, 'linux')).toEqual([])
  })

  it('names a session with a blank title by its provider', () => {
    expect(agentsInFolder(ROOT, [session({ title: '  ', accountId: 'a-codex' })], ACCOUNTS, {}, 'win32')[0].name).toBe(PROVIDER_META.codex.displayName)
  })
})

describe('askPastAgents', () => {
  beforeEach(() => confirmModal.mockClear())

  it('answers true without asking when there is no agent', async () => {
    expect(await askPastAgents([], t, 'git.agent.askCheckout')).toBe(true)
    expect(confirmModal).not.toHaveBeenCalled()
  })

  it('asks once, naming each session, when there are agents, and answers what the person chose', async () => {
    const agents = [{ id: 's1', name: 'wide', working: true }, { id: 's2', name: 'narrow', working: false }]
    expect(await askPastAgents(agents, t, 'git.agent.askPull')).toBe(true)
    expect(confirmModal).toHaveBeenCalledTimes(1)
    expect(confirmModal.mock.calls[0][0]).toEqual({
      title: 'git.agent.askTitle',
      body: 'git.agent.askPull',
      footer: 'git.agent.inQuestion{"name":"wide"}\ngit.agent.inQuestion{"name":"narrow"}',
      confirmLabel: 'git.agent.askConfirm',
      cancelFocus: true,
    })
    confirmModal.mockResolvedValueOnce(false)
    expect(await askPastAgents(agents, t, 'git.agent.askCheckout')).toBe(false)
  })
})
