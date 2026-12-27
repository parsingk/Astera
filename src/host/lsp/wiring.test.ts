import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Phase 3 Part 3: how the Host runs the language servers. index.ts and orch.ts start the whole Host, so their wiring is
// pinned by its text; the manager, the sessions and the commands are tested on their own.
const host = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(host, 'index.ts'), 'utf8')
const orch = readFileSync(path.join(host, 'orch.ts'), 'utf8')
const server = readFileSync(path.join(host, 'server.ts'), 'utf8')

describe('the language servers in the Host', () => {
  // Final review C2 and I3: a settings change refreshes after the sync; a deletion on disk rides with the saves
  it('takes the open set and the saves from a greeted app only', () => {
    expect(index).toMatch(
      /if \(m\.t === 'lsp-sync'\) \{\s*if \(from\.greeted && from\.role === 'app'\) \{\s*lspSyncSocket = from\.socket\s*lspOpenSets\.app\(m\.open, m\.interpreters\)\s*if \(m\.refresh\) lspManager\.refresh\(\)\s*\}\s*return true\s*\}/
    )
    expect(index).toMatch(/if \(m\.t === 'lsp-saved'\) \{\s*if \(from\.greeted && from\.role === 'app'\) lspManager\.saved\(m\.paths, m\.deleted\)\s*return true\s*\}/)
  })

  // Final review M6: only the connection that sent the open set takes it away when it goes
  it('closes everything when the app’s syncing connection goes, and stops every server when the Host leaves', () => {
    expect(index).toMatch(/if \(from\.role === 'app' && from\.socket === lspSyncSocket\) \{\s*lspSyncSocket = null\s*lspOpenSets\.appGone\(\)\s*\}/)
    expect(index).toMatch(/disposeWithin\(lspManager\.stopAll\(\), LSP_STOP_CAP_MS,/)
  })

  // Server language servers (design §5.1): the app's set and each paired computer's reach the manager joined
  it('gives the manager the app’s open files joined with each paired computer’s', () => {
    expect(index).toMatch(/createLspOpenSets\(\{\s*sync: \(open, interpreters\) => lspManager\.sync\(open, interpreters\),/)
    expect(index).toMatch(/lspOpenSets\.dispose\(\)\s*lspRootWatch\.close\(\)\s*const lspStopped = disposeWithin/)
  })

  // Server language servers (design §5.1): the Host's own writes, and a paired computer's running roots watched
  it('tells the servers about its own writes and watches a paired computer’s running roots only', () => {
    expect(index).toMatch(/lspChanged: \(c\) => \{\s*const again = c\.all \? lspOpenSets\.all\(\)\.filter\(\(f\) => isPathWithin\(c\.root, f\.path\)\)\.map\(\(f\) => f\.path\) : \[\]\s*lspManager\.saved\(\[\.\.\.new Set\(\[\.\.\.c\.paths, \.\.\.again\]\)\], c\.deleted\)/)
    expect(index).toMatch(/const theirs = new Set\(lspOpenSets\.controllerRoots\(\)\)\s*lspRootWatch\.follow\(servers\.filter\(\(s\) => \(s\.status === 'running' \|\| s\.status === 'starting'\) && theirs\.has\(s\.root\)\)/)
    expect(index).toMatch(/const ready = watchTree\(root, LSP_WATCH_SKIP, on, failed\)/)
    // More changes at once than the system can tell of: watched anew first, then the servers read the disk again
    expect(index).toMatch(/watchTurn\.onLost\(\(\) => \{\s*void lspRootWatch\.again\(\)\.then\(\(roots\) => \{[\s\S]{0,120}for \(const root of roots\) lspManager\.restartRoot\(root\)/)
    expect(index).toMatch(/saved: \(paths, deleted\) => lspManager\.saved\(paths, deleted\)/)
  })

  it('pushes problems and server states to the apps', () => {
    expect(index).toMatch(/emit: \(files\) => \{\s*server\.broadcast\(\{ t: 'lsp-diagnostics', files \}\)\s*lspStore\.files\(files\)\s*\}/)
    expect(index).toMatch(/state: \(servers\) => \{\s*server\.broadcast\(\{ t: 'lsp-state', servers \}\)\s*lspStates = servers\s*lspStore\.servers\(withWatchNotes\(servers, lspRootWatch\.unwatched\(\)\)\)/)
    expect(server).toMatch(/'lsp-diagnostics': 'app'/)
    expect(server).toMatch(/'lsp-state': 'app'/)
  })

  it('answers lsp-* below the receipt line, refusing the changes to an agent’s shell', () => {
    expect(orch).toMatch(/if \(LSP_COMMANDS\.has\(cmd\)\) \{/)
    expect(orch).toMatch(/lspCommand\(\{[\s\S]{0,200}\.\.\.\(agentShell\(from, sessionId\) \? \{ agentRefusal: AGENT_REFUSAL\(cmd\) \} : \{\}\)/)
  })
})
