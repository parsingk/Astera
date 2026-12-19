// The one contract every agent is described by, native or ACP (universal agents spec §3.1). A status is never typed in by
// hand: it comes from evidence records (evidence.ts), so an unknown is shown as unverified, never as supported or 0.
import type { Provider } from '../providers/meta'
import type { PresetKey } from '../settings/externalReviewers'

export type AgentKind = 'native' | 'acp' | 'structured-cli' | 'pty' | 'plugin'
export type Availability = 'supported' | 'limited' | 'unsupported' | 'unverified'
export type Role = 'interactive' | 'coordinator' | 'worker' | 'reviewer'
export const ROLES: readonly Role[] = ['interactive', 'coordinator', 'worker', 'reviewer']
export type ResumeKind = 'native' | 'checkpoint-restart' | 'none'
export type UsageKind = 'reported' | 'estimated' | 'unavailable'

/** One piece of proof: a contract test, or a run with a real account and a real CLI. */
export interface Evidence {
  kind: 'contract' | 'real-account'
  ref: string
  date: string
  version?: string
  platform?: NodeJS.Platform
  note?: string
}

export interface Capability<T = boolean> {
  status: Availability
  value?: T
  reason?: string
  evidence?: Evidence[]
}

export interface AgentCapabilities {
  roles: Record<Role, Capability>
  structuredChat: Capability
  /** The agent opens as a terminal session the Host owns (agent-terminals), not as an ACP chat. */
  terminalSession: Capability
  streaming: Capability
  toolCalls: Capability
  permission: Capability<'host-mediated' | 'provider-native' | 'none'>
  resume: Capability<ResumeKind>
  fork: Capability
  modelSelection: Capability
  /** A model profile (an Ollama endpoint and model) the agent can be started on: OpenCode only. */
  modelProfiles: Capability
  reasoningSelection: Capability
  configOptions: Capability
  usage: Capability<UsageKind>
  accountSelection: Capability
  accountRolling: Capability
  /** The agent waits out a usage limit and goes on by itself when it resets (the limit-resume choice). */
  limitResume: Capability
  mcp: Capability
  /** The agent coordinates a Run from a chat session, through the Astera tools handed to it. */
  chatCoordinator: Capability
  attachments: Capability<string[]>
  cancel: Capability
  remote: Capability
  filesystemIsolation: Capability<'os-enforced' | 'host-mediated' | 'none'>
}

export interface AgentDescriptor {
  id: string
  name: string
  kind: AgentKind
  adapterVersion: string
  publisher: string
  /** `plugin`: an agent an installed plugin declares (provider plugin SDK), or a registration of one whose plugin is gone. */
  source: 'builtin' | 'official-registry' | 'verified-plugin' | 'custom' | 'plugin'
}

export type InstallPlatform = 'win32' | 'darwin' | 'linux'
/** The official install page of an agent and the command each platform runs; shown and copied, never run by Astera. */
export interface InstallGuide { docs: string; commands: Partial<Record<InstallPlatform, string>> }

export interface CatalogEntry extends AgentDescriptor {
  schemaVersion: 1
  stage: 'stable' | 'preview' | 'legacy'
  notice?: string
  upstream?: { docs?: string; registryId?: string }
  launch?: { command: string; args: string[]; transport: 'stdio' }
  /** Where to install an ACP agent; native agents keep the app installer and carry none. */
  install?: InstallGuide
  provider?: Provider
  presetKey?: PresetKey
  installPolicy: 'user-managed' | 'explicit-user-approval'
  capabilities: AgentCapabilities
  modelProviderHints: string[]
}
