import {
  HOST_FEATURE_AGY_ACCOUNTS,
  HOST_FEATURE_COPILOT,
  HOST_FEATURE_MORE_AGENTS,
  HOST_FEATURE_DEEPSEEK,
  HOST_FEATURE_HERMES,
  HOST_FEATURE_BLOCKS,
  HOST_FEATURE_CHAT_TAKEOVER,
  HOST_FEATURE_COORDINATOR_IDLE,
  HOST_FEATURE_DISPATCH,
  HOST_FEATURE_DRIVER,
  HOST_FEATURE_EVENTS,
  HOST_FEATURE_EXTERNAL_AGENTS,
  HOST_FEATURE_JOURNAL,
  HOST_FEATURE_LSP,
  HOST_FEATURE_MCP_HTTP,
  HOST_FEATURE_RECOVERY,
  HOST_FEATURE_SESSION_SIGNALS,
  HOST_FEATURE_REMOTE,
  HOST_FEATURE_PLUGINS,
  HOST_FEATURE_ROLLING,
  HOST_FEATURE_ROLL_JOURNAL,
  HOST_FEATURE_SLACK_OWNER,
  HOST_FEATURE_SPAWN,
  HOST_FEATURE_TASK_REVIEWER,
  HOST_FEATURE_ACP_SESSIONS,
  HOST_FEATURE_AGENT_COORDINATOR,
  HOST_FEATURE_CHAT_COORDINATOR,
  HOST_FEATURE_UNDERSTANDING,
  HOST_FEATURE_WORKSPACE,
  HOST_FEATURE_WORKSPACE_SIZE,
  HOST_FEATURE_WORK_UNITS,
  HOST_FEATURE_WORKTREES
} from '../core/host/protocol'

/** R5, R7 (S3, S4) and R17 (S6): a Host that starts sessions also owns worktrees.json, drives Jobs and
 *  rolls its sessions. One fact, one list. `blocks` (S6 D4) is the rolling's block registry, so it
 *  rides the same fact, and so does `roll-journal` (S6 limits D5), the journal of the rolls no app saw,
 *  and so does `chat-takeover`, the rolling of an app's chat sessions once that app is gone,
 *  and so does `work-units` (E2 §3): a Host that cannot start sessions has none to watch.
 *  `slack-owner` (Slack in the Host, P1) rides the same fact and one more: the Slack SDK loaded
 *  (`slack`, absent means false), since a Host that could not load it cannot hold a socket or post.
 *  `driver` (limits L3) rides it too: the driving that computes the report exists exactly then. So does
 *  `recovery` (remote runtime design §2.6): recovering a lost worker is starting one. */
export function hostFeatures(a: { spawns: boolean; slack?: boolean; workspace?: boolean; agentCoordinator?: boolean; chatCoordinator?: boolean }): string[] {
  const spawning = a.spawns ? [HOST_FEATURE_SPAWN, HOST_FEATURE_WORKTREES, HOST_FEATURE_DISPATCH, HOST_FEATURE_DRIVER, HOST_FEATURE_ROLLING, HOST_FEATURE_BLOCKS, HOST_FEATURE_ROLL_JOURNAL, HOST_FEATURE_CHAT_TAKEOVER, HOST_FEATURE_WORK_UNITS, HOST_FEATURE_RECOVERY, HOST_FEATURE_SESSION_SIGNALS] : []
  if (a.spawns && a.slack === true) spawning.push(HOST_FEATURE_SLACK_OWNER)
  // `coordinator-idle` (final round 3) does not ride that fact: every Host serves the CLI's
  // `check --wait`, spawner or not, and it is exactly the Host an app drives in front of that is asked.
  // `journal` (Host journal P6) rides no spawner either: every Host commits. `understanding` (E1 §2) the
  // same: a finished Run is seen at a commit. `events` (SDK 1d) the same: the public event log is fed by every commit.
  // `workspace` rides no spawner: the Host answers `app js` from any session, and index.ts asks for it
  // on every platform the workspace runs on (workspaceSupported: win32, linux, darwin). `mcp-http` (MCP HTTP §3)
  // rides nothing: every Host supervises the entrance, and one without the CLI paths reports it failed. `plugins`
  // (plugin runtime design P5) rides nothing either: every Host keeps its profile's plugins, and `lsp` (Phase 3 Part 3)
  // the same: every Host runs its app's language servers.
  // `session-signals` (plugin Phase 3) rides the spawner: the session events come from the rolling's hook tap and chains.
  return [
    ...spawning,
    HOST_FEATURE_COORDINATOR_IDLE,
    HOST_FEATURE_JOURNAL,
    HOST_FEATURE_EVENTS,
    HOST_FEATURE_UNDERSTANDING,
    HOST_FEATURE_MCP_HTTP,
    HOST_FEATURE_REMOTE,
    HOST_FEATURE_PLUGINS,
    HOST_FEATURE_LSP,
    // Every Host's command layer takes an external agent (Phase 5 A1), like the language servers every Host runs
    HOST_FEATURE_EXTERNAL_AGENTS,
    // Every Host's task-create takes a Task's own reviewer (universal agents Task 18), as it takes an external agent
    HOST_FEATURE_TASK_REVIEWER,
    // Every Host holds ACP agent sessions (S5 Task 9): its own process factory starts them, with or without a spawner
    HOST_FEATURE_ACP_SESSIONS,
    // Every Host starts an Antigravity account's terminal on that account's folder
    HOST_FEATURE_AGY_ACCOUNTS,
    // Every Host opens a Copilot as a terminal session, on its account's own sign-in
    HOST_FEATURE_COPILOT,
    // Every Host opens Grok Build, Kimi Code, Qwen Code and Pi
    HOST_FEATURE_MORE_AGENTS,
    // Every Host starts DeepSeek in the permission mode Astera chose, and opens it in dsh-tui where that is installed
    HOST_FEATURE_DEEPSEEK,
    // Every Host opens Hermes in its TUI and hands its shell only the mark of an agent's
    HOST_FEATURE_HERMES,
    // Only a Host that can start an agent coordinator (agent terminals and a specs folder, as orchDeps asks) takes one (release step 2)
    ...(a.agentCoordinator === true ? [HOST_FEATURE_AGENT_COORDINATOR] : []),
    // Only a Host that can start a chat coordinator (a spawner: the chat's tools come through the `astera mcp serve` stdio shuttle, which reaches this Host's connection) takes one
    ...(a.chatCoordinator === true ? [HOST_FEATURE_CHAT_COORDINATOR] : []),
    ...(a.workspace === true ? [HOST_FEATURE_WORKSPACE, HOST_FEATURE_WORKSPACE_SIZE] : [])
  ]
}
