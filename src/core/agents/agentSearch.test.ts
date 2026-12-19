import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseAgentSearch, SEARCH_PROGRAMS, type AgentSearchRecord } from './agentSearch'
import { readAgentSearch, writeAgentSearch } from './agentSearchFile'

const rec = (): AgentSearchRecord => ({
  searchedAt: '2026-12-14T00:00:00.000Z',
  programs: { claude: 'C:\\bin\\claude.exe', codex: null, agy: '/usr/bin/agy', opencode: null, gemini: null, copilot: '\\\\srv\\x\\copilot.exe', dsh: null, hermes: null, grok: null, kimi: '/k/kimi', qwen: null, pi: null }
})
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'agent-search-'))

describe('agent-search.json', () => {
  it('a written record reads back the same', async () => {
    const file = path.join(tmp(), 'sub', 'agent-search.json')
    await writeAgentSearch(file, rec())
    expect(await readAgentSearch(file)).toEqual(rec())
  })
  it('a missing file and broken JSON read null', async () => {
    const dir = tmp()
    expect(await readAgentSearch(path.join(dir, 'none.json'))).toBeNull()
    const bad = path.join(dir, 'bad.json')
    writeFileSync(bad, '{ nope')
    expect(await readAgentSearch(bad)).toBeNull()
  })
  it('parse refuses a relative path, an unknown version and a missing program key', () => {
    const ok = { version: 1, ...rec() }
    expect(parseAgentSearch(ok)).toEqual(rec())
    expect(parseAgentSearch({ ...ok, programs: { ...ok.programs, agy: 'agy.exe' } })).toBeNull()
    expect(parseAgentSearch({ ...ok, version: 2 })).toBeNull()
    const { dsh: _dsh, ...missing } = ok.programs
    expect(SEARCH_PROGRAMS).toContain('dsh')
    expect(parseAgentSearch({ ...ok, programs: missing })).toBeNull()
    // One an app from before these four agents left says nothing of them, so it is no answer: the app searches as it starts
    const { grok: _grok, kimi: _kimi, qwen: _qwen, pi: _pi, ...before } = ok.programs
    expect(parseAgentSearch({ ...ok, programs: before })).toBeNull()
    // Nor one from before Hermes (2026-12-19)
    const { hermes: _hermes, ...beforeHermes } = ok.programs
    expect(parseAgentSearch({ ...ok, programs: beforeHermes })).toBeNull()
  })
})
