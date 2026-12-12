// The `/` rows of a Claude chat, read off Claude Code's own command list. The CLI has already resolved
// every command a session can run (built-ins, bundled and user and project skills, plugin commands, MCP
// prompts), so nothing is read from disk: this only drops what cannot work in a chat window and shapes
// what is left into the two fields a row draws. Pure, and total on whatever the wire sent.
import type { SlashRow } from '../commands/slashFilter'

/** Claude's own `terminal_slash_commands` (system/init) is the real list of commands bound to a local
 *  terminal; until a turn has sent it, these three are the ones the Agent SDK docs name. */
export const CLAUDE_DEFAULT_TERMINAL_COMMANDS: readonly string[] = ['doctor', 'color', 'reload-plugins']

/** Commands that are listed but do nothing worth having in a chat window: server-launched only, writing to
 *  the Desktop, renamed or removed, or output-only (their output is a `<local-command-stdout>` record the
 *  chat does not draw), plus `model` and `config`, which the composer's own controls already own. Typing
 *  one still works; it is only not offered. */
export const CLAUDE_HIDDEN_COMMANDS: readonly string[] = [
  'workflow-launch-exec', 'heapdump', 'extra-usage', 'agents', 'context', 'usage', 'mcp', 'insights',
  'recap', 'skill-doctor', 'model', 'config'
]

/** A description is one line of at most this many characters (the longest recorded one is 1,436). */
export const SLASH_DESCRIPTION_MAX = 200
/** The most rows a list keeps. */
export const CLAUDE_COMMANDS_MAX = 300

function oneLine(text: unknown): string {
  if (typeof text !== 'string') return ''
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= SLASH_DESCRIPTION_MAX ? line : `${line.slice(0, SLASH_DESCRIPTION_MAX - 1).trimEnd()}…`
}

/** `commands` is an `initialize` answer's or a `commands_changed`'s list, or an earlier result of this very
 *  function (it reads rows as well as wire commands). Only `name` and `description` are ever taken: the
 *  argument hints and aliases are not drawn, and nothing else on the answer is looked at. */
export function claudeCommandRows(commands: unknown, terminalOnly: readonly string[]): SlashRow[] {
  if (!Array.isArray(commands)) return []
  const rows: SlashRow[] = []
  for (const c of commands) {
    if (c === null || typeof c !== 'object') continue
    const { name, description } = c as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '') continue
    if (name.startsWith('__') || terminalOnly.includes(name) || CLAUDE_HIDDEN_COMMANDS.includes(name)) continue
    rows.push({ name, description: oneLine(description) })
    if (rows.length >= CLAUDE_COMMANDS_MAX) break
  }
  return rows
}
