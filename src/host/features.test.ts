import { describe, it, expect } from 'vitest'
import { hostFeatures } from './features'
import { HOST_FEATURE_AGY_ACCOUNTS, HOST_FEATURE_COPILOT, HOST_FEATURE_MORE_AGENTS, HOST_FEATURE_DEEPSEEK, HOST_FEATURE_HERMES, HOST_FEATURE_BLOCKS, HOST_FEATURE_CHAT_TAKEOVER, HOST_FEATURE_COORDINATOR_IDLE, HOST_FEATURE_DISPATCH, HOST_FEATURE_DRIVER, HOST_FEATURE_EVENTS, HOST_FEATURE_JOURNAL, HOST_FEATURE_EXTERNAL_AGENTS, HOST_FEATURE_LSP, HOST_FEATURE_MCP_HTTP, HOST_FEATURE_PLUGINS, HOST_FEATURE_RECOVERY, HOST_FEATURE_REMOTE, HOST_FEATURE_ROLLING, HOST_FEATURE_ROLL_JOURNAL, HOST_FEATURE_SESSION_SIGNALS, HOST_FEATURE_SLACK_OWNER, HOST_FEATURE_SPAWN, HOST_FEATURE_TASK_REVIEWER, HOST_FEATURE_ACP_SESSIONS, HOST_FEATURE_AGENT_COORDINATOR, HOST_FEATURE_CHAT_COORDINATOR, HOST_FEATURE_UNDERSTANDING, HOST_FEATURE_WORKSPACE, HOST_FEATURE_WORKSPACE_SIZE, HOST_FEATURE_WORK_UNITS, HOST_FEATURE_WORKTREES } from '../core/host/protocol'

describe('hostFeatures (R17)', () => {
  it('announces spawn, worktrees, dispatch, rolling, blocks and roll-journal together, or none of them', () => {
    expect(hostFeatures({ spawns: true })).toEqual([
      HOST_FEATURE_SPAWN,
      HOST_FEATURE_WORKTREES,
      HOST_FEATURE_DISPATCH,
      HOST_FEATURE_DRIVER,
      HOST_FEATURE_ROLLING,
      HOST_FEATURE_BLOCKS,
      HOST_FEATURE_ROLL_JOURNAL,
      HOST_FEATURE_CHAT_TAKEOVER,
      HOST_FEATURE_WORK_UNITS,
      HOST_FEATURE_RECOVERY,
      HOST_FEATURE_SESSION_SIGNALS,
      HOST_FEATURE_COORDINATOR_IDLE,
      HOST_FEATURE_JOURNAL,
      HOST_FEATURE_EVENTS,
      HOST_FEATURE_UNDERSTANDING,
      HOST_FEATURE_MCP_HTTP,
      HOST_FEATURE_REMOTE,
      HOST_FEATURE_PLUGINS,
      HOST_FEATURE_LSP,
      HOST_FEATURE_EXTERNAL_AGENTS,
      HOST_FEATURE_TASK_REVIEWER,
      HOST_FEATURE_ACP_SESSIONS,
      HOST_FEATURE_AGY_ACCOUNTS,
      HOST_FEATURE_COPILOT,
      HOST_FEATURE_MORE_AGENTS,
      HOST_FEATURE_DEEPSEEK,
      HOST_FEATURE_HERMES
    ])
    // coordinator-idle rides no spawner (final round 3): every Host serves the CLI's check --wait.
    expect(hostFeatures({ spawns: false })).toEqual([HOST_FEATURE_COORDINATOR_IDLE, HOST_FEATURE_JOURNAL, HOST_FEATURE_EVENTS, HOST_FEATURE_UNDERSTANDING, HOST_FEATURE_MCP_HTTP, HOST_FEATURE_REMOTE, HOST_FEATURE_PLUGINS, HOST_FEATURE_LSP, HOST_FEATURE_EXTERNAL_AGENTS, HOST_FEATURE_TASK_REVIEWER, HOST_FEATURE_ACP_SESSIONS, HOST_FEATURE_AGY_ACCOUNTS, HOST_FEATURE_COPILOT, HOST_FEATURE_MORE_AGENTS, HOST_FEATURE_DEEPSEEK, HOST_FEATURE_HERMES])
  })
  // S5 Task 9: the ACP agent sessions are the Host's own, started by its own process factory, so every Host has them
  it('announces acp-sessions with or without a spawner', () => {
    expect(HOST_FEATURE_ACP_SESSIONS).toBe('acp-sessions')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_ACP_SESSIONS)
  })
  // Every Host that has them starts an Antigravity account's terminal on that account's own folder
  it('announces agy-accounts with or without a spawner', () => {
    expect(HOST_FEATURE_AGY_ACCOUNTS).toBe('agy-accounts')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_AGY_ACCOUNTS)
  })
  it('announces copilot with or without a spawner', () => {
    expect(HOST_FEATURE_COPILOT).toBe('copilot')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_COPILOT)
  })
  it('announces more-agents with or without a spawner', () => {
    expect(HOST_FEATURE_MORE_AGENTS).toBe('more-agents')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_MORE_AGENTS)
  })
  it('announces deepseek with or without a spawner', () => {
    expect(HOST_FEATURE_DEEPSEEK).toBe('deepseek')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_DEEPSEEK)
  })
  it('announces hermes with or without a spawner', () => {
    expect(HOST_FEATURE_HERMES).toBe('hermes')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_HERMES)
  })
  // Release step 2: run-create takes --coordinator-agent; the app offers agents only to a Host that announces it
  it('the Host announces agent-coordinator', () => {
    expect(HOST_FEATURE_AGENT_COORDINATOR).toBe('agent-coordinator')
    // Only a Host that can start one announces it (final review M2): the others are not asked for a coordinator they cannot start
    expect(hostFeatures({ spawns: true, agentCoordinator: true })).toContain(HOST_FEATURE_AGENT_COORDINATOR)
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }, { spawns: true, agentCoordinator: false }]) expect(hostFeatures(a)).not.toContain(HOST_FEATURE_AGENT_COORDINATOR)
  })
  it('announces chat-coordinator only with chatCoordinator', () => {
    expect(HOST_FEATURE_CHAT_COORDINATOR).toBe('chat-coordinator')
    expect(hostFeatures({ spawns: true, chatCoordinator: true })).toContain(HOST_FEATURE_CHAT_COORDINATOR)
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }, { spawns: true, chatCoordinator: false }]) expect(hostFeatures(a)).not.toContain(HOST_FEATURE_CHAT_COORDINATOR)
  })
  // Remote runtime design §2.6: recovery starts workers, so only a Host that starts them recovers.
  it('announces recovery only with a spawner', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_RECOVERY)
    expect(hostFeatures({ spawns: false })).not.toContain(HOST_FEATURE_RECOVERY)
  })
  // Limits L3: the driver report comes from the driving, which exists exactly with a spawner.
  it('announces driver exactly with dispatch', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_DRIVER)
    expect(hostFeatures({ spawns: false })).not.toContain(HOST_FEATURE_DRIVER)
  })
  it('announces chat-takeover exactly with rolling', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_CHAT_TAKEOVER)
    expect(hostFeatures({ spawns: false })).not.toContain(HOST_FEATURE_CHAT_TAKEOVER)
  })

  // Plugin Phase 3 (events and notifications design N3): a Host that rolls records session events, so it takes the
  // app's session signals; one without a spawner has no rolling and announces none.
  it('announces session-signals with a spawner only', () => {
    expect(HOST_FEATURE_SESSION_SIGNALS).toBe('session-signals')
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_SESSION_SIGNALS)
    expect(hostFeatures({ spawns: false })).not.toContain(HOST_FEATURE_SESSION_SIGNALS)
  })

  // MCP HTTP §3 (Ruling 2): every Host supervises the entrance, and one without CLI paths answers its state as failed.
  it('announces mcp-http with or without a spawner, and the SDK or the workspace', () => {
    expect(HOST_FEATURE_MCP_HTTP).toBe('mcp-http')
    for (const a of [{ spawns: true, slack: true, workspace: true }, { spawns: false }]) expect(hostFeatures(a)).toContain(HOST_FEATURE_MCP_HTTP)
  })

  // Host journal P6: every Host commits, so every Host journals.
  it('announces journal with or without a spawner', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_JOURNAL)
    expect(hostFeatures({ spawns: false })).toContain(HOST_FEATURE_JOURNAL)
  })

  // Plugin runtime design P5: every Host has a plugin manager and answers the plugins commands.
  it('announces plugins with or without a spawner', () => {
    expect(HOST_FEATURE_PLUGINS).toBe('plugins')
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_PLUGINS)
    expect(hostFeatures({ spawns: false })).toContain(HOST_FEATURE_PLUGINS)
  })

  // Phase 3 Part 3: every Host runs the language servers for its app's open files and answers lsp-*
  it('announces lsp with or without a spawner', () => {
    expect(HOST_FEATURE_LSP).toBe('lsp')
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_LSP)
    expect(hostFeatures({ spawns: false })).toContain(HOST_FEATURE_LSP)
  })

  // SDK 1d: every Host commits, so every Host keeps the public event log and answers events-poll.
  it('announces events with or without a spawner', () => {
    expect(HOST_FEATURE_EVENTS).toBe('events')
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_EVENTS)
    expect(hostFeatures({ spawns: false })).toContain(HOST_FEATURE_EVENTS)
  })

  // How It Works in the Host (E1 §2): every Host commits, so every Host can record a finished Run.
  it('announces understanding with or without a spawner', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_UNDERSTANDING)
    expect(hostFeatures({ spawns: false })).toContain(HOST_FEATURE_UNDERSTANDING)
  })

  // E2 §3: a Host that cannot start sessions has none to watch, so work-units rides the spawner, as worktrees does.
  it('announces work-units only with a spawner', () => {
    expect(hostFeatures({ spawns: true })).toContain(HOST_FEATURE_WORK_UNITS)
    expect(hostFeatures({ spawns: false })).not.toContain(HOST_FEATURE_WORK_UNITS)
  })

  it('announces slack-owner only with a spawner and a loaded SDK (Slack in the Host, P1)', () => {
    expect(hostFeatures({ spawns: true, slack: true })).toContain(HOST_FEATURE_SLACK_OWNER)
    expect(hostFeatures({ spawns: true, slack: false })).not.toContain(HOST_FEATURE_SLACK_OWNER)
    expect(hostFeatures({ spawns: false, slack: true })).not.toContain(HOST_FEATURE_SLACK_OWNER)
    expect(hostFeatures({ spawns: true })).not.toContain(HOST_FEATURE_SLACK_OWNER)
  })

  it('announces workspace only when asked, with or without a spawner (agent workspace design)', () => {
    expect(hostFeatures({ spawns: false, workspace: true })).toContain(HOST_FEATURE_WORKSPACE)
    expect(hostFeatures({ spawns: true, workspace: true })).toContain(HOST_FEATURE_WORKSPACE)
    expect(hostFeatures({ spawns: true })).not.toContain(HOST_FEATURE_WORKSPACE)
    // The mirror tab's size rides the workspace: a Host with one sizes its app windows.
    expect(hostFeatures({ spawns: false, workspace: true })).toContain(HOST_FEATURE_WORKSPACE_SIZE)
    expect(hostFeatures({ spawns: true })).not.toContain(HOST_FEATURE_WORKSPACE_SIZE)
  })
})
