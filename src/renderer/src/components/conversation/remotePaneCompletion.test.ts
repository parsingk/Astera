import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { linksForSend, relativeToRoot } from './agentCompletion'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = (name: string): string => readFileSync(path.join(here, name), 'utf8')

describe('what an agent chat sends of its picked @ files', () => {
  const picked = new Map([
    ['src/a.ts', 'C:/proj/src/a.ts'],
    ['b c.md', 'C:/proj/b c.md']
  ])

  it('a picked @ file goes as a link at send', () => {
    expect(linksForSend('look at @src/a.ts please', picked)).toEqual([{ kind: 'link', path: 'C:/proj/src/a.ts' }])
    expect(linksForSend('@src/a.ts', picked)).toEqual([{ kind: 'link', path: 'C:/proj/src/a.ts' }])
  })

  it('a typed @path that was never picked goes as text only', () => {
    expect(linksForSend('look at @src/other.ts', picked)).toEqual([])
    expect(linksForSend('look at @src/other.ts', new Map())).toEqual([])
  })

  it('a pick whose @relPath was edited away is not sent, nor one that only prefixes another word', () => {
    expect(linksForSend('look at it', picked)).toEqual([])
    expect(linksForSend('look at @src/a.tsx', picked)).toEqual([])
    expect(linksForSend('mail me@src/a.ts', picked)).toEqual([])
  })

  it('sends one link for a file named twice, in the order of the text', () => {
    const two = new Map([['x.ts', '/p/x.ts'], ['y.ts', '/p/y.ts']])
    expect(linksForSend('@y.ts and @x.ts and @y.ts.', two).map((l) => l.path)).toEqual(['/p/y.ts', '/p/x.ts'])
  })

  it('names a path from the session folder, with forward slashes', () => {
    expect(relativeToRoot('C:\\proj', 'C:\\proj\\src\\a.ts')).toBe('src/a.ts')
    expect(relativeToRoot('/proj/', '/proj/a.ts')).toBe('a.ts')
    expect(relativeToRoot('/proj', '/elsewhere/a.ts')).toBeNull()
  })
})

describe('the agent pane wiring', () => {
  const remote = source('RemoteConversationPane.tsx')
  const acp = source('AcpConversationPane.tsx')

  it('a local agent chat opens the slash list from sessions-commands, cached by commandsRev', () => {
    expect(remote).toContain('useComposerCompletion(')
    expect(remote).toContain('"sessions-commands"')
    expect(remote).toContain('commandsRev')
    expect(source('../../lib/acpSessions.ts')).toContain('commandsRev')
    expect(acp).toContain('completionRoute={remote || readOnly ? undefined : route}')
  })

  it('the file rows come from quick open under the session folder', () => {
    expect(remote).toContain('window.api.files.quickOpen(')
  })

  it('a paired-Runtime chat has no completion', () => {
    // Only a local ACP session is given a route to complete against; the Runtime's has none
    expect(source('PaneGrid.tsx'.replace('PaneGrid', '../PaneGrid'))).toMatch(/call=\{localAcpCall\(a\.route\)\}[\s\S]*?route=\{a\.route\}/)
    expect(remote).toMatch(/enabled:\s*completionRoute !== undefined/)
  })

  it('a picked file goes with the send as a link attachment', () => {
    expect(remote).toContain('linksForSend(')
    expect(remote).toMatch(/"sessions-send",\s*\{\s*id: sessionId,\s*text,\s*\.\.\.\(links\.length > 0/)
  })

  it('a send that threw or was refused keeps the picks, and a refusal goes through the pane\'s refused toast', () => {
    expect(remote).toMatch(/if \(r === null\) return;\s*if \(r\.status !== 200\) return void toast\.error\(refused\(r\)\);\s*\/\/[^\n]*\s*picked\.current = new Map\(\);\s*attached\.current = new Map\(\);/)
    expect(remote).not.toContain('attachRefusalText')
  })

  it('the + is shut while the composer takes no prompt, as the composer is', () => {
    expect(remote).toContain('attachDisabled={view.composerDisabled || (canSend === false && !running)}')
  })

  it('a refused file index gives the @ list no rows, not the previous query\'s', () => {
    const rows = remote.slice(remote.indexOf('const fileRows = useCallback('), remote.indexOf('const onPickFile'))
    expect(rows).toContain('.catch(() => ({ paths: [], indexing: false, unavailable: true }))')
  })

  it('a paired-Runtime chat draws no + button', () => {
    expect(remote).toMatch(/onAttachFiles=\{completionRoute === undefined \? undefined : onFiles\}/)
    expect(remote).toContain('attachmentsForSend(')
    expect(remote).toContain('agentAttachmentOf(')
  })
})
