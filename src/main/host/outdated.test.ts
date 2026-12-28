import { describe, it, expect } from 'vitest'
import { hostIsOutdated, hostSpeaksProcs, hostSpeaksPing, hostSpeaksSpawn, hostSpeaksWorktrees, hostSpeaksDispatch, hostSpeaksRolling, hostSpeaksBlocks, hostSpeaksRollJournal, hostSpeaksChatTakeover, hostSpeaksSlackOwner, hostSpeaksJournal, hostSpeaksUnderstanding, hostSpeaksWorkUnits, hostSpeaksMcpHttp, hostSpeaksRecovery, hostCannotRunAccount } from './outdated'
import { HOST_FEATURE_CHAT_TAKEOVER, HOST_FEATURE_SLACK_OWNER } from '../../core/host/protocol'

describe('hostIsOutdated', () => {
  it('is true when the Host is strictly older than the app', () => {
    expect(hostIsOutdated('1.3.20', '1.3.21')).toBe(true)
    expect(hostIsOutdated('1.2.99', '1.3.0')).toBe(true)
    expect(hostIsOutdated('0.9.9', '1.0.0')).toBe(true)
  })

  it('is false for the same version', () => {
    expect(hostIsOutdated('1.3.21', '1.3.21')).toBe(false)
  })

  it('is false when the Host is newer — after a downgrade the app is the one behind', () => {
    expect(hostIsOutdated('1.3.21', '1.3.20')).toBe(false)
  })

  it('never calls an unreadable version outdated — that would be replacing a Host on a guess', () => {
    expect(hostIsOutdated(null, '1.3.21')).toBe(false)
    expect(hostIsOutdated('', '1.3.21')).toBe(false)
    expect(hostIsOutdated('dev', '1.3.21')).toBe(false)
    expect(hostIsOutdated('1.3.20-beta.1', '1.3.21')).toBe(false)
    expect(hostIsOutdated('1.3.20', 'unknown')).toBe(false)
  })
})

describe('hostSpeaksProcs', () => {
  it('is true for a connected Host that named the proc feature', () => {
    expect(hostSpeaksProcs({ connected: true, features: ['proc'] })).toBe(true)
  })

  it('is false for a connected Host that named no features at all — it predates proc-list', () => {
    expect(hostSpeaksProcs({ connected: true, features: [] })).toBe(false)
  })

  // Nothing to ask, whatever the last hello said: there is no connection to send proc-list on.
  it('is false while disconnected, even if the last hello named the feature', () => {
    expect(hostSpeaksProcs({ connected: false, features: ['proc'] })).toBe(false)
  })
})

describe('hostSpeaksPing', () => {
  it('is true for a connected Host that named the ping feature', () => {
    expect(hostSpeaksPing({ connected: true, features: ['proc', 'ping'] })).toBe(true)
  })

  // A Host from before the heartbeat logs a ping as an unknown message and says nothing back. Sending
  // one anyway and reading that silence as a fault would call a perfectly well Host unresponsive.
  it('is false for a Host that predates the heartbeat', () => {
    expect(hostSpeaksPing({ connected: true, features: ['proc'] })).toBe(false)
    expect(hostSpeaksPing({ connected: true, features: [] })).toBe(false)
  })

  it('is false while disconnected — there is nothing to ping on', () => {
    expect(hostSpeaksPing({ connected: false, features: ['ping'] })).toBe(false)
  })
})

describe('hostSpeaksSpawn', () => {
  it('hostSpeaksSpawn is the spawn feature on a connected Host', () => {
    expect(hostSpeaksSpawn({ connected: true, features: ['proc', 'spawn'] })).toBe(true)
    expect(hostSpeaksSpawn({ connected: true, features: ['proc'] })).toBe(false)
    expect(hostSpeaksSpawn({ connected: false, features: ['spawn'] })).toBe(false)
  })
})

describe('hostSpeaksWorktrees', () => {
  it('hostSpeaksWorktrees is the worktrees feature on a connected Host', () => {
    expect(hostSpeaksWorktrees({ connected: true, features: ['spawn', 'worktrees'] })).toBe(true)
    expect(hostSpeaksWorktrees({ connected: true, features: ['spawn'] })).toBe(false)
    expect(hostSpeaksWorktrees({ connected: false, features: ['spawn', 'worktrees'] })).toBe(false)
  })
})

describe('hostSpeaksDispatch', () => {
  it('hostSpeaksDispatch needs a connected Host that announced dispatch', () => {
    expect(hostSpeaksDispatch({ connected: true, features: ['spawn', 'worktrees', 'dispatch'] })).toBe(true)
    expect(hostSpeaksDispatch({ connected: true, features: ['spawn', 'worktrees'] })).toBe(false) // an S3 Host (D5)
    expect(hostSpeaksDispatch({ connected: false, features: ['dispatch'] })).toBe(false)
  })
  // Task 14 review I1: an unresponsive Host still drives (it sees a yielding app attached), so the app
  // keeps yielding until it answers, is replaced, or the connection drops.
  it('hostSpeaksDispatch stays true while a Host that announced dispatch is unresponsive', () => {
    expect(hostSpeaksDispatch({ connected: false, unresponsive: true, features: ['spawn', 'worktrees', 'dispatch'] })).toBe(true)
    expect(hostSpeaksDispatch({ connected: false, unresponsive: true, features: ['spawn', 'worktrees'] })).toBe(false)
    expect(hostSpeaksDispatch({ connected: false, unresponsive: false, features: ['spawn', 'worktrees', 'dispatch'] })).toBe(false)
  })
})

describe('hostSpeaksRolling', () => {
  it('hostSpeaksRolling needs a connected Host that announced rolling', () => {
    expect(hostSpeaksRolling({ connected: true, features: ['spawn', 'worktrees', 'dispatch', 'rolling'] })).toBe(true)
    expect(hostSpeaksRolling({ connected: true, features: ['spawn', 'worktrees', 'dispatch'] })).toBe(false) // an S4+S5 Host
    expect(hostSpeaksRolling({ connected: false, features: ['rolling'] })).toBe(false)
  })
  // The hostSpeaksDispatch rule: an unresponsive Host still rolls what it owns, so the app keeps yielding.
  it('hostSpeaksRolling stays true while a Host that announced rolling is unresponsive', () => {
    expect(hostSpeaksRolling({ connected: false, unresponsive: true, features: ['rolling'] })).toBe(true)
    expect(hostSpeaksRolling({ connected: false, unresponsive: true, features: ['dispatch'] })).toBe(false)
    expect(hostSpeaksRolling({ connected: false, unresponsive: false, features: ['rolling'] })).toBe(false)
  })
})

describe('hostSpeaksChatTakeover', () => {
  it('hostSpeaksChatTakeover follows hostSpeaksRolling: connected or unresponsive, with the feature', () => {
    const f = [HOST_FEATURE_CHAT_TAKEOVER]
    expect(hostSpeaksChatTakeover({ connected: true, features: f })).toBe(true)
    expect(hostSpeaksChatTakeover({ connected: false, unresponsive: true, features: f })).toBe(true)
    expect(hostSpeaksChatTakeover({ connected: false, features: f })).toBe(false)
    expect(hostSpeaksChatTakeover({ connected: true, features: [] })).toBe(false)
  })
})

describe('hostSpeaksBlocks', () => {
  it('needs a Host that announced blocks, connected or unresponsive (the hostSpeaksRolling rule)', () => {
    expect(hostSpeaksBlocks({ connected: true, features: ['rolling', 'blocks'] })).toBe(true)
    expect(hostSpeaksBlocks({ connected: true, features: ['spawn', 'worktrees', 'dispatch', 'rolling'] })).toBe(false) // an S6 Host before Task 3
    expect(hostSpeaksBlocks({ connected: false, features: ['blocks'] })).toBe(false)
    expect(hostSpeaksBlocks({ connected: false, unresponsive: true, features: ['blocks'] })).toBe(true)
  })
})

describe('hostSpeaksRollJournal', () => {
  it('needs a connected Host that announced roll-journal; an unresponsive one is not asked', () => {
    expect(hostSpeaksRollJournal({ connected: true, features: ['rolling', 'blocks', 'roll-journal'] })).toBe(true)
    expect(hostSpeaksRollJournal({ connected: true, features: ['rolling', 'blocks'] })).toBe(false) // an S6 Host before Task 4
    expect(hostSpeaksRollJournal({ connected: false, features: ['roll-journal'] })).toBe(false)
  })
})

describe('hostSpeaksSlackOwner (Slack in the Host, P5)', () => {
  it('holds while connected or unresponsive with the feature, and not after a close', () => {
    const f = [HOST_FEATURE_SLACK_OWNER]
    expect(hostSpeaksSlackOwner({ connected: true, features: f })).toBe(true)
    expect(hostSpeaksSlackOwner({ connected: false, unresponsive: true, features: f })).toBe(true)
    expect(hostSpeaksSlackOwner({ connected: false, features: [] })).toBe(false)
    expect(hostSpeaksSlackOwner({ connected: true, features: ['rolling'] })).toBe(false)
  })
})

describe('hostSpeaksJournal (Host journal J2)', () => {
  it('holds for a connected or unresponsive Host that announced journal, and nothing else', () => {
    expect(hostSpeaksJournal({ connected: true, features: ['journal'] })).toBe(true)
    expect(hostSpeaksJournal({ connected: false, unresponsive: true, features: ['journal'] })).toBe(true)
    expect(hostSpeaksJournal({ connected: false, features: ['journal'] })).toBe(false)
    expect(hostSpeaksJournal({ connected: true, features: ['spawn'] })).toBe(false)
  })
})

describe('hostSpeaksRecovery (remote runtime design §2.6)', () => {
  it('holds for a connected or unresponsive Host that announced recovery, and nothing else', () => {
    expect(hostSpeaksRecovery({ connected: true, features: ['recovery'] })).toBe(true)
    expect(hostSpeaksRecovery({ connected: false, unresponsive: true, features: ['recovery'] })).toBe(true)
    expect(hostSpeaksRecovery({ connected: false, features: ['recovery'] })).toBe(false)
    expect(hostSpeaksRecovery({ connected: true, features: ['journal'] })).toBe(false)
  })
})

describe('hostSpeaksUnderstanding (E1 §2)', () => {
  it('holds for a connected or unresponsive Host that announced understanding, and nothing else', () => {
    expect(hostSpeaksUnderstanding({ connected: true, features: ['understanding'] })).toBe(true)
    expect(hostSpeaksUnderstanding({ connected: false, unresponsive: true, features: ['understanding'] })).toBe(true)
    expect(hostSpeaksUnderstanding({ connected: false, features: ['understanding'] })).toBe(false)
    expect(hostSpeaksUnderstanding({ connected: true, features: ['journal'] })).toBe(false)
  })
})

describe('hostSpeaksWorkUnits (E2 §3)', () => {
  it('holds for a connected or unresponsive Host that announced work-units, and nothing else', () => {
    expect(hostSpeaksWorkUnits({ connected: true, features: ['work-units'] })).toBe(true)
    expect(hostSpeaksWorkUnits({ connected: false, unresponsive: true, features: ['work-units'] })).toBe(true)
    expect(hostSpeaksWorkUnits({ connected: false, features: ['work-units'] })).toBe(false)
    expect(hostSpeaksWorkUnits({ connected: true, features: ['understanding'] })).toBe(false)
  })
})

describe('hostSpeaksMcpHttp (MCP HTTP design §4)', () => {
  it('holds only for a connected Host that announced mcp-http: the screen needs its answers', () => {
    expect(hostSpeaksMcpHttp({ connected: true, features: ['mcp-http'] })).toBe(true)
    expect(hostSpeaksMcpHttp({ connected: false, features: ['mcp-http'] })).toBe(false)
    expect(hostSpeaksMcpHttp({ connected: true, features: ['workspace'] })).toBe(false)
  })
})

// A Host from before Antigravity accounts starts an account's terminal without its folder, so on the PC's own sign-in. One
// from before Copilot opens no terminal for it, on the PC's login or not, and its chat keeps no approvals off
describe('hostCannotRunAccount', () => {
  const old = { connected: true, features: ['acp-sessions'] }
  it('holds for a Host that is there and did not announce what the account needs', () => {
    expect(hostCannotRunAccount('antigravity', true, old)).toBe(true)
    expect(hostCannotRunAccount('antigravity', true, { ...old, connected: false, unresponsive: true })).toBe(true)
    expect(hostCannotRunAccount('antigravity', false, old)).toBe(false)
    expect(hostCannotRunAccount('antigravity', true, { connected: true, features: ['agy-accounts'] })).toBe(false)
    expect(hostCannotRunAccount('copilot', true, { connected: true, features: ['agy-accounts'] })).toBe(true)
    expect(hostCannotRunAccount('copilot', false, { connected: true, features: ['agy-accounts'] })).toBe(true)
    expect(hostCannotRunAccount('copilot', true, { connected: true, features: ['copilot'] })).toBe(false)
    for (const p of ['grok', 'kimi', 'qwen', 'pi'] as const)
      for (const own of [true, false]) {
        expect(hostCannotRunAccount(p, own, { connected: true, features: ['agy-accounts', 'copilot'] }), p).toBe(true)
        expect(hostCannotRunAccount(p, own, { connected: true, features: ['more-agents'] }), p).toBe(false)
      }
    // A Host from before DeepSeek would start its chat without the permission mode and open no dsh-tui
    for (const own of [true, false]) {
      expect(hostCannotRunAccount('deepseek-harness', own, { connected: true, features: ['agy-accounts', 'copilot', 'more-agents'] })).toBe(true)
      expect(hostCannotRunAccount('deepseek-harness', own, { connected: true, features: ['more-agents', 'deepseek'] })).toBe(false)
    }
    // A Host from before Hermes would hand its shell Astera's session and open no terminal for it
    for (const own of [true, false]) {
      expect(hostCannotRunAccount('hermes', own, { connected: true, features: ['agy-accounts', 'copilot', 'more-agents', 'deepseek'] })).toBe(true)
      expect(hostCannotRunAccount('hermes', own, { connected: true, features: ['more-agents', 'deepseek', 'hermes'] })).toBe(false)
    }
  })
  // It reads the first ten registrations only (MAX_EXTERNAL_REVIEWERS was 10 until these agents came)
  it('holds for any registration past the tenth on a Host from before there could be more', () => {
    for (const p of ['antigravity', 'copilot', null] as const) {
      const has = { connected: true, features: ['agy-accounts', 'copilot'] }
      expect(hostCannotRunAccount(p, true, has, 9), String(p)).toBe(false)
      expect(hostCannotRunAccount(p, true, has, 10), String(p)).toBe(true)
      expect(hostCannotRunAccount(p, true, { ...has, features: [...has.features, 'more-agents'] }, 10), String(p)).toBe(false)
    }
  })
  it('does not hold with no Host: the next one this app starts is its own version', () => {
    expect(hostCannotRunAccount('antigravity', true, { connected: false, features: [] })).toBe(false)
    expect(hostCannotRunAccount('copilot', true, { connected: false, features: [] })).toBe(false)
  })
})
