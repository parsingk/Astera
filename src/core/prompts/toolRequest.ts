// What an approval prompt is about, from the tool call the PreToolUse hook captured (core/sessions/pendingPrompt.ts).
// The banner quotes the CLI's screen for the question and the buttons; this adds, above that quote, the
// one thing the screen shows least legibly — the command, or the file. Only the write/execute family
// the hook matcher covers is known here; anything else is null and the banner is as it was.

export interface ToolRequestSummary {
  tool: string
  /** Short lines for a monospace block: a command, a path, a marked excerpt. */
  lines: string[]
}

const EXCERPT_LINES = 3

function excerpt(mark: '-' | '+', text: string): string {
  const all = text.split(/\r?\n/)
  const shown = all.slice(0, EXCERPT_LINES).map((l, i) => (i === 0 ? `${mark} ${l}` : `  ${l}`))
  if (all.length > EXCERPT_LINES) shown.push('  …')
  return shown.join('\n')
}

export function describeToolRequest(tool: string, input: unknown): ToolRequestSummary | null {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const str = (key: string): string | null => (typeof i[key] === 'string' && (i[key] as string).trim() !== '' ? (i[key] as string) : null)
  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      const command = str('command')
      if (command === null) return null
      const description = str('description')
      return { tool, lines: description === null ? [command] : [command, description] }
    }
    case 'Write': {
      const p = str('file_path')
      return p === null ? null : { tool, lines: [p] }
    }
    case 'Edit': {
      const p = str('file_path')
      if (p === null) return null
      const lines = [p]
      const oldText = str('old_string')
      const newText = str('new_string')
      if (oldText !== null) lines.push(excerpt('-', oldText))
      if (newText !== null) lines.push(excerpt('+', newText))
      return { tool, lines }
    }
    case 'NotebookEdit': {
      const p = str('notebook_path')
      return p === null ? null : { tool, lines: [p] }
    }
    default:
      return null
  }
}

/** What a request would do, which is the question its card asks. `action` is an ACP request of no particular kind, and
 *  `tool` any tool not known here, which the card names. */
export type ApprovalAsk = 'edit' | 'command' | 'read' | 'delete' | 'move' | 'web' | 'action' | 'tool'

/** From the request's tool: Claude's tool names, Codex's two (codexProtocol.ts) or an ACP tool call's kind. */
export function approvalAskOf(tool: string): ApprovalAsk {
  switch (tool) {
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'apply_patch':
    case 'edit':
      return 'edit'
    case 'Bash':
    case 'PowerShell':
    case 'shell':
    case 'execute':
      return 'command'
    case 'Read':
    case 'Glob':
    case 'Grep':
    case 'read':
    case 'search':
      return 'read'
    case 'WebFetch':
    case 'WebSearch':
    case 'fetch':
      return 'web'
    case 'delete':
    case 'move':
      return tool
    // ACP's kinds that say nothing of what is done; `tool` is a request with no kind (host/acpPermissions.ts)
    case 'think':
    case 'switch_mode':
    case 'other':
    case 'tool':
      return 'action'
    default:
      return 'tool'
  }
}

export interface ApprovalLine {
  text: string
  /** `sub`: less to the point than the line beside it. `add`, `del`: an edit's new and old text. */
  tone?: 'sub' | 'add' | 'del'
}

/** What a person allows, in the order it runs in: a character that would turn the text after it around is drawn as its
 *  escape, for the line would read as another one. */
export const inOrder = (text: string): string => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)

/** A request's lines as its card draws them: the command or the path stands out, and an edit's two sides are marked. */
export function approvalLinesOf(about: ToolRequestSummary): ApprovalLine[] {
  const { tool, lines } = about
  // A command's own description (describeToolRequest), and the title an ACP file request puts above its paths
  const sub = tool === 'Bash' || tool === 'PowerShell' ? 1 : ['edit', 'read', 'delete', 'move'].includes(tool) && lines.length > 1 ? 0 : -1
  const marked = tool === 'Edit' || tool === 'apply_patch'
  return lines.map(inOrder).map((text, i): ApprovalLine => {
    if (i === sub) return { text, tone: 'sub' }
    if (marked && text.startsWith('-')) return { text, tone: 'del' }
    if (marked && text.startsWith('+')) return { text, tone: 'add' }
    return { text }
  })
}
