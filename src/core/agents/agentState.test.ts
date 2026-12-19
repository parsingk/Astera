import { describe, expect, it } from 'vitest'
import { contentHashOf, type AgentCheck } from './agentChecks'
import { externalStateOf, nativeStateOf, unregisteredStateOf, STATE_RANK, type AgentStateInput } from './agentState'
import type { AgentSearchRecord } from './agentSearch'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { agentRows } from './view'

const R: ExternalReviewer = { id: 'ext_0000000a', name: 'Mine', command: '/opt/x', args: ['--acp'], env: [{ name: 'MY_API_KEY', secret: true }, { name: 'MY_REGION', secret: false, value: 'x' }] }
const NO_SECRET: ExternalReviewer = { id: 'ext_0000000b', name: 'Plain', command: '/opt/y', args: [] }
const SEARCH: AgentSearchRecord = {
  searchedAt: '2026-12-14T00:00:00.000Z',
  programs: { claude: '/bin/claude', codex: null, agy: null, opencode: '/bin/opencode', gemini: null, copilot: null, dsh: null, hermes: null, grok: null, kimi: null, qwen: null, pi: null }
}
const input = (over: Partial<AgentStateInput> = {}): AgentStateInput => ({
  search: SEARCH, checks: {}, stored: { [R.id]: ['MY_API_KEY'] }, trustUnavailable: false, found: {}, platform: 'win32', ...over
})
const checkFor = (r: ExternalReviewer, over: Partial<AgentCheck> = {}): AgentCheck => ({ at: 'now', ok: true, kind: 'ok', contentHash: contentHashOf(r), ...over })
const trusted = new Set([R.id, NO_SECRET.id])

describe('externalStateOf', () => {
  it('is not-installed first, even when trust is unavailable', () => {
    expect(externalStateOf(R, null, input({ found: { [R.id]: false }, trustUnavailable: true })).state).toBe('not-installed')
  })
  it('is trust-unavailable when the confirmations or the secrets cannot be read', () => {
    expect(externalStateOf(R, null, input({ trustUnavailable: true })).state).toBe('trust-unavailable')
    expect(externalStateOf(R, trusted, input({ stored: null })).state).toBe('trust-unavailable')
  })
  it('is untrusted before a missing secret', () => {
    expect(externalStateOf(R, new Set(), input({ stored: {} })).state).toBe('untrusted')
  })
  it('is secret-missing when a secret variable has no stored name, and not for a plain one', () => {
    expect(externalStateOf(R, trusted, input({ stored: {} })).state).toBe('secret-missing')
    expect(externalStateOf(R, trusted, input()).state).toBe('untested')
  })
  it('reads the current check: too-old, unsupported-version, sign-in, ready, error', () => {
    const state = (over: Partial<AgentCheck>) => externalStateOf(R, trusted, input({ checks: { [R.id]: checkFor(R, over) } }))
    expect(state({ ok: false, kind: 'too-old' }).state).toBe('too-old')
    expect(state({ ok: false, kind: 'unsupported-version' }).state).toBe('too-old')
    expect(state({ ok: false, kind: 'sign-in' }).state).toBe('sign-in')
    expect(state({}).state).toBe('ready')
    expect(state({ ok: false, kind: 'protocol' }).state).toBe('error')
    expect(state({}).lastCheck?.kind).toBe('ok')
  })
  it('ignores a check made for older content, and an absent one', () => {
    expect(externalStateOf(R, trusted, input({ checks: { [R.id]: checkFor(R, { contentHash: 'f'.repeat(64) }) } }))).toEqual({ state: 'untested', found: true })
    expect(externalStateOf(R, trusted, input())).toEqual({ state: 'untested', found: true })
  })
})

describe('unregisteredStateOf and nativeStateOf', () => {
  it('unregistered: unsearched, found with its path, not-installed', () => {
    expect(unregisteredStateOf('opencode', input({ search: null }))).toEqual({ state: 'unsearched' })
    expect(unregisteredStateOf('opencode', input())).toEqual({ state: 'found', found: true, path: '/bin/opencode' })
    expect(unregisteredStateOf('gemini-cli', input())).toEqual({ state: 'not-installed', found: false })
  })
  it('a declared agent nobody registered: the Host looked for its plugin\u2019s program, as main\u2019s search does not', () => {
    const key = '@acme/mock-agents:mock'
    expect(unregisteredStateOf(key, input({ found: { [key]: true } }))).toEqual({ state: 'found', found: true })
    expect(unregisteredStateOf(key, input({ found: { [key]: false } }))).toEqual({ state: 'not-installed', found: false })
    // Not looked for (asleep, or the list not read): never a guess that it is not installed
    expect(unregisteredStateOf(key, input())).toEqual({ state: 'unsearched' })
    expect(unregisteredStateOf(key, input({ search: null, found: { [key]: true } }))).toEqual({ state: 'found', found: true })
  })
  it('native: unsearched, not-installed, no-account, accounts', () => {
    expect(nativeStateOf('claude', 1, input({ search: null }))).toEqual({ state: 'unsearched' })
    expect(nativeStateOf('codex', 1, input())).toEqual({ state: 'not-installed', found: false })
    expect(nativeStateOf('claude', 0, input())).toEqual({ state: 'no-account', found: true, path: '/bin/claude' })
    expect(nativeStateOf('claude', 2, input())).toEqual({ state: 'accounts', found: true, path: '/bin/claude' })
  })
})

describe('a row of two registrations', () => {
  it('takes its best instance: ready beats untrusted', () => {
    const a: ExternalReviewer = { id: 'ext_0000000c', name: 'A', command: '/opt/opencode', args: ['acp'], preset: 'opencode' }
    const b: ExternalReviewer = { id: 'ext_0000000d', name: 'B', command: '/opt/opencode', args: ['acp'], preset: 'opencode' }
    const rows = agentRows({
      accounts: [], registrations: [a, b], platform: 'win32', trusted: new Set([a.id]),
      state: input({ checks: { [a.id]: checkFor(a) } })
    })
    const row = rows.find((r) => r.agentId === 'opencode')!
    expect(row.instances.map((i) => (i.kind === 'external' ? i.state : ''))).toEqual(['ready', 'untrusted'])
    expect(row).toMatchObject({ state: 'ready', path: '/opt/opencode', foundAt: SEARCH.searchedAt })
  })
  it('ranks ready first and unsearched last', () => {
    expect(STATE_RANK[0]).toBe('ready')
    expect(STATE_RANK.at(-1)).toBe('unsearched')
  })
})
