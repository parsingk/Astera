// Remote render and outputs design §7.8: a remote session's printed paths and sent files open as files of the
// registered project that holds the session, and a remote project's terminal resolves from its project's root. App is
// held by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const app = readFileSync(path.join(__dirname, 'App.tsx'), 'utf8')
const grid = readFileSync(path.join(__dirname, 'components', 'PaneGrid.tsx'), 'utf8')

describe('App, links in remote sessions', () => {
  it('a remote session\'s links come from its folder\'s project', () =>
    expect(app).toMatch(/const remoteSessionLinks = [\s\S]{0,700}serverProjectOfCwd\(session\.cwd[\s\S]{0,700}remoteLinkResolver\(/))
  it('there are none outside every project or without a resolver', () =>
    expect(app).toMatch(/const remoteSessionLinks = [\s\S]{0,1200}if \(!p \|\| resolvePath === null\) return null/))
  it('a sent file is resolved first, and a miss says it cannot be opened', () =>
    expect(app).toMatch(/onOpenSentFile: \(file\) =>\s*void resolvePath\(file\)\.then\(\(rel\) => \(rel === null \? toast\.error\(tRef\.current\('media\.error\.cannotOpen'\)\) : openServerFileRef\.current\(root, rel\)\)\)/))
  // A chat's rows read the opener from a context: a new one every draw would draw every row again
  it('the same links are handed over while nothing they are made of changed', () =>
    expect(app).toMatch(/const held = remoteLinksHeld\.current\.get\(session\.key\)\s*if \(held\?\.sig === sig\) return held\.links/))
  it('hands them to the grid', () => expect(app).toMatch(/remoteSessionLinks=\{remoteSessionLinks\}/))
  it('a remote project\'s terminal resolves from its project root', () =>
    expect(app).toMatch(/<RemoteTerminalView[\s\S]{0,900}resolvePath=\{[\s\S]{0,300}projectId: tab\.projectId, cwd: null/))
  it('and opens through the project the app knows by its ids', () =>
    expect(app).toMatch(/<RemoteTerminalView[\s\S]{0,1400}onOpenFile=\{\(rel, at\) => \{\s*const root = knownRemoteRoot\(tab\.runtimeId, tab\.projectId\)\s*if \(root\) openServerFile\(root, rel, /))
  // A session's links need its Runtime's projects, and a session in a pane that is not the active one never asked
  it('reads the projects of every Runtime that has a session tab with a folder', () =>
    expect(app).toMatch(/const remoteSessionRuntimes = [\s\S]{0,300}useEffect\(\(\) => \{\s*for \(const id of [\s\S]{0,200}if \(serverProjects\[id\] === undefined\) void readServerProjects\(id\)/))
  it('the grid passes a remote terminal the resolver and the opener', () =>
    expect(grid).toMatch(/<RemoteTerminalView session=\{r\}[^\n]*resolvePath=\{links\?\.resolvePath\} onOpenFile=\{links\?\.onOpenFile\} \/>/))
  // Final review, set aside: the links kept per session were never let go, one entry for every remote session ever shown
  it('lets go of the links kept for a session that is no longer open', () =>
    expect(app).toMatch(/useEffect\(\(\) => \{\s*const open = new Set\(remoteSessions\.map\(\(r\) => r\.key\)\)\s*for \(const key of \[\.\.\.remoteLinksHeld\.current\.keys\(\)\]\) if \(!open\.has\(key\)\) remoteLinksHeld\.current\.delete\(key\)\s*\}, \[remoteSessions\]\)/))
})
