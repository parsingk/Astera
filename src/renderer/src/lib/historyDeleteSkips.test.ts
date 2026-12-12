import { describe, it, expect } from 'vitest'
import { historySkipMessages } from './historyDeleteSkips'

describe('historySkipMessages', () => {
  it('a busy project names what runs in it, a failed one counts, and nothing skipped says nothing', () => {
    expect(historySkipMessages([])).toEqual([])
    expect(historySkipMessages([{ projectPath: 'a', reason: 'SESSION:Antigravity' }])).toEqual([
      { key: 'settings.history.deleteBusy', params: { count: 1, name: 'Antigravity' } }
    ])
    expect(historySkipMessages([{ projectPath: 'a', reason: 'FAILED' }])).toEqual([{ key: 'settings.history.deleteFailed', params: { count: 1 } }])
  })
  it('a folder kept hidden for its Antigravity/OpenCode conversations is its own text, never "AGENT_HISTORY is running"', () => {
    expect(historySkipMessages([{ projectPath: 'a', reason: 'AGENT_HISTORY' }, { projectPath: 'b', reason: 'AGENT_HISTORY' }])).toEqual([
      { key: 'settings.history.deleteAgentKept', params: { count: 2 } }
    ])
  })
  // Final re-review N1: a folder whose agent conversations could not be checked stays hidden, and says so in its own words
  it('a folder kept hidden because its Antigravity/OpenCode conversations could not be checked is its own text', () => {
    expect(historySkipMessages([{ projectPath: 'a', reason: 'AGENT_HISTORY_UNCHECKED' }, { projectPath: 'b', reason: 'AGENT_HISTORY' }])).toEqual([
      { key: 'settings.history.deleteAgentKept', params: { count: 1 } },
      { key: 'settings.history.deleteAgentUnchecked', params: { count: 1 } }
    ])
  })
  it('a Host that did not answer is its own text, never "UNKNOWN is running"', () => {
    expect(historySkipMessages([{ projectPath: 'a', reason: 'UNKNOWN' }, { projectPath: 'b', reason: 'RUN:dev' }])).toEqual([
      { key: 'settings.history.deleteBusy', params: { count: 1, name: 'dev' } },
      { key: 'history.delete.inUseUnknown', params: { count: 1 } }
    ])
  })
})
