import { describe, it, expect } from 'vitest'
import { approvalAskOf, approvalLinesOf, describeToolRequest, inOrder } from './toolRequest'

describe('describeToolRequest', () => {
  it('a shell tool: the command, then its description when there is one', () => {
    expect(describeToolRequest('Bash', { command: 'npm test', description: 'Run the suite' })).toEqual({
      tool: 'Bash',
      lines: ['npm test', 'Run the suite']
    })
    expect(describeToolRequest('PowerShell', { command: 'Get-ChildItem' })).toEqual({ tool: 'PowerShell', lines: ['Get-ChildItem'] })
  })
  it('a file tool: the path', () => {
    expect(describeToolRequest('Write', { file_path: 'src/a.ts', content: 'x' })).toEqual({ tool: 'Write', lines: ['src/a.ts'] })
    expect(describeToolRequest('NotebookEdit', { notebook_path: 'nb.ipynb' })).toEqual({ tool: 'NotebookEdit', lines: ['nb.ipynb'] })
  })
  it('Edit: the path, then the first three lines of old and new text, marked', () => {
    expect(
      describeToolRequest('Edit', { file_path: 'src/a.ts', old_string: 'a\nb\nc\nd', new_string: 'x' })
    ).toEqual({ tool: 'Edit', lines: ['src/a.ts', '- a\n  b\n  c\n  …', '+ x'] })
  })
  it('null for an unknown tool, or a known tool with nothing to show', () => {
    expect(describeToolRequest('Read', { file_path: 'x' })).toBeNull()
    expect(describeToolRequest('Bash', {})).toBeNull()
    expect(describeToolRequest('Bash', null)).toBeNull()
    expect(describeToolRequest('AskUserQuestion', { questions: [] })).toBeNull()
  })
})

// A person allows what they read: a character that turns the text after it around would show them another command.
describe('inOrder', () => {
  it('shows a character that turns text around, and leaves every other', () => {
    expect(inOrder('rm \u202efdp.txt\u2066 ok\u2069')).toBe('rm \\u202efdp.txt\\u2066 ok\\u2069')
    for (const kept of ['echo "👩‍👧 عربي 가"\n\tls', '']) expect(inOrder(kept)).toBe(kept)
  })
  it('is how a card draws every line', () => {
    expect(approvalLinesOf({ tool: 'Bash', lines: ['a\u202eb', 'why\u202b'] })).toEqual([{ text: 'a\\u202eb' }, { text: 'why\\u202b', tone: 'sub' }])
  })
})

// The approval card asks one short question by what the request would do, whichever agent sends it: Claude's tool names,
// Codex's two and an ACP agent's kinds say the same few things.
describe('approvalAskOf', () => {
  it('names what the request would do, for every agent', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'edit']) expect(approvalAskOf(tool)).toBe('edit')
    for (const tool of ['Bash', 'PowerShell', 'shell', 'execute']) expect(approvalAskOf(tool)).toBe('command')
    for (const tool of ['Read', 'Glob', 'Grep', 'read', 'search']) expect(approvalAskOf(tool)).toBe('read')
    for (const tool of ['WebFetch', 'WebSearch', 'fetch']) expect(approvalAskOf(tool)).toBe('web')
    expect(approvalAskOf('delete')).toBe('delete')
    expect(approvalAskOf('move')).toBe('move')
  })
  it('an ACP request of no particular kind is an action, never a tool called "other"', () => {
    for (const tool of ['tool', 'other', 'think', 'switch_mode']) expect(approvalAskOf(tool)).toBe('action')
  })
  it('any other tool is named', () => {
    expect(approvalAskOf('mcp__github__create_issue')).toBe('tool')
    expect(approvalAskOf('constructor')).toBe('tool')
  })
})

describe('approvalLinesOf', () => {
  it('a command stands out from its description', () => {
    expect(approvalLinesOf({ tool: 'Bash', lines: ['npm test', 'Run the suite'] })).toEqual([{ text: 'npm test' }, { text: 'Run the suite', tone: 'sub' }])
  })
  it('Codex’s lines are all drawn alike: several commands and a reason cannot be told apart', () => {
    expect(approvalLinesOf({ tool: 'shell', lines: ['npm test', 'git status'] })).toEqual([{ text: 'npm test' }, { text: 'git status' }])
  })
  it('an ACP file request’s path stands out from its title', () => {
    expect(approvalLinesOf({ tool: 'edit', lines: ['Create file', 'D:/w/a.ts'] })).toEqual([{ text: 'Create file', tone: 'sub' }, { text: 'D:/w/a.ts' }])
    // The title alone is all there is to read
    expect(approvalLinesOf({ tool: 'edit', lines: ['Edit D:/w/a.ts'] })).toEqual([{ text: 'Edit D:/w/a.ts' }])
    // An ACP command is the title: it is never the faint line
    expect(approvalLinesOf({ tool: 'execute', lines: ['rm -rf build', 'D:/w/build'] })).toEqual([{ text: 'rm -rf build' }, { text: 'D:/w/build' }])
  })
  it('an edit’s removed and added lines are marked as such, and only an edit’s', () => {
    expect(approvalLinesOf({ tool: 'Edit', lines: ['src/a.ts', '- a\n  b', '+ x'] })).toEqual([
      { text: 'src/a.ts' },
      { text: '- a\n  b', tone: 'del' },
      { text: '+ x', tone: 'add' }
    ])
    expect(approvalLinesOf({ tool: 'apply_patch', lines: ['update src/a.ts', '@@ -1 +1 @@', '-a', '+b', ' c'] })).toEqual([
      { text: 'update src/a.ts' },
      { text: '@@ -1 +1 @@' },
      { text: '-a', tone: 'del' },
      { text: '+b', tone: 'add' },
      { text: ' c' }
    ])
    expect(approvalLinesOf({ tool: 'shell', lines: ['-a', '+b'] })).toEqual([{ text: '-a' }, { text: '+b' }])
  })
})
