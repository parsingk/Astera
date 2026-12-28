// The one place a session's shared capabilities are worked out, as it starts (Agent Control Plane release 1 design
// §4.5): the Implicit Agent seam. Every Astera-started Claude or Codex process gets the profile's enabled MCP servers as
// spawn-time flags, never written into the account's own config (D2). A stdio server reaches the session through the
// Host's MCP Gateway (release 2 Gateway design §4.2): the session gets its URL and a reference to its own Gateway token,
// and none of the server's values. A remote server is given directly, as in release 1, so its per-account login keeps
// working (G7). An empty registry adds nothing, so a profile that shares nothing starts exactly as it did (AC-09.1). A
// server that cannot be passed is skipped with its reason; nothing here throws into the spawn path. A Claude process also
// gets the enabled shared Claude Code plugins as `--plugin-dir` (claudePlugins/spawnArgs.ts), on the same terms.
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { extensionPaths } from '../profile/paths'
import { providerOf, type Provider } from '../providers/meta'
import { writeThroughTmp } from '../accounts/fileQueue'
import { LAUNCH_FORBIDDEN } from '../sessions/commands'
import { ownMcpNames } from './discover'
import { readExtensionRegistry } from './registry'
import { claudePluginArgs, type ClaudePluginSkip } from './claudePlugins/spawnArgs'
import { stampClaudePluginUse } from './claudePlugins/operations'
import { findProfile, readAgentProfiles } from '../agentProfiles/store'
import type { ProfilePermission } from '../agentProfiles/types'
import type { Account } from '../types'
import type { McpExtension, SkipReason } from './types'

export type PolicyMode = 'compatibility' | 'observe' | 'enforce'

/** Who a session runs as, for the Control Plane: the implicit form is derived from the account alone; the explicit one
 *  is the agent profile it was started from (Agent Profiles design §5), whose exclusions and permission it keeps. */
export type ResolvedAgentContext =
  | { kind: 'implicit'; accounts: string[]; policyMode: PolicyMode; executionMode: 'managed' }
  | {
      kind: 'explicit'
      id: string
      displayName: string
      accounts: string[]
      mcpExclude: string[]
      permission: ProfilePermission
      policyMode: PolicyMode
      executionMode: 'managed'
    }

export type { SkipReason }

export interface SessionCapabilities {
  context: ResolvedAgentContext
  /** Arguments to add to the provider's command line. */
  args: string[]
  /** Variables to add to the provider process's environment. */
  env: Record<string, string>
  /** The servers the session gets. */
  given: string[]
  /** The ids of the stdio servers it gets through the Gateway; `gatewayTokenEnv` makes each spawn's token for them. */
  gatewayGrant: string[]
  skipped: { name: string; reason: SkipReason }[]
  /** The shared Claude Code plugins (Claude plugin sharing design §5.5): the plugins given by name, and those left out
   *  with their reason, apart from `skipped`, which is read by server name. Absent when there is neither, which is
   *  always so for Codex and for a profile that shares no plugin, so such a session resolves exactly as before. */
  plugins?: { given: string[]; skipped: { name: string; reason: ClaudePluginSkip }[] }
}

/** TOML literal string: no escapes inside, so a value holding `'` cannot be one. */
const literal = (v: string): string => `'${v}'`
const BARE_KEY = /^[A-Za-z0-9_-]+$/

/** Why a session of `provider` is never given `server`, by the server alone: not shared with that CLI, a transport Codex
 *  does not speak (SSE), or, for Codex, a name it cannot read as a TOML key or an address or tool list it cannot take as
 *  a literal (on Windows through cmd.exe). Null when nothing about the server keeps it out; the account's own servers and
 *  the Gateway decide the rest. The over-broad finding asks the same of what a profile gets (lifecycle design §4.10). */
export function serverSkipReason(server: McpExtension, provider: Provider, platform: NodeJS.Platform): Extract<SkipReason, 'provider' | 'transport' | 'launch-chars'> | null {
  if (!server.providers.includes(provider)) return 'provider'
  if (provider !== 'codex') return null
  if (server.transport === 'sse') return 'transport'
  const url = server.transport === 'stdio' ? '' : (server.url ?? '')
  const texts = [url, ...(server.options?.enabledTools ?? []), ...(server.options?.disabledTools ?? [])]
  return !BARE_KEY.test(server.name) || texts.some((t) => t.includes("'") || (platform === 'win32' && LAUNCH_FORBIDDEN.test(t))) ? 'launch-chars' : null
}

/** The names Host and sessions agree on (host/gateway/tokens.ts reads them). */
export const GATEWAY_TOKEN_ENV = 'ASTERA_GATEWAY_TOKEN'
export const GATEWAY_GRANT_ENV = 'ASTERA_GATEWAY_GRANT'
/** Where the Host's loopback endpoint is (`http://127.0.0.1:<port>`): the CLI of a session whose sandbox cannot open the
 *  Host's pipe sends its commands there with the session's workload token (sandbox design §6). */
export const LOOPBACK_ENV = 'ASTERA_LOOPBACK'

export async function resolveSessionCapabilities(a: {
  profileDir: string
  homeDir: string
  account: Account
  platform: NodeJS.Platform
  policyMode?: PolicyMode
  /** The Host's Gateway port, or null when there is none (no Host, an older one, nothing shared over stdio). */
  gatewayPort: number | null
  /** Works out what a session would get without writing the generated file: for Settings › Extensions' status. */
  dryRun?: boolean
  /** The agent profile the session is started from. One that no longer resolves (deleted, store damaged) is logged and
   *  the session starts as it would without one (Agent Profiles design §5). */
  agentProfileId?: string
  log?: (line: string) => void
}): Promise<SessionCapabilities> {
  const out: SessionCapabilities = {
    context: await resolveAgentContext(a),
    args: [],
    // Whenever there is a Host, shared server or not, so the early returns below carry it too
    env: a.gatewayPort === null ? {} : { [LOOPBACK_ENV]: `http://127.0.0.1:${a.gatewayPort}` },
    given: [],
    gatewayGrant: [],
    skipped: []
  }
  // Shared Claude Code plugins, before the registry read so that none of the early returns below drops them, and ahead
  // of `--mcp-config`. A dry run works them out too, which only stats their folders
  if (providerOf(a.account) === 'claude') {
    const plugins = await claudePluginArgs({ profileDir: a.profileDir, log: a.log })
    out.args.push(...plugins.args)
    if (plugins.given.length > 0 || plugins.skipped.length > 0) out.plugins = { given: plugins.given, skipped: plugins.skipped }
    // Each folder handed out is noted, owners and dependencies alike, so the sweep spares it; a stamp that fails is only
    // logged
    const folders = plugins.args.filter((_, i) => i % 2 === 1)
    if (!a.dryRun && folders.length > 0)
      await stampClaudePluginUse(a.profileDir, folders).catch((e: unknown) =>
        a.log?.(`extensions: the use of the shared Claude plugins could not be noted (${e instanceof Error ? e.message : String(e)})`)
      )
  }
  let servers: McpExtension[]
  try {
    servers = (await readExtensionRegistry(a.profileDir)).entries.filter((e): e is McpExtension => e.kind === 'mcp' && e.enabled)
  } catch (e) {
    a.log?.(`extensions: the registry could not be read, no shared server is passed (${e instanceof Error ? e.message : String(e)})`)
    return out
  }
  // A profile's exclusions go first, before any other filter, so an excluded server is in neither the arguments nor
  // the Gateway grant: the Gateway refuses it for this session's token too
  if (out.context.kind === 'explicit') {
    const excluded = new Set(out.context.mcpExclude)
    servers = servers.filter((s) => !excluded.has(s.id))
  }
  if (servers.length === 0) return out
  const provider = providerOf(a.account)
  let own: Set<string>
  try {
    own = await ownMcpNames(a.account, a.homeDir)
  } catch {
    // Read while the CLI was writing it, most likely: once more, then nothing rather than a clash (final review M7)
    await new Promise((r) => setTimeout(r, 100))
    try {
      own = await ownMcpNames(a.account, a.homeDir)
    } catch (e) {
      a.log?.(`extensions: account ${a.account.id}'s own MCP servers could not be read, so no shared server is passed (${e instanceof Error ? e.message : String(e)})`)
      for (const s of servers) out.skipped.push({ name: s.name, reason: 'account-unreadable' })
      return out
    }
  }
  const usable: McpExtension[] = []
  for (const server of servers) {
    // What the server alone decides; a name or address Codex cannot take is said only after the account's own servers
    // and the Gateway, as it always was
    const fixed = serverSkipReason(server, provider, a.platform)
    if (fixed === 'provider' || fixed === 'transport') {
      out.skipped.push({ name: server.name, reason: fixed })
      continue
    }
    if (own.has(server.name)) {
      out.skipped.push({ name: server.name, reason: 'account-own' })
      continue
    }
    if (server.transport === 'stdio' && a.gatewayPort === null) {
      out.skipped.push({ name: server.name, reason: 'gateway-unavailable' })
      continue
    }
    if (fixed === 'launch-chars') {
      out.skipped.push({ name: server.name, reason: fixed })
      continue
    }
    usable.push(server)
  }
  if (usable.length === 0) return out
  out.given = usable.map((u) => u.name)
  out.gatewayGrant = usable.filter((u) => u.transport === 'stdio').map((u) => u.id)
  if (a.dryRun) return out
  const gatewayUrl = (u: McpExtension): string => `http://127.0.0.1:${a.gatewayPort}/mcp/${encodeURIComponent(u.id)}`

  if (provider === 'claude') {
    const mcpServers: Record<string, unknown> = {}
    for (const server of usable) {
      mcpServers[server.name] =
        server.transport !== 'stdio'
          ? { type: server.transport, url: server.url }
          : { type: 'http', url: gatewayUrl(server), headers: { Authorization: `Bearer \${${GATEWAY_TOKEN_ENV}}` } }
    }
    const text = JSON.stringify({ mcpServers }, null, 2) + '\n'
    const dir = extensionPaths(a.profileDir).generatedMcp
    const file = path.join(dir, `claude-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`)
    // Named by content and never rewritten: a running session keeps reading the file it was started with. One in use is
    // touched instead, so the sweep at Host start keeps it (final review M3)
    const now = new Date()
    const exists = await fs.utimes(file, now, now).then(() => true, () => false)
    if (!exists) {
      await fs.mkdir(dir, { recursive: true })
      await writeThroughTmp(file, text)
    }
    out.args.push('--mcp-config', file)
    return out
  }

  for (const server of usable) {
    const key = `mcp_servers.${server.name}`
    if (server.transport !== 'stdio') out.args.push('-c', `${key}.url=${literal(server.url ?? '')}`)
    else {
      out.args.push('-c', `${key}.url=${literal(gatewayUrl(server))}`)
      out.args.push('-c', `${key}.bearer_token_env_var=${literal(GATEWAY_TOKEN_ENV)}`)
    }
    const o = server.options
    if (o?.startupTimeoutSec !== undefined) out.args.push('-c', `${key}.startup_timeout_sec=${o.startupTimeoutSec}`)
    if (o?.toolTimeoutSec !== undefined) out.args.push('-c', `${key}.tool_timeout_sec=${o.toolTimeoutSec}`)
    if (o?.enabledTools) out.args.push('-c', `${key}.enabled_tools=[${o.enabledTools.map(literal).join(',')}]`)
    if (o?.disabledTools) out.args.push('-c', `${key}.disabled_tools=[${o.disabledTools.map(literal).join(',')}]`)
  }
  return out
}

/** A sandboxed Codex session's approval of its shared servers' tools (the Mac check, check 12b). Codex asks before a tool
 *  call its sandbox profile does not approve by itself, and the sandbox's `-a never` (a chat's `approvalPolicy: "never"`)
 *  refuses the question: "MCP tool call requires approval, but approval policy is never". The bypass the sandbox stands
 *  for approves them (measured, codex 0.165: the same call completes under --dangerously-bypass-approvals-and-sandbox), so
 *  each server Astera gives the session is approved the same way. `default_tools_approval_mode` is in Codex's MCP server
 *  config since before the sandbox's floor (config/src/mcp_types.rs at rust-v0.160.0), and a stricter mode the person's
 *  organization requires still wins (`AppToolApproval::restrict_to`). The account's own servers are its own config's. */
export function sandboxedCodexApprovals(given: readonly string[]): string[] {
  return given.flatMap((name) => ['-c', `mcp_servers.${name}.default_tools_approval_mode=${literal('approve')}`])
}

/** The mode a Claude session starts in when its agent profile asks: said to the CLI, or the person's own `defaultMode` in
 *  Claude's settings decides, and with `bypassPermissions` there nothing was asked (the user's ruling of 2026-12-29). A
 *  caller that skips permissions keeps doing so, and a session of no profile, or of one that leaves the permission to
 *  Astera's setting, starts as before. */
export function claudeAskArgs(caps: SessionCapabilities | null, provider: Provider, bypass: boolean): string[] {
  const asks = provider === 'claude' && !bypass && caps?.context.kind === 'explicit' && caps.context.permission === 'ask'
  return asks ? ['--permission-mode', 'default'] : []
}

/** The session's context: explicit when its profile id resolves (an archived profile still does, for work already
 *  holding it), else implicit with one log line, as the session ran before profiles. Never rejects. */
async function resolveAgentContext(a: {
  profileDir: string
  account: Account
  policyMode?: PolicyMode
  agentProfileId?: string
  log?: (line: string) => void
}): Promise<ResolvedAgentContext> {
  const policyMode = a.policyMode ?? 'compatibility'
  const implicit: ResolvedAgentContext = { kind: 'implicit', accounts: [a.account.id], policyMode, executionMode: 'managed' }
  if (a.agentProfileId === undefined) return implicit
  // Built inside the try too: a hand-edited entry with no exclusion list falls back as a damaged store does, rather
  // than rejecting the whole resolution and leaving the session no shared server
  try {
    const profile = findProfile(await readAgentProfiles(a.profileDir), a.agentProfileId)
    if (profile)
      return {
        kind: 'explicit',
        id: profile.id,
        displayName: profile.name,
        accounts: [a.account.id],
        mcpExclude: [...profile.mcpExclude],
        permission: profile.permission,
        policyMode,
        executionMode: 'managed'
      }
  } catch (e) {
    a.log?.(`extensions: the agent profiles could not be read, so profile ${a.agentProfileId} is not applied (${e instanceof Error ? e.message : String(e)})`)
    return implicit
  }
  a.log?.(`extensions: agent profile ${a.agentProfileId} was not found, so the session starts without one`)
  return implicit
}

/** The variables one spawn adds for the Gateway (design §4.2) and for the Host's own commands: a token made for this
 *  spawn alone, and the servers it was given. The Host registers them when it opens the session
 *  (host/gateway/tokens.ts). Every session gets the token, the workload token a call to the Host is known by (sandbox
 *  design §7); with no shared server the grant is empty and the Gateway lets that token reach none. */
export function gatewayTokenEnv(caps: Pick<SessionCapabilities, 'gatewayGrant'>): Record<string, string> {
  return { [GATEWAY_TOKEN_ENV]: randomBytes(32).toString('base64url'), [GATEWAY_GRANT_ENV]: caps.gatewayGrant.join(',') }
}

/** Removes the generated Claude MCP files nobody used for `olderThanMs` (final review M3): a new one is written each time
 *  the shared set changes, and a session in use touches its own at every spawn. Never rejects. */
export async function sweepGeneratedMcp(profileDir: string, olderThanMs: number, now: number = Date.now()): Promise<void> {
  const dir = extensionPaths(profileDir).generatedMcp
  const names = await fs.readdir(dir).catch(() => [] as string[])
  for (const n of names) {
    if (!/^claude-[0-9a-f]{16}\.json$/.test(n)) continue
    const file = path.join(dir, n)
    const st = await fs.stat(file).catch(() => null)
    if (st && now - st.mtimeMs > olderThanMs) await fs.rm(file, { force: true }).catch(() => {})
  }
}
