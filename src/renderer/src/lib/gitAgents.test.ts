import { describe, it, expect } from 'vitest'
import type { Account, SessionInfo } from '../../../core/types'
import { PROVIDER_META } from '../../../core/providers/meta'
import { agentsInFolder } from './gitAgents'

const account = (id: string, provider: 'claude' | 'codex'): Account => ({ id, label: id, configDir: `/cfg/${id}`, color: '#888', createdAt: '2026-12-01T00:00:00Z', provider })
const ACCOUNTS = [account('a-claude', 'claude'), account('a-codex', 'codex')]
const session = (over: Partial<SessionInfo>): SessionInfo => ({ id: 's1', accountId: 'a-claude', cwd: String.raw`C:\repo\src`, status: 'running', title: 'wide', ...over })
const ROOT = String.raw`C:\repo`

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
