// What a tool of an agent does, by its name: the one word for it that the desktop's conversation and the phone's both say.
// Code, not copy. A tool that is not here is no kind at all, and keeps its own name.

export type ToolKind = 'read' | 'find' | 'edit' | 'create' | 'run' | 'delete' | 'move' | 'fetch' | 'tool'

export const KIND_BY_TOOL: Readonly<Record<string, ToolKind>> = {
  // Claude's. Its sessions run PowerShell on Windows, which is a command like any other (179 calls in one transcript).
  Read: 'read',
  Grep: 'find',
  Glob: 'find',
  Edit: 'edit',
  Write: 'create',
  Bash: 'run',
  PowerShell: 'run',
  // Codex's, which do the same under names of its own (core/history/codexConversation.ts). `exec_command` is 0.160's, named out
  // of the `exec` script that wraps every tool now.
  shell_command: 'run',
  exec_command: 'run',
  apply_patch: 'edit',
  web_search: 'find',
  tool_search: 'find',
  // An ACP agent names no tool, only its kind (core/acpSessions/conversation.ts, which says `tool` for none)
  read: 'read',
  search: 'find',
  edit: 'edit',
  execute: 'run',
  delete: 'delete',
  move: 'move',
  fetch: 'fetch',
  think: 'tool',
  switch_mode: 'tool',
  other: 'tool',
  tool: 'tool'
}
