// The two lists of variables Astera clears from a child's environment. Pure (no node: import), so the renderer can read the
// reserved names through registrationEnv; cliEnv.ts re-exports them for the existing importers.
/** Every environment variable this app plants into a spawned session. spawn clears all of them before
 *  deciding which to plant, so an inherited value can never pass through — see the comment at that
 *  call. **A new ASTERA_* injected into a session belongs in this list**; leaving it out reintroduces
 *  the leak for that one variable, and the absence of it is invisible until two app instances are
 *  running.
 *
 *  PATH is not here: it is the shell's, not ours, and spawn only prepends to it. An inherited shuttle
 *  directory can therefore still leave `astera` resolvable in a session this app did not start, but
 *  with ASTERA_CLI cleared the stub's tool check reads that as "not an app-spawned session" and says
 *  so, which is the diagnosis it expects.
 *
 *  `ASTERA_INFO` was on this list until the loopback server was removed (host control plane design
 *  §7). Nothing plants it and nothing reads it any more, so it is gone from here too rather than
 *  left as a clear-only entry — this list means "what we plant", and an entry that lies about that
 *  is how the list stops being read. */
export const MANAGED_ENV_KEYS = [
  'ASTERA_STATUSLINE_OUT',
  'ASTERA_STATUSLINE_ORIGINAL',
  'ASTERA_HOOK_OUT',
  'ASTERA_CLI',
  'ASTERA_PROFILE_DIR',
  'ASTERA_SKILLS',
  'ASTERA_SESSION',
  // A session's own workload token and the grant of shared MCP servers it opens (Agent Control Plane release 2; sandbox
  // design §7): never handed on to another session
  'ASTERA_GATEWAY_TOKEN',
  'ASTERA_GATEWAY_GRANT',
  // Where the Host's loopback endpoint is, for a session whose sandbox cannot open the Host's pipe (sandbox design §6)
  'ASTERA_LOOPBACK',
  // An agent terminal session's status file (S5b), which its agy capture or OpenCode plugin writes. Only this one: the
  // agents' own variables that session sets (AGY_CLI_OSC7501, OPENCODE_CONFIG_DIR, OPENCODE_PERMISSION) are a person's
  // to set too, and every other session keeps what it inherits of them (S5b ruling R4)
  'ASTERA_AGENT_STATUS_OUT',
  // Where, on Windows, an agy session's statusLine finds its capture script and the node that runs it (S5b Task 11 fix B):
  // Astera's own as the status file is, so no session inherits them
  'ASTERA_AGY_CAPTURE',
  'ASTERA_AGY_NODE_DIR',
  // That a shell is an agent's to which Astera hands no session (Hermes, spec 2026-12-19 decision 7): the CLI and the Host
  // refuse what only a person may run, as they do in a session's
  'ASTERA_AGENT_SHELL'
] as const

/** The mark of an agent's shell that carries no Astera session (MANAGED_ENV_KEYS above). */
export const AGENT_SHELL_ENV = 'ASTERA_AGENT_SHELL'

/**
 * What a Claude Code session sets to describe *itself*, cleared for the same reason as the list above
 * and with a worse symptom.
 *
 * Launch Astera from a terminal that is inside a Claude Code session — `npm run dev` from one, which
 * is exactly how this app gets developed — and the app inherits these. Every session it then spawns
 * is told it is a child of that session, and Claude Code answers by **writing no transcript at all**:
 * `⚠ Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker`, one line on the terminal
 * and nothing else. The conversation view reads a Claude session through that transcript, so it stays
 * empty forever, for a session answering perfectly well an inch away. Measured 2026-09-12: a session
 * spawned that way reported a transcript path for a file that was never created.
 *
 * Only what names the parent's session. `CLAUDE_CODE_GIT_BASH_PATH` and `CLAUDE_CODE_MAX_OUTPUT_TOKENS`
 * are settings a person chose and are left exactly as they are — the one just below is read back a few
 * lines down on purpose.
 *
 * hostSpawnPlan (core/host/spawn.ts) strips the same list when the app starts the Host, so a worker
 * the Host spawns keeps the same CLAUDE_CODE_ settings as one the app spawns.
 */
export const INHERITED_AGENT_ENV_KEYS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_BRIDGE_SESSION_ID',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_PID',
  'CLAUDE_EFFORT'
] as const
