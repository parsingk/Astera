// What program an agent a plugin declares runs, as one word (provider plugin SDK design §6, "the same program"), so a plugin
// can neither list a second copy of an agent Astera has built in nor of one another plugin already adds. A launcher (npx,
// uvx, node, ...) is not the program: the package or script it runs is. Imports nothing, so the manifest check, the
// renderer and every list read it without a cycle; the lists below are held to the agents' own tables by its test.

/** Launchers, each as the words that start it: what follows is the package or script it runs. */
const LAUNCHERS: readonly (readonly string[])[] = [
  ['npx'], ['pnpm', 'dlx'], ['bunx'], ['yarn', 'dlx'], ['uvx'], ['pipx', 'run'], ['node'], ['python'], ['python3'], ['py'], ['deno', 'run'], ['docker', 'run']
]

/** A program's name: its last path part, without a Windows launcher's extension, in lower case. */
const nameOf = (command: string): string => (command.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase()

/** A package or script as one word: a path's last part, without a version (`@1.2.3`, `==1.2`, `:tag`), in lower case. A scoped
 *  npm name keeps its scope. */
function packageOf(arg: string): string {
  const scoped = arg.startsWith('@')
  const bare = scoped ? arg : (arg.split(/[\\/]/).pop() ?? arg)
  const versionAt = scoped ? bare.indexOf('@', 1) : bare.indexOf('@')
  const cut = [versionAt, bare.indexOf('=='), bare.indexOf(':')].filter((i) => i > 0)
  return (cut.length > 0 ? bare.slice(0, Math.min(...cut)) : bare).toLowerCase()
}

/** `pkg:<package>` for a launcher and what it runs (its first argument that is not a flag), else `prog:<name>`. */
export function programIdentity(command: string, args: readonly string[]): string {
  const name = nameOf(command)
  for (const words of LAUNCHERS) {
    if (words[0] !== name || !words.slice(1).every((w, i) => args[i] === w)) continue
    const target = args.slice(words.length - 1).find((a) => !a.startsWith('-'))
    return target === undefined ? `prog:${name}` : `pkg:${packageOf(target)}`
  }
  return `prog:${name}`
}

/** The identities of an agent's sides: its chat's and its terminal's arguments with its command. None for a script, which is
 *  the plugin's own file and collides with nothing. */
export function declarationIdentities(d: { command?: string; script?: string; acp?: { args: readonly string[] }; terminal?: { args: readonly string[] } }): string[] {
  if (d.command === undefined) return []
  const sides = [d.acp?.args, d.terminal?.args].filter((a): a is readonly string[] => a !== undefined)
  return [...new Set(sides.map((args) => programIdentity(d.command as string, args)))]
}

/** The programs of the agents Astera has built in (REVIEWER_PRESETS, SEARCH_PROGRAMS, DeepSeek's terminal), the npm packages
 *  their install guides name and Claude's and Codex's, and the ACP adapters of Claude and Codex (each found on npm,
 *  2026-12-19): a plugin that declares any of them would list an agent Astera already has (decision D3). */
export const BUILTIN_IDENTITIES: ReadonlySet<string> = new Set([
  ...['claude', 'codex', 'agy', 'opencode', 'gemini', 'copilot', 'dsh', 'dsh-tui', 'hermes', 'grok', 'kimi', 'qwen', 'pi'].map((p) => `prog:${p}`),
  ...[
    '@anthropic-ai/claude-code',
    '@openai/codex',
    'opencode-ai',
    '@opencode/cli',
    '@deepseek-ai/dsh',
    '@google/gemini-cli',
    '@github/copilot',
    '@qwen-code/qwen-code',
    '@zed-industries/claude-code-acp',
    '@agentclientprotocol/claude-agent-acp',
    '@zed-industries/codex-acp'
  ].map((p) => `pkg:${p}`)
])

/** A name as a person reads it: width, case, spaces, hyphens, underscores and dots aside (`GitHub  Copilot`, `Gemini-CLI`). */
export const nameIdentity = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/[\s\-_.]+/g, '')

/** The names a declared agent may not take (spec §3: a plugin's text never passes for Astera's own): every built-in
 *  catalog and preset name, the short names a person calls them by, and Astera's own, each as nameIdentity reads it. */
export const BUILTIN_AGENT_NAMES: ReadonlySet<string> = new Set(
  [
    'Astera', 'Claude', 'Claude Code', 'Codex', 'Antigravity', 'Google Antigravity', 'OpenCode', 'Gemini', 'Gemini CLI', 'Copilot',
    'Copilot CLI', 'GitHub Copilot', 'GitHub Copilot CLI', 'DeepSeek', 'DeepSeek Harness', 'Hermes', 'Hermes Agent', 'Grok',
    'Grok Build', 'Kimi', 'Kimi Code', 'Qwen', 'Qwen Code', 'Pi'
  ].map(nameIdentity)
)

/** The ids a declared agent may not take: every built-in catalog id and preset key, and the two providers. */
export const BUILTIN_AGENT_IDS: ReadonlySet<string> = new Set([
  'claude', 'codex', 'gemini-cli', 'github-copilot-cli', 'opencode', 'google-antigravity', 'deepseek-harness', 'hermes-agent', 'grok-build',
  'kimi-code', 'qwen-code', 'pi', 'gemini', 'copilot', 'antigravity', 'hermes', 'grok', 'kimi', 'qwen'
])
