import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agyHome, agyLastAnswer, fileUriToPath, listAgyConversations, readAgyTranscript } from './agyStore'

let home: string
beforeEach(async () => {
  home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-agy-'))
})
afterEach(async () => {
  await fs.promises.rm(home, { recursive: true, force: true })
})

interface Row {
  id: string
  title?: string
  preview?: string
  steps?: number
  time?: string
  uris?: string[]
  app?: string
  parent?: string
  depth?: number
}

function makeSummaries(rows: Row[]): void {
  const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'))
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time TEXT,
    workspace_uris TEXT, status TEXT, source TEXT, project_id TEXT, agent_name TEXT, parent_conversation_id TEXT,
    nesting_depth INTEGER, app_data_dir TEXT, raw_summary BLOB)`)
  const ins = db.prepare(
    `INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, nesting_depth, app_data_dir, raw_summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const r of rows) {
    ins.run(r.id, r.title ?? '', r.preview ?? '', r.steps ?? 3, r.time ?? '2026-12-11 16:00:12.1234567+00:00',
      JSON.stringify(r.uris ?? ['file:///d:/work/a']), r.parent ?? '', r.depth ?? 0, r.app ?? 'antigravity-cli', Buffer.from([0x0a, 1]))
  }
  db.close()
}

function writeTranscript(id: string, lines: unknown[], file = 'transcript.jsonl'): void {
  const d = path.join(home, 'brain', id, '.system_generated', 'logs')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, file), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
}

describe('fileUriToPath', () => {
  it('turns a file URI into a Windows path with an upper-case drive', () => {
    expect(fileUriToPath('file:///d:/work/a%20b', 'win32')).toBe('D:\\work\\a b')
  })
  it('keeps POSIX paths as they are elsewhere', () => {
    expect(fileUriToPath('file:///home/u/a%20b', 'linux')).toBe('/home/u/a b')
  })
  it('keeps the host of a UNC folder on Windows, and drops localhost', () => {
    expect(fileUriToPath('file://server/share/proj', 'win32')).toBe('\\\\server\\share\\proj')
    expect(fileUriToPath('file://localhost/C:/x', 'win32')).toBe('C:\\x')
  })
  it('answers null for a URI that is not a file URI', () => {
    expect(fileUriToPath('https://example.com/x', 'win32')).toBeNull()
    expect(fileUriToPath('not a uri', 'win32')).toBeNull()
  })
})

describe('agyHome', () => {
  it('is under .gemini/antigravity-cli', () => {
    expect(agyHome('/h')).toBe(path.join('/h', '.gemini', 'antigravity-cli'))
  })
})

describe('listAgyConversations', () => {
  it('lists the CLI conversations that have steps and no parent', async () => {
    makeSummaries([
      { id: 'a1', title: 'T1' },
      { id: 'ide', app: 'antigravity' },
      { id: 'empty', steps: 0, time: '0001-01-01 00:00:00+00:00' },
      { id: 'child', parent: 'a1' },
      { id: 'nested', depth: 1 }
    ])
    const list = await listAgyConversations(home, { platform: 'win32' })
    expect(list.map((c) => c.id)).toEqual(['a1'])
    expect(list[0]).toEqual({
      kind: 'antigravity', store: 'agy', id: 'a1', title: 'T1', folder: 'D:\\work\\a',
      updatedAt: '2026-12-11T16:00:12.123Z', steps: 3
    })
  })

  it('falls back from title to preview to the id', async () => {
    makeSummaries([
      { id: 'p', preview: 'the preview' },
      { id: 'n' }
    ])
    const list = await listAgyConversations(home, { platform: 'win32' })
    expect(list.find((c) => c.id === 'p')?.title).toBe('the preview')
    expect(list.find((c) => c.id === 'n')?.title).toBe('n')
  })

  it('skips the guide folder in either position and drops a row with only the guide', async () => {
    const guide = 'file:///D:/profile/agent-terminals/guide'
    makeSummaries([
      { id: 'g0', uris: [guide, 'file:///d:/work/real'] },
      { id: 'g1', uris: ['file:///d:/work/real2', guide] },
      { id: 'only', uris: [guide] }
    ])
    const list = await listAgyConversations(home, { platform: 'win32' })
    expect(list.map((c) => [c.id, c.folder]).sort()).toEqual([['g0', 'D:\\work\\real'], ['g1', 'D:\\work\\real2']])
  })

  it('reads times with 7, 6 and 0 fraction digits', async () => {
    makeSummaries([
      { id: 't7', time: '2026-12-11 16:00:12.1234567+00:00' },
      { id: 't6', time: '2026-12-11 16:00:12.123456+00:00' },
      { id: 't0', time: '2026-12-11 16:00:12+00:00' }
    ])
    const list = await listAgyConversations(home, { platform: 'win32' })
    const at = Object.fromEntries(list.map((c) => [c.id, c.updatedAt]))
    expect(at).toEqual({ t7: '2026-12-11T16:00:12.123Z', t6: '2026-12-11T16:00:12.123Z', t0: '2026-12-11T16:00:12.000Z' })
  })

  it('answers [] for a missing store', async () => {
    expect(await listAgyConversations(path.join(home, 'nope'))).toEqual([])
  })

  // Final re-review N1: a store that could not be read is not one with no conversations
  it('rejects for a store that is there but cannot be read', async () => {
    fs.writeFileSync(path.join(home, 'conversation_summaries.db'), 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    await expect(listAgyConversations(home)).rejects.toThrow(/conversation_summaries\.db/)
  })
})

describe('readAgyTranscript', () => {
  const user = (content: string, at = '2026-12-11T16:00:00Z') => ({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content, created_at: at })
  const model = (content: string) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', content })

  it('keeps user requests and assistant text, and leaves the rest out', async () => {
    writeTranscript('c1', [
      user('<USER_REQUEST>hi</USER_REQUEST><ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'),
      { source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: {} }] },
      { source: 'MODEL', type: 'GENERIC', content: 'tool result' },
      { source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'sys' },
      'not json at all',
      model('hello there'),
      user('<ADDITIONAL_METADATA>only meta</ADDITIONAL_METADATA>'),
      user('plain <USER_SETTINGS_CHANGE>s</USER_SETTINGS_CHANGE> text')
    ])
    const t = await readAgyTranscript(home, 'c1', 50)
    expect(t.truncated).toBe(false)
    expect(t.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'hi'], ['assistant', 'hello there'], ['user', 'plain  text']
    ])
    expect(t.messages[0].timestamp).toBe('2026-12-11T16:00:00Z')
  })

  it('does not read transcript_full.jsonl', async () => {
    writeTranscript('c2', [model('from full')], 'transcript_full.jsonl')
    expect((await readAgyTranscript(home, 'c2', 5)).messages).toEqual([])
  })

  it('gives the last messages and truncated: true past maxMessages', async () => {
    writeTranscript('c3', [model('one'), model('two'), model('three')])
    const t = await readAgyTranscript(home, 'c3', 2)
    expect(t.messages.map((m) => m.text)).toEqual(['two', 'three'])
    expect(t.truncated).toBe(true)
  })

  it('answers an empty transcript for a missing file or an id that is not a folder name', async () => {
    expect(await readAgyTranscript(home, 'zzz', 5)).toEqual({ messages: [], truncated: false })
    expect(await readAgyTranscript(home, '../x', 5)).toEqual({ messages: [], truncated: false })
  })
})

describe('agyLastAnswer', () => {
  it('is the last PLANNER_RESPONSE with content', async () => {
    writeTranscript('l1', [
      { source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'first' },
      { source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'last one' },
      { source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'x', args: {} }] },
      { source: 'MODEL', type: 'GENERIC', content: 'result' }
    ])
    expect(await agyLastAnswer(home, 'l1')).toBe('last one')
  })
  it('is null with no answer or no file', async () => {
    writeTranscript('l2', [{ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>q</USER_REQUEST>' }])
    expect(await agyLastAnswer(home, 'l2')).toBeNull()
    expect(await agyLastAnswer(home, 'missing')).toBeNull()
  })

  // The quote is this turn's answer or nothing: an earlier turn's answer posted as "응답 완료" reads as this one's.
  const ask = (q: string) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${q}</USER_REQUEST>` })
  const answer = (a: string) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: a })
  const toolCall = { source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: {} }] }
  const toolResult = { source: 'MODEL', type: 'GENERIC', content: 'output' }
  it('is null for a stored question with no answer after it, not the answer before it', async () => {
    writeTranscript('l3', [ask('one'), answer('answer one'), ask('two')])
    expect(await agyLastAnswer(home, 'l3')).toBeNull()
    writeTranscript('l3e', [ask('one'), answer('answer one'), ask('two'), { source: 'SYSTEM', type: 'ERROR_MESSAGE', error: 'quota' }])
    expect(await agyLastAnswer(home, 'l3e')).toBeNull()
  })
  it('is null when turn 2 only ran tools after a turn-1 answer', async () => {
    writeTranscript('l4', [ask('one'), answer('answer one'), ask('two'), toolCall, toolResult])
    expect(await agyLastAnswer(home, 'l4')).toBeNull()
  })
  it("is turn 2's text once turn 2 is answered", async () => {
    writeTranscript('l5', [ask('one'), answer('answer one'), ask('two'), toolCall, toolResult, answer('answer two')])
    expect(await agyLastAnswer(home, 'l5')).toBe('answer two')
  })
})

describe('the transcript readers and their log', () => {
  it('tell a transcript that is there but cannot be read, and stay silent for one that is not there', async () => {
    // A folder where the file should be: it exists, and reading it fails
    fs.mkdirSync(path.join(home, 'brain', 'bad', '.system_generated', 'logs', 'transcript.jsonl'), { recursive: true })
    const logs: string[] = []
    const log = (m: string): void => void logs.push(m)
    expect(await readAgyTranscript(home, 'bad', 5, { log })).toEqual({ messages: [], truncated: false })
    expect(await agyLastAnswer(home, 'bad', { log })).toBeNull()
    expect(logs).toHaveLength(2)
    expect(logs[0]).toMatch(/agent history: could not read/)
    expect(await readAgyTranscript(home, 'missing', 5, { log })).toEqual({ messages: [], truncated: false })
    expect(await agyLastAnswer(home, 'missing', { log })).toBeNull()
    expect(logs).toHaveLength(2)
  })
})
