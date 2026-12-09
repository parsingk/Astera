// The built-in agents and what each can do, mirroring docs/universal-agents/provider-capability-baseline.json. Every
// status goes through statusFrom, so nothing is supported without a real-account record.
import { ACP_CONTRACT, EVIDENCE, statusFrom } from './evidence'
import type { AgentCapabilities, Capability, CatalogEntry, Role } from './types'
import { ROLES } from './types'
import { presetOf, type ExternalReviewer } from '../settings/externalReviewers'

type Key = keyof AgentCapabilities | `role:${Role}`

function cap<T = boolean>(agentId: string, key: Key, implemented: boolean, value?: T, reason?: string): Capability<T> {
  const own = EVIDENCE.filter(r => r.agentId === agentId && r.capability === key).map(r => r.evidence)
  // A registered custom agent has no records of its own; the generic ACP contract tests cover it like any ACP agent.
  const records = agentId.startsWith('custom.') ? ACP_CONTRACT.filter(r => r.capability === key).map(r => r.evidence) : own
  const c = statusFrom(implemented, records) as Capability<T>
  if (value !== undefined) c.value = value
  if (!implemented && reason) c.reason = reason
  return c
}

const NO_COORDINATOR = 'external agents are kept out of coordinator Jobs; no Astera tools handed to an ACP agent (mcpServers: [])'

function nativeCaps(id: string, usageReported: boolean): AgentCapabilities {
  const roles = Object.fromEntries(ROLES.map(r => [r, cap(id, `role:${r}`, true)])) as Record<Role, Capability>
  return {
    roles,
    structuredChat: cap(id, 'structuredChat', true),
    streaming: cap(id, 'streaming', true),
    toolCalls: cap(id, 'toolCalls', true),
    permission: cap(id, 'permission', true, 'provider-native' as const),
    resume: cap(id, 'resume', true, 'native' as const),
    fork: cap(id, 'fork', false),
    modelSelection: cap(id, 'modelSelection', true),
    reasoningSelection: cap(id, 'reasoningSelection', false),
    configOptions: cap(id, 'configOptions', false),
    usage: usageReported ? cap(id, 'usage', true, 'reported' as const) : cap(id, 'usage', false, 'unavailable' as const),
    accountSelection: cap(id, 'accountSelection', true),
    accountRolling: cap(id, 'accountRolling', true),
    mcp: cap(id, 'mcp', true),
    attachments: cap(id, 'attachments', false),
    cancel: cap(id, 'cancel', true),
    remote: cap(id, 'remote', false),
    filesystemIsolation: cap(id, 'filesystemIsolation', true, 'os-enforced' as const),
  }
}

function acpCaps(id: string, interactiveReason: string): AgentCapabilities {
  return {
    roles: {
      interactive: cap<boolean>(id, 'role:interactive', false, undefined, interactiveReason),
      coordinator: cap<boolean>(id, 'role:coordinator', false, undefined, NO_COORDINATOR),
      worker: cap(id, 'role:worker', true),
      reviewer: cap(id, 'role:reviewer', true),
    },
    structuredChat: cap(id, 'structuredChat', false),
    streaming: cap(id, 'streaming', true),
    toolCalls: cap(id, 'toolCalls', true),
    permission: cap(id, 'permission', true, 'host-mediated' as const),
    resume: cap(id, 'resume', false, 'none' as const),
    fork: cap(id, 'fork', false),
    modelSelection: cap(id, 'modelSelection', false),
    reasoningSelection: cap(id, 'reasoningSelection', false),
    configOptions: cap(id, 'configOptions', false),
    usage: cap(id, 'usage', false, 'unavailable' as const),
    accountSelection: cap(id, 'accountSelection', false),
    accountRolling: cap(id, 'accountRolling', false),
    mcp: cap(id, 'mcp', false),
    attachments: cap(id, 'attachments', false),
    cancel: cap(id, 'cancel', true),
    remote: cap(id, 'remote', false),
    // Not enforced by Astera for an ACP agent, and never shown: unverified, not supported.
    filesystemIsolation: cap(id, 'filesystemIsolation', true, 'none' as const),
  }
}

function acp(e: Omit<CatalogEntry, 'schemaVersion' | 'kind' | 'adapterVersion' | 'source' | 'installPolicy' | 'capabilities' | 'modelProviderHints'> & { interactiveReason: string; modelProviderHints?: string[] }): CatalogEntry {
  const { interactiveReason, modelProviderHints, ...rest } = e
  return {
    ...rest,
    schemaVersion: 1,
    kind: 'acp',
    adapterVersion: '1',
    source: 'builtin',
    installPolicy: 'user-managed',
    capabilities: acpCaps(e.id, interactiveReason),
    modelProviderHints: modelProviderHints ?? [],
  }
}

const NO_SESSION = 'no ACP conversation session in Astera yet'
const NO_PRESET = 'no preset and no ACP conversation session'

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
    upstream: { docs: 'https://antigravity.google/docs/cli/acp/', registryId: 'antigravity-acp' },
    interactiveReason: NO_PRESET, modelProviderHints: ['google'],
  }),
  acp({
    id: 'deepseek-harness', name: 'DeepSeek Harness', publisher: 'DeepSeek', stage: 'preview', presetKey: 'deepseek-harness',
    notice: 'Developer preview (npm @deepseek-ai/dsh 0.2.2-rc.5).',
    launch: { command: 'dsh', args: ['--profile', 'acp'], transport: 'stdio' },
    upstream: { docs: 'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md' },
    interactiveReason: NO_PRESET, modelProviderHints: ['deepseek'],
  }),
  acp({
    id: 'opencode', name: 'OpenCode', publisher: 'SST', stage: 'stable', presetKey: 'opencode',
    launch: { command: 'opencode', args: ['acp'], transport: 'stdio' },
    upstream: { docs: 'https://opencode.ai/docs/cli/acp/', registryId: 'opencode' },
    interactiveReason: NO_SESSION,
  }),
  acp({
    id: 'gemini-cli', name: 'Gemini CLI', publisher: 'Google', stage: 'legacy', presetKey: 'gemini',
    notice: 'Personal Google sign-in for Gemini CLI stopped on 2026-06-18; Antigravity CLI is the successor.',
    launch: { command: 'gemini', args: ['--acp'], transport: 'stdio' },
    upstream: { docs: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md', registryId: 'gemini' },
    interactiveReason: 'no ACP conversation session', modelProviderHints: ['google'],
  }),
  acp({
    id: 'github-copilot-cli', name: 'GitHub Copilot CLI', publisher: 'GitHub', stage: 'preview', presetKey: 'copilot',
    notice: 'ACP is in public preview.',
    launch: { command: 'copilot', args: ['--acp'], transport: 'stdio' },
    upstream: { docs: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server', registryId: 'github-copilot-cli' },
    interactiveReason: 'no ACP conversation session',
  }),
]

const CUSTOM_REASON = 'registered by the person; no preset and no ACP conversation session'

/** The catalog-shaped entry of a registered agent that matches no preset (`custom.<ext id>`); takes the ext id or the catalogIdOf result. */
export function customEntry(agentId: string, name: string): CatalogEntry {
  const id = agentId.startsWith('custom.') ? agentId : `custom.${agentId}`
  return {
    schemaVersion: 1, id, name, kind: 'acp', adapterVersion: '1', publisher: 'custom', source: 'custom', stage: 'preview',
    installPolicy: 'user-managed', capabilities: acpCaps(id, CUSTOM_REASON), modelProviderHints: [],
  }
}

export function catalogEntry(id: string): CatalogEntry | undefined {
  return BUILTIN_CATALOG.find(e => e.id === id)
}

const CATALOG_ID_OF_PRESET: Readonly<Record<string, string>> = Object.fromEntries(
  BUILTIN_CATALOG.flatMap(e => (e.presetKey ? [[e.presetKey, e.id]] : []))
)

/** The catalog id of a registered agent: its preset's entry, else `custom.<ext id>`. */
export function catalogIdOf(r: Pick<ExternalReviewer, 'id' | 'command' | 'args' | 'preset'>): string {
  const key = presetOf(r)
  return (key !== null ? CATALOG_ID_OF_PRESET[key] : undefined) ?? `custom.${r.id}`
}
