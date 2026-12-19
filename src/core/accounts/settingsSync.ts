import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { HomePreset } from '../agents/homeAgents'
import { comparablePath } from '../files/tree'
import { parseJsonc } from '../jsonc'
import { patchTomlFile, readTomlObject } from '../providers/configWrite'

type JsonObject = Record<string, unknown>

export interface SyncResult {
  settingsApplied: boolean // whether the default account's settings.json was merged and written
  mcpApplied: boolean // whether the default account's mcpServers was merged and written
  contentApplied: string[] // the names of the personal content directories whose files were copied (skills/commands/agents)
}

/** `capabilities`: whether MCP servers, skills, commands and agents are copied too. Off once anything is shared in
 *  Settings › Extensions, which then gives them to every account itself (Agent Control Plane release 1 design §4.7, D9). */
export interface SyncOptions {
  capabilities: boolean
  /** Top-level keys of `settings.json` (Claude) or `config.toml` (Codex) the target keeps as they are: its own value (or
   *  its absence) stays and the source's is not copied. The import passes the plugin keys once plugins are shared through
   *  Astera, which then gives every account its plugins itself (Claude plugin sharing P3, C1; Codex plugin sharing C6). */
  keepTargetKeys?: string[]
  /** Codex only: runs the `config.toml` patch inside this, so the import never writes the file while the Host's Codex pass
   *  does. Not taken when the source has no `config.toml`, as then nothing is written. */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>
}

// Paths compare through comparablePath (core/files/tree.ts): case folded on win32 and darwin, exact on linux.

/** Whether configDir is the home (ambient, <home>/.claude) directory — the same rule as isAmbientDir in
 *  providers/descriptor.ts. It is not imported from there because that module imports this one.
 *
 *  This used to decide which account was "the default". It no longer does — the default account is now
 *  derived from registration order (accounts/defaultAccount.ts) and the home dir gets no special status.
 *  The one thing still riding on it is where claude keeps user-scope MCP, which genuinely differs. */
export function isHomeClaudeDir(homeDir: string, configDir: string): boolean {
  return comparablePath(configDir) === comparablePath(path.join(homeDir, '.claude'))
}

function isPlainObject(v: unknown): v is JsonObject {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Reads a JSON object file — absent, corrupt or not an object gives null (skip that part when it is the source, treat it as {} when it is the target) */
async function readObjectOrNull(file: string, parse: (text: string) => unknown = JSON.parse): Promise<JsonObject | null> {
  try {
    const parsed = parse(await fs.readFile(file, 'utf8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Backs the existing file up to .bak (best-effort, the corrupt-copy preservation pattern from registry.ts), then writes atomically with tmp+rename */
async function writeJsonBackedUp(file: string, data: JsonObject): Promise<void> {
  await fs.copyFile(file, file + '.bak').catch(() => {}) // ignored when the target is absent
  const tmp = file + '.tmp'
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, file)
}

/** The default account's personal content directories — directly below <configDir> under the same names, symmetric with an isolated account */
const CONTENT_DIRS = ['skills', 'commands', 'agents'] as const

/**
 * Recursively merges the source directory tree into the target, file by file.
 * A source file overwrites the same path in the target, and files only the target has are preserved (fs.cp
 * force+recursive).
 * If the source is missing or is not a directory, it does nothing and returns false. true when it copied.
 */
async function mergeDirTree(srcDir: string, destDir: string): Promise<boolean> {
  let stat
  try {
    stat = await fs.stat(srcDir)
  } catch {
    return false // source absent → skip
  }
  if (!stat.isDirectory()) return false
  await fs.cp(srcDir, destDir, { recursive: true, force: true })
  return true
}

/**
 * Copies one claude account's settings into another.
 * settings.json merges by top-level key and mcpServers merges by server name — in both the source wins,
 * and entries only the target has are kept. The exception is `opts.keepTargetKeys`: those top-level keys stay the target's.
 * .credentials.json is never touched.
 *
 * The source used to be hardcoded to the home directory. It is now whichever account is that provider's
 * default (accounts/defaultAccount.ts), so the source can be an isolated account too.
 */
export async function syncClaudeSettings(
  srcConfigDir: string,
  targetConfigDir: string,
  homeDir: string,
  opts: SyncOptions
): Promise<SyncResult> {
  const result: SyncResult = { settingsApplied: false, mcpApplied: false, contentApplied: [] }

  const srcSettings = await readObjectOrNull(path.join(srcConfigDir, 'settings.json'))
  if (srcSettings) {
    const targetFile = path.join(targetConfigDir, 'settings.json')
    const target = (await readObjectOrNull(targetFile)) ?? {}
    const incoming = { ...srcSettings }
    for (const key of opts.keepTargetKeys ?? []) delete incoming[key]
    await writeJsonBackedUp(targetFile, { ...target, ...incoming })
    result.settingsApplied = true
  }
  if (!opts.capabilities) return result

  // User-scope MCP sits in a different file depending on which kind of account holds it: the home account
  // keeps it in the home-root sidecar ~/.claude.json, an isolated account inside its own configDir. That
  // asymmetry is claude's, not ours. Reading the wrong one silently imports no MCP at all, so the source
  // kind has to be checked — the old code could skip this because the source was always the home account.
  const srcMcpFile = isHomeClaudeDir(homeDir, srcConfigDir)
    ? path.join(homeDir, '.claude.json')
    : path.join(srcConfigDir, '.claude.json')
  const srcRoot = await readObjectOrNull(srcMcpFile)
  const srcMcp = srcRoot && isPlainObject(srcRoot.mcpServers) ? srcRoot.mcpServers : null
  if (srcMcp) {
    // In the target .claude.json only the mcpServers key is updated — the rest, oauthAccount and so on,
    // is untouchable. The target is always an isolated account, so no sidecar branch is needed here.
    const targetFile = path.join(targetConfigDir, '.claude.json')
    const target = (await readObjectOrNull(targetFile)) ?? {}
    const targetMcp = isPlainObject(target.mcpServers) ? target.mcpServers : {}
    await writeJsonBackedUp(targetFile, { ...target, mcpServers: { ...targetMcp, ...srcMcp } })
    result.mcpApplied = true
  }

  // Recursive file-by-file merge of the personal content directories (skills/commands/agents).
  for (const dir of CONTENT_DIRS) {
    const copied = await mergeDirTree(
      path.join(srcConfigDir, dir),
      path.join(targetConfigDir, dir)
    )
    if (copied) result.contentApplied.push(dir)
  }

  return result
}

/**
 * Copies one codex account's config into another.
 *
 * config.toml is **merged** key by key, in place, so the target keeps its comments and the order of its tables
 * (configWrite.ts). The source's keys win, except two that belong to the target account alone: `projects`, the
 * folders it trusts, and `hooks.state`, the hooks it approved. With `capabilities` off the target's `mcp_servers` is
 * kept too; with it on the servers merge by name, as Claude's do. The keys of `opts.keepTargetKeys` (`plugins` and
 * `marketplaces` once plugins are shared) stay the target's as well. The existing file is backed up to .bak first, and a
 * file that does not parse is refused, never overwritten. This used to replace the whole file, because there was no
 * TOML parser here.
 *
 * auth.json (credentials) and sessions/ (history) are never touched.
 */
export async function syncCodexSettings(srcConfigDir: string, targetConfigDir: string, opts: SyncOptions): Promise<SyncResult> {
  const result: SyncResult = { settingsApplied: false, mcpApplied: false, contentApplied: [] }

  let raw: string
  try {
    raw = await fs.readFile(path.join(srcConfigDir, 'config.toml'), 'utf8')
  } catch {
    return result // the source has no config.toml — nothing to copy, same as an absent settings.json
  }
  const source = readTomlObject(raw)

  await fs.mkdir(targetConfigDir, { recursive: true })
  // Through a link, as Codex writes: a config.toml a dotfile manager links stays a link
  const patch = (): Promise<unknown> =>
    patchTomlFile(path.join(targetConfigDir, 'config.toml'), (current) => {
      const next: JsonObject = { ...current, ...source }
      const keep = (key: string): void => {
        if (key in current) next[key] = current[key]
        else delete next[key]
      }
      keep('projects')
      for (const key of opts.keepTargetKeys ?? []) keep(key)
      const targetHooks = isPlainObject(current.hooks) ? current.hooks : null
      if (isPlainObject(next.hooks)) {
        const hooks: JsonObject = { ...next.hooks }
        if (targetHooks && 'state' in targetHooks) hooks.state = targetHooks.state
        else delete hooks.state
        next.hooks = hooks
      }
      if (!opts.capabilities) keep('mcp_servers')
      else if (isPlainObject(current.mcp_servers) && isPlainObject(source.mcp_servers))
        next.mcp_servers = { ...current.mcp_servers, ...source.mcp_servers }
      return next
    }, { throughLink: true })
  await (opts.lock ? opts.lock(patch) : patch())
  result.settingsApplied = true

  return result
}

/** An agent's settings below its folder. `json`: merged by top-level key and MCP servers by name; `keep`: the keys the target
 *  account keeps, `a.b` for one below another. `text` and `dirs`: whole, over the same path. */
interface AgentSettingsFiles {
  json: ReadonlyArray<{ file: string; keep?: readonly string[] }>
  text: readonly string[]
  dirs: readonly string[]
}

const AGY_SETTINGS: AgentSettingsFiles = {
  json: [
    { file: 'antigravity-cli/settings.json', keep: ['trustedWorkspaces'] }, // the folders an account trusts are its own
    { file: 'config/config.json' },
    { file: 'config/mcp_config.json' },
    { file: 'config/hooks.json' }
  ],
  text: ['GEMINI.md', 'AGENTS.md'],
  dirs: ['skills', 'config/skills', 'config/rules', 'config/plugins']
}

/** Not the file that holds a sign-in, a key or the folders an account trusts, nor the approvals given in one: Copilot's
 *  config.json and permissions-config.json, Grok's and Kimi's config.toml, Pi's models.json, DeepSeek Harness's profiles (their
 *  cordis.patch.yml names the person's own providers, a key among them), Hermes's config.yaml. Qwen keeps all in one file. Nor where
 *  the PC has its conversations kept: an account's are in its own folder. */
const HOME_SETTINGS: Record<HomePreset, AgentSettingsFiles> = {
  copilot: {
    json: [{ file: 'settings.json' }, { file: 'mcp-config.json' }, { file: 'lsp-config.json' }],
    text: ['copilot-instructions.md'],
    dirs: ['skills', 'agents', 'instructions', 'hooks']
  },
  grok: { json: [{ file: 'lsp.json' }], text: ['AGENTS.md', 'pager.toml', 'keybindings.toml'], dirs: ['skills', 'agents', 'commands', 'rules', 'hooks'] },
  kimi: { json: [{ file: 'mcp.json' }], text: ['AGENTS.md', 'tui.toml'], dirs: ['skills'] },
  qwen: { json: [{ file: 'settings.json', keep: ['security', 'env', 'modelProviders', 'model', 'channels', 'experimental', 'advanced.runtimeOutputDir'] }], text: ['QWEN.md'], dirs: ['skills', 'agents', 'commands'] },
  pi: { json: [{ file: 'settings.json', keep: ['sessionDir'] }, { file: 'mcp.json' }, { file: 'keybindings.json' }], text: ['AGENTS.md'], dirs: ['skills', 'extensions', 'prompts', 'themes'] },
  // Its instructions and skills (dsh-agent-instructions and dsh-skill-filesystem READMEs)
  'deepseek-harness': { json: [], text: ['AGENTS.md'], dirs: ['skills'] },
  // Its personality, its two memory files and its skills (Hermes 1.0.7); config.yaml names the provider signed in to
  hermes: { json: [], text: ['SOUL.md', 'memories/MEMORY.md', 'memories/USER.md'], dirs: ['skills'] }
}

/** Copies the PC's settings of an agent into an account's own folder (main/agentAccounts.ts), as the two imports above do:
 *  the source wins. Its sign-in, conversations and project list are never touched. False when the source had nothing to
 *  copy. */
async function syncAgentSettings(files: AgentSettingsFiles, srcDir: string, targetDir: string): Promise<boolean> {
  let copied = false
  for (const { file, keep = [] } of files.json) {
    const source = await readObjectOrNull(path.join(srcDir, file), parseJsonc)
    if (source === null) continue
    const targetFile = path.join(targetDir, file)
    const target = (await readObjectOrNull(targetFile, parseJsonc)) ?? {}
    const incoming = { ...source }
    for (const key of keep) {
      const [top, below] = key.split('.')
      if (below === undefined) delete incoming[top]
      else if (isPlainObject(incoming[top])) {
        const { [below]: _pc, ...rest } = incoming[top]
        const own = isPlainObject(target[top]) ? target[top][below] : undefined
        incoming[top] = own === undefined ? rest : { ...rest, [below]: own }
      }
    }
    if (Object.keys(incoming).length === 0) continue
    if (isPlainObject(incoming.mcpServers) && isPlainObject(target.mcpServers)) incoming.mcpServers = { ...target.mcpServers, ...incoming.mcpServers }
    await fs.mkdir(path.dirname(targetFile), { recursive: true })
    await writeJsonBackedUp(targetFile, { ...target, ...incoming })
    copied = true
  }
  for (const file of files.text) {
    let text: string
    try {
      text = await fs.readFile(path.join(srcDir, file), 'utf8')
    } catch {
      continue // the source has none
    }
    const targetFile = path.join(targetDir, file)
    await fs.copyFile(targetFile, targetFile + '.bak').catch(() => {}) // ignored when the target is absent
    await fs.mkdir(path.dirname(targetFile), { recursive: true })
    await fs.writeFile(targetFile, text, 'utf8')
    copied = true
  }
  for (const dir of files.dirs) if (await mergeDirTree(path.join(srcDir, dir), path.join(targetDir, dir))) copied = true
  return copied
}

export const syncAgySettings = (srcDir: string, targetDir: string): Promise<boolean> => syncAgentSettings(AGY_SETTINGS, srcDir, targetDir)
export const syncHomeSettings = (preset: HomePreset, srcDir: string, targetDir: string): Promise<boolean> => syncAgentSettings(HOME_SETTINGS[preset], srcDir, targetDir)
