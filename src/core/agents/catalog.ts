// The built-in agents and what each can do, mirroring docs/universal-agents/provider-capability-baseline.json. Every
// status goes through statusFrom, so nothing is supported without a real-account record.
import { signsInInSession } from './agentAccount'
import { isTerminalPreset, type TerminalPresetKey } from './detect'
import { EVIDENCE, recordsOf, statusFrom } from './evidence'
import type { AgentCapabilities, Capability, CatalogEntry, InstallGuide, Role } from './types'
import { ROLES } from './types'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { declaredAgents, type DeclaredAgent } from './declared'

type Key = keyof AgentCapabilities | `role:${Role}`

function cap<T = boolean>(agentId: string, key: Key, implemented: boolean, value?: T, reason?: string): Capability<T> {
  // A registered custom agent has no records of its own; the generic ACP contract tests cover it like any ACP agent.
  const c = statusFrom(implemented, recordsOf(EVIDENCE, agentId, key)) as Capability<T>
  if (value !== undefined) c.value = value
  // An unsupported capability says why; an implemented one may say what its status is short of, and never once a real-account
  // record makes it supported
  if (reason && (!implemented || c.status !== 'supported')) c.reason = reason
  return c
}

/** Why an ACP agent's coordinator role (a terminal session) is unsupported: it coordinates from a chat session instead (`chatCoordinator`). */
const NO_TERMINAL_COORDINATOR = 'no terminal session: this agent coordinates from a chat session'

/** What a terminal agent's coordinator status is short of: it coordinates from a terminal session only, on contract tests. OpenCode and Antigravity have since earned real-account records, so every other terminal agent's coordinator still carries it. */
const TERMINAL_COORDINATOR = 'terminal sessions only; contract tests only'

const TERMINAL_AGENTS: readonly string[] = ['google-antigravity', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi', 'deepseek-harness', 'hermes-agent', 'opencode']

/** The terminal agents whose shell Astera hands no session of its own (Hermes, spec 2026-12-19 decision 4): its terminal
 *  cannot run `astera run create`, so it does not take the coordinator role; its chat still coordinates (`chatCoordinator`). */
const NO_SHELL_IDENTITY_AGENTS: readonly string[] = ['hermes-agent']
const NO_SHELL_IDENTITY_REASON = "Astera hands Hermes's shell no session, so its terminal cannot coordinate; its chat can"

/** The agents never offered as a reviewer: Hermes asks before no ordinary shell command, so a review cannot be held to
 *  reading (spec 2026-12-19 decision 5). */
const NO_REVIEWER_AGENTS: readonly string[] = ['hermes-agent']
const NO_REVIEWER_REASON = 'Hermes asks before no ordinary shell command, so a review cannot be held to reading'

/** The ACP agents that say what a turn used (evidence.ts). */
const USAGE_AGENTS: readonly string[] = ['opencode', 'github-copilot-cli', 'grok-build', 'qwen-code', 'pi', 'hermes-agent']

/** The agents whose chat takes no MCP server, so none of Astera's tools: pi-acp reads the list it is handed and passes Pi none of it. */
const NO_MCP_AGENTS: readonly string[] = ['pi']
const NO_MCP_REASON = 'the adapter Pi speaks ACP through hands it no MCP server'

/** The ACP agents measured to offer no `thought_level` config option. The chat draws a thought level row from the handshake for any agent that offers one, so every other ACP agent (and a custom one) is implemented and, with no real-account record, unverified. */
const NO_REASONING_AGENTS: readonly string[] = ['opencode']
const NO_REASONING_REASON = 'OpenCode 2.5.1 offered no thought_level config option (R8 real check, 2026-12-12)'

/** What Antigravity's limit auto-resume is short of: built and contract tested, but no resume through a real reset was observed. */
export const LIMIT_RESUME_PREVIEW = 'Preview: Antigravity terminal sessions; a resume through a real reset is not observed yet'

function nativeCaps(id: string, usageReported: boolean): AgentCapabilities {
  const roles = Object.fromEntries(ROLES.map(r => [r, cap(id, `role:${r}`, true)])) as Record<Role, Capability>
  return {
    roles,
    structuredChat: cap(id, 'structuredChat', true),
    terminalSession: cap(id, 'terminalSession', false),
    streaming: cap(id, 'streaming', true),
    toolCalls: cap(id, 'toolCalls', true),
    permission: cap(id, 'permission', true, 'provider-native' as const),
    resume: cap(id, 'resume', true, 'native' as const),
    fork: cap(id, 'fork', false),
    modelSelection: cap(id, 'modelSelection', true),
    modelProfiles: cap(id, 'modelProfiles', false),
    reasoningSelection: cap(id, 'reasoningSelection', false),
    configOptions: cap(id, 'configOptions', false),
    usage: usageReported ? cap(id, 'usage', true, 'reported' as const) : cap(id, 'usage', false, 'unavailable' as const),
    accountSelection: cap(id, 'accountSelection', true),
    accountRolling: cap(id, 'accountRolling', true),
    // The same shipped native feature as account rolling.
    limitResume: cap(id, 'limitResume', true),
    mcp: cap(id, 'mcp', true),
    chatCoordinator: cap<boolean>(id, 'chatCoordinator', false, undefined, 'Claude and Codex coordinate from their own sessions'),
    attachments: cap(id, 'attachments', false),
    cancel: cap(id, 'cancel', true),
    remote: cap(id, 'remote', true),
    filesystemIsolation: cap(id, 'filesystemIsolation', true, 'os-enforced' as const),
  }
}

function acpCaps(id: string): AgentCapabilities {
  return {
    roles: {
      interactive: cap(id, 'role:interactive', true),
      // A terminal agent runs `astera run create` and `astera check --run` from its own shell and so coordinates; a chat
      // agent does not take this role: it coordinates through the Astera tools handed to its chat (`chatCoordinator`).
      coordinator: NO_SHELL_IDENTITY_AGENTS.includes(id)
        ? cap<boolean>(id, 'role:coordinator', false, undefined, NO_SHELL_IDENTITY_REASON)
        : cap<boolean>(id, 'role:coordinator', TERMINAL_AGENTS.includes(id), undefined, TERMINAL_AGENTS.includes(id) ? TERMINAL_COORDINATOR : NO_TERMINAL_COORDINATOR),
      worker: cap(id, 'role:worker', true),
      reviewer: cap<boolean>(id, 'role:reviewer', !NO_REVIEWER_AGENTS.includes(id), undefined, NO_REVIEWER_AGENTS.includes(id) ? NO_REVIEWER_REASON : undefined),
    },
    structuredChat: cap(id, 'structuredChat', true),
    // Only these report their status over an official terminal channel; the other ACP agents stay chat only.
    terminalSession: cap(id, 'terminalSession', TERMINAL_AGENTS.includes(id)),
    streaming: cap(id, 'streaming', true),
    toolCalls: cap(id, 'toolCalls', true),
    permission: cap(id, 'permission', true, 'host-mediated' as const),
    resume: cap(id, 'resume', true, 'native' as const),
    fork: cap(id, 'fork', false),
    // The chat picks the model, thought level and mode from the agent's own config options (session/set_config_option); a row the agent does not offer is absent.
    modelSelection: cap(id, 'modelSelection', true),
    // A model profile (Ollama) starts OpenCode only; no other ACP agent reads one.
    modelProfiles: cap(id, 'modelProfiles', id === 'opencode'),
    reasoningSelection: cap<boolean>(id, 'reasoningSelection', !NO_REASONING_AGENTS.includes(id), undefined, NO_REASONING_AGENTS.includes(id) ? NO_REASONING_REASON : undefined),
    configOptions: cap(id, 'configOptions', true),
    // OpenCode's own reports (ACP prompt results, and its store for terminals) give usage, and what these say over ACP does; the other ACP agents report none.
    usage: USAGE_AGENTS.includes(id) ? cap(id, 'usage', true, 'reported' as const) : cap(id, 'usage', false, 'unavailable' as const),
    // The terminal agents have accounts of their own in Astera (agentAccount.ts) but for OpenCode, which needs none; the others run on their own sign-in.
    accountSelection: cap(id, 'accountSelection', signsInInSession(id)),
    accountRolling: cap(id, 'accountRolling', false),
    // Only Antigravity's terminal sessions are built to wait out a limit; with no real record it reads unverified, and the other ACP agents report no quota.
    limitResume: cap<boolean>(id, 'limitResume', id === 'google-antigravity', undefined, id === 'google-antigravity' ? LIMIT_RESUME_PREVIEW : 'the agent reports no quota'),
    // The chat's session is handed the Astera MCP server (stdio), which is what a chat coordinator works through.
    mcp: cap<boolean>(id, 'mcp', !NO_MCP_AGENTS.includes(id), undefined, NO_MCP_AGENTS.includes(id) ? NO_MCP_REASON : undefined),
    chatCoordinator: cap<boolean>(id, 'chatCoordinator', !NO_MCP_AGENTS.includes(id), undefined, NO_MCP_AGENTS.includes(id) ? NO_MCP_REASON : undefined),
    // Files go as resource_link and a pasted image as an image block only when the agent's prompt capabilities say image.
    attachments: cap(id, 'attachments', true),
    cancel: cap(id, 'cancel', true),
    remote: cap(id, 'remote', false),
    // Not enforced by Astera for an ACP agent, and never shown: unverified, not supported.
    filesystemIsolation: cap(id, 'filesystemIsolation', true, 'none' as const),
  }
}

function acp(e: Omit<CatalogEntry, 'schemaVersion' | 'kind' | 'adapterVersion' | 'source' | 'installPolicy' | 'capabilities' | 'modelProviderHints'> & { modelProviderHints?: string[] }): CatalogEntry {
  const { modelProviderHints, ...rest } = e
  return {
    ...rest,
    schemaVersion: 1,
    kind: 'acp',
    adapterVersion: '1',
    source: 'builtin',
    installPolicy: 'user-managed',
    capabilities: acpCaps(e.id),
    modelProviderHints: modelProviderHints ?? [],
  }
}

const npmInstall = (docs: string, pkg: string): InstallGuide => {
  const command = `npm install -g ${pkg}`
  return { docs, commands: { win32: command, darwin: command, linux: command } }
}

export const BUILTIN_CATALOG: readonly CatalogEntry[] = [
  {
    schemaVersion: 1, id: 'claude', name: 'Claude Code', kind: 'native', adapterVersion: '1', publisher: 'Anthropic', source: 'builtin',
    stage: 'stable', provider: 'claude', installPolicy: 'user-managed', capabilities: nativeCaps('claude', true), modelProviderHints: ['anthropic'],
  },
  {
    schemaVersion: 1, id: 'codex', name: 'Codex', kind: 'native', adapterVersion: '1', publisher: 'OpenAI', source: 'builtin',
    stage: 'stable', provider: 'codex', installPolicy: 'user-managed', capabilities: nativeCaps('codex', false), modelProviderHints: ['openai'],
  },
  acp({
    id: 'google-antigravity', name: 'Google Antigravity', publisher: 'Google', stage: 'stable', presetKey: 'antigravity',
    launch: { command: 'agy', args: ['acp'], transport: 'stdio' },
    install: { docs: 'https://antigravity.google/docs/getting-started/', commands: {
      win32: 'irm https://antigravity.google/cli/install.ps1 | iex',
      darwin: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      linux: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' } },
    upstream: { docs: 'https://antigravity.google/docs/cli/acp/', registryId: 'antigravity-acp' },
    modelProviderHints: ['google'],
  }),
  acp({
    id: 'deepseek-harness', name: 'DeepSeek Harness', publisher: 'DeepSeek', stage: 'preview', presetKey: 'deepseek-harness',
    notice: 'Developer preview (npm @deepseek-ai/dsh 0.3.0).',
    launch: { command: 'dsh', args: ['--profile', 'acp'], transport: 'stdio' },
    install: npmInstall('https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md', '@deepseek-ai/dsh'),
    upstream: { docs: 'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md' },
    modelProviderHints: ['deepseek'],
  }),
  acp({
    id: 'hermes-agent', name: 'Hermes Agent', publisher: 'Nous Research', stage: 'stable', presetKey: 'hermes',
    launch: { command: 'hermes', args: ['acp'], transport: 'stdio' },
    // As Hermes's own README gives them (1.0.7)
    install: { docs: 'https://hermes-agent.nousresearch.com/docs/getting-started/installation', commands: {
      win32: 'iex (irm https://hermes-agent.nousresearch.com/install.ps1)',
      darwin: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
      linux: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash' } },
    upstream: { docs: 'https://hermes-agent.nousresearch.com/docs/' },
    modelProviderHints: ['nousresearch'],
  }),
  acp({
    id: 'opencode', name: 'OpenCode', publisher: 'SST', stage: 'stable', presetKey: 'opencode',
    launch: { command: 'opencode', args: ['acp'], transport: 'stdio' },
    install: { docs: 'https://opencode.ai/docs', commands: {
      win32: 'npm install -g @opencode/cli',
      darwin: 'curl -fsSL https://opencode.ai/v2/install | bash',
      linux: 'curl -fsSL https://opencode.ai/v2/install | bash' } },
    upstream: { docs: 'https://opencode.ai/docs/cli/acp/', registryId: 'opencode' },
    modelProviderHints: ['ollama'],
  }),
  acp({
    id: 'gemini-cli', name: 'Gemini CLI', publisher: 'Google', stage: 'legacy', presetKey: 'gemini',
    notice: 'Personal Google sign-in for Gemini CLI stopped on 2026-06-18; Antigravity CLI is the successor.',
    launch: { command: 'gemini', args: ['--acp'], transport: 'stdio' },
    install: npmInstall('https://github.com/google-gemini/gemini-cli', '@google/gemini-cli'),
    upstream: { docs: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md', registryId: 'gemini' },
    modelProviderHints: ['google'],
  }),
  acp({
    id: 'github-copilot-cli', name: 'GitHub Copilot CLI', publisher: 'GitHub', stage: 'preview', presetKey: 'copilot',
    notice: 'ACP is in public preview.',
    launch: { command: 'copilot', args: ['--acp'], transport: 'stdio' },
    install: npmInstall('https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli', '@github/copilot'),
    upstream: { docs: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server', registryId: 'github-copilot-cli' },
  }),
  acp({
    id: 'grok-build', name: 'Grok Build', publisher: 'xAI', stage: 'stable', presetKey: 'grok',
    launch: { command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], transport: 'stdio' },
    install: { docs: 'https://x.ai/cli', commands: {
      win32: 'irm https://x.ai/cli/install.ps1 | iex',
      darwin: 'curl -fsSL https://x.ai/cli/install.sh | bash',
      linux: 'curl -fsSL https://x.ai/cli/install.sh | bash' } },
    upstream: { docs: 'https://docs.grok.com/overview', registryId: 'grok-build' },
    modelProviderHints: ['xai'],
  }),
  acp({
    id: 'kimi-code', name: 'Kimi Code', publisher: 'Moonshot AI', stage: 'stable', presetKey: 'kimi',
    launch: { command: 'kimi', args: ['acp'], transport: 'stdio' },
    install: { docs: 'https://moonshotai.github.io/kimi-code/', commands: {
      win32: 'irm https://code.kimi.ai/kimi-code/install.ps1 | iex',
      darwin: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash',
      linux: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash' } },
    upstream: { docs: 'https://moonshotai.github.io/kimi-code/', registryId: 'kimi-code' },
    modelProviderHints: ['moonshotai'],
  }),
  acp({
    id: 'qwen-code', name: 'Qwen Code', publisher: 'Alibaba', stage: 'stable', presetKey: 'qwen',
    launch: { command: 'qwen', args: ['--acp'], transport: 'stdio' },
    install: npmInstall('https://qwenlm.github.io/qwen-code-docs/en/users/overview', '@qwen-code/qwen-code@latest'),
    upstream: { docs: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview', registryId: 'qwen-code' },
    modelProviderHints: ['alibaba'],
  }),
  acp({
    id: 'pi', name: 'Pi', publisher: 'Earendil Works', stage: 'stable', presetKey: 'pi',
    launch: { command: 'pi', args: ['acp'], transport: 'stdio' },
    install: { docs: 'https://pi.dev', commands: {
      win32: 'irm https://pi.dev/install.ps1 | iex',
      darwin: 'curl -fsSL https://pi.dev/install.sh | sh',
      linux: 'curl -fsSL https://pi.dev/install.sh | sh' } },
    upstream: { docs: 'https://github.com/svkozak/pi-acp', registryId: 'pi-acp' },
  }),
]

/** The catalog-shaped entry of a registered agent that matches no preset (`custom.<ext id>`); takes the ext id or the catalogIdOf result. */
export function customEntry(agentId: string, name: string): CatalogEntry {
  const id = agentId.startsWith('custom.') ? agentId : `custom.${agentId}`
  return {
    schemaVersion: 1, id, name, kind: 'acp', adapterVersion: '1', publisher: 'custom', source: 'custom', stage: 'preview',
    installPolicy: 'user-managed', capabilities: acpCaps(id), modelProviderHints: [],
  }
}

export function catalogEntry(id: string): CatalogEntry | undefined {
  return BUILTIN_CATALOG.find(e => e.id === id)
}

/** Why a declared agent's usage, rolling, History store and model profiles are not offered (provider plugin SDK §7). */
const DECLARED = 'declared by a plugin'
/** Why a registration's row takes no role when the plugin that declared its agent is gone. */
export const ORPHAN_NOTICE = 'the plugin that adds it is not installed'

/** A declared agent's (or an orphan's, with neither side) capabilities: what a side gives, each unverified with no record,
 *  the roles the plugin claims narrowed by its sides (spec §7 table). `asleep`: every role refused with that reason. */
function declaredCaps(id: string, d: Pick<DeclaredAgent, 'roles' | 'acp' | 'terminal' | 'account'> | null, asleep?: string): AgentCapabilities {
  const chat = d?.acp !== undefined
  const term = d?.terminal !== undefined
  const claims = (r: Role): boolean => d?.roles.includes(r) === true
  const role = (r: Role, side: boolean, short: string): Capability =>
    asleep !== undefined ? cap<boolean>(id, `role:${r}`, false, undefined, asleep) : cap<boolean>(id, `role:${r}`, claims(r) && side, undefined, !claims(r) ? 'the plugin does not claim this role' : short)
  const off = (k: Key): Capability => cap<boolean>(id, k, false, undefined, DECLARED)
  return {
    roles: {
      interactive: role('interactive', chat || term, 'it declares no side'),
      worker: role('worker', chat, 'only a chat side works a Task'),
      reviewer: role('reviewer', chat, 'only a chat side is held to reading'),
      // From a terminal only when Astera sees it working and waiting; a chat coordinates through `chatCoordinator`
      coordinator: role('coordinator', term && d?.terminal?.status === 'osc7501', term ? 'its terminal reports no status (OSC 7501)' : NO_TERMINAL_COORDINATOR),
    },
    structuredChat: cap(id, 'structuredChat', chat),
    terminalSession: cap(id, 'terminalSession', term),
    streaming: cap(id, 'streaming', chat),
    toolCalls: cap(id, 'toolCalls', chat),
    permission: cap(id, 'permission', chat, 'host-mediated' as const),
    resume: cap(id, 'resume', chat || d?.terminal?.resume !== undefined, 'native' as const),
    fork: cap(id, 'fork', false),
    modelSelection: cap(id, 'modelSelection', chat),
    modelProfiles: off('modelProfiles'),
    reasoningSelection: cap(id, 'reasoningSelection', chat),
    configOptions: cap(id, 'configOptions', chat),
    usage: cap(id, 'usage', false, 'unavailable' as const, DECLARED),
    accountSelection: cap(id, 'accountSelection', d?.account !== undefined),
    accountRolling: off('accountRolling'),
    limitResume: off('limitResume'),
    mcp: cap(id, 'mcp', chat),
    chatCoordinator: asleep !== undefined ? cap<boolean>(id, 'chatCoordinator', false, undefined, asleep) : cap(id, 'chatCoordinator', chat && claims('coordinator')),
    attachments: cap(id, 'attachments', chat),
    cancel: cap(id, 'cancel', chat),
    remote: cap(id, 'remote', false),
    filesystemIsolation: cap(id, 'filesystemIsolation', true, 'none' as const),
  }
}

/** The row of an agent a plugin declares: keyed by `<plugin>:<id>`, every capability it has unverified; one asleep takes no
 *  role and says why (its notice). */
export function declaredEntry(a: DeclaredAgent): CatalogEntry {
  const asleep = a.dormant?.reason
  const i = a.install
  const install: InstallGuide | undefined = i !== undefined && (i.docs !== undefined || i.command !== undefined) ? { docs: i.docs ?? '', commands: { ...i.command } } : undefined
  return {
    schemaVersion: 1, id: a.key, name: a.name, kind: 'plugin', adapterVersion: '1', publisher: a.publisher, source: 'plugin', stage: 'preview',
    ...(asleep !== undefined ? { notice: asleep } : {}),
    ...(install !== undefined ? { install } : {}),
    installPolicy: 'user-managed', capabilities: declaredCaps(a.key, a, asleep), modelProviderHints: [],
  }
}

/** The row of a registration whose declared agent the list does not hold: no role, and `notice` says why. */
export function orphanEntry(key: string, name: string, notice: string = ORPHAN_NOTICE): CatalogEntry {
  return {
    schemaVersion: 1, id: key, name, kind: 'plugin', adapterVersion: '1', publisher: 'plugin', source: 'plugin', stage: 'preview', notice,
    installPolicy: 'user-managed', capabilities: declaredCaps(key, null, notice), modelProviderHints: [],
  }
}

/** The entry an id names: a built-in agent's, else a declared agent's in this process's list (core/agents/declared.ts). */
export function agentEntry(id: string): CatalogEntry | undefined {
  const builtIn = catalogEntry(id)
  if (builtIn !== undefined) return builtIn
  const d = declaredAgents().agents.find((a) => a.key === id)
  return d !== undefined ? declaredEntry(d) : undefined
}

/** The preset of a catalog id whose agent opens as a terminal session; null for any other agent. */
export function terminalPresetOf(catalogId: string): TerminalPresetKey | null {
  const key = catalogEntry(catalogId)?.presetKey
  return isTerminalPreset(key) ? key : null
}

/** The install page of an entry and the command for this platform; the page alone where the platform has no command, nothing for an entry without a guide. */
export function installGuideFor(entry: CatalogEntry, platform: string): { docs: string; command?: string } | undefined {
  const g = entry.install
  if (!g) return undefined
  const command = (g.commands as Partial<Record<string, string>>)[platform]
  return command ? { docs: g.docs, command } : { docs: g.docs }
}

const CATALOG_ID_OF_PRESET: Readonly<Record<string, string>> = Object.fromEntries(
  BUILTIN_CATALOG.flatMap(e => (e.presetKey ? [[e.presetKey, e.id]] : []))
)

/** The catalog id of a registered agent: its preset's entry, else `custom.<ext id>`. */
export function catalogIdOf(r: Pick<ExternalReviewer, 'id' | 'command' | 'args' | 'preset' | 'plugin'>): string {
  // A declared agent's row is its key (core/agents/declared.ts)
  if (r.plugin !== undefined) return r.plugin
  const key = presetOf(r)
  return (key !== null ? CATALOG_ID_OF_PRESET[key] : undefined) ?? `custom.${r.id}`
}
