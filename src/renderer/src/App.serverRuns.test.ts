// A server project's Run tab and toolbar in App (server runs design §5.6, §5.8). App cannot render under vitest's node
// environment, so how it wires them is pinned by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'App.tsx'), 'utf8')
const between = (from: string, to: string): string => {
  const i = app.indexOf(from)
  expect(i, from).toBeGreaterThan(-1)
  const j = app.indexOf(to, i + from.length)
  expect(j, to).toBeGreaterThan(i)
  return app.slice(i, j)
}

describe('App: a server project\'s runs', () => {
  it('has a Run tab for a server project whose Runtime runs configurations', () => {
    // Final review (server runs), Important 5: a server project pinned in the explorer took the Run tab and ▶ while a local
    // file was the tab in front, and ▶ ran on the server. The tab in front wins, as currentProject's rule does locally;
    // with no tab naming a project, the server project in view (the explorer's, else the one held)
    expect(app).toMatch(/const runServerRoot = activeWorkspaceRoot === null \? shellServerRoot : workspaceServerRoot/)
    expect(app).toMatch(/const serverRunRuntime = runServerRoot === null \? undefined : pairedRuntimes\.find\(\(r\) => r\.runtimeId === runServerRoot\.runtimeId\)/)
    expect(app).toMatch(/const serverRunRoot = runServerRoot !== null && serverCaps\(serverRunRuntime\)\.run \? runServerRoot : null/)
    expect(app).toMatch(/const serverRuns = useServerRuns\(serverRunRoot, \{ enabled: serverRunRoot !== null \}\)/)
    expect(app).toMatch(/const runAvailable = currentProject !== null \|\| serverRunRoot !== null/)
  })

  it('says over the console of a run at work that the link is lost, with the terminal’s way back', () => {
    const run = between('serverRun={', 'onOpenFile={openLinkedPath}')
    expect(run).toMatch(/lost: !serverRunLink\.down \? null : serverRunLink\.disconnected \? \{ kind: 'disconnected', name: serverRunRoot\.runtimeName \} : \{ kind: 'down', hostOff: serverRunLink\.hostOff, run: true \}/)
    expect(run).toMatch(/onReconnect: \(\) => void \(serverRunLink\.disconnected \? reconnectServer\(serverRunRoot\.runtimeId/)
  })

  // Remote verification: a script an agent added to package.json there was in no menu until the project was opened again
  it('reads the configurations again when a file they are found from may have changed, and as the menu opens', () => {
    expect(between('return createWatchLoop({', 'linkUp:')).toMatch(/if \(seedsTouched\(c\) && serverSeedsRef\.current\.key === key\) serverSeedsRef\.current\.read\(\)/)
    expect(app).toMatch(/serverSeedsRef\.current = \{ key: serverRunRoot === null \? null : watchKeyOf\(serverRunRoot\), read: \(\) => void serverRuns\.reloadConfigs\(\) \}/)
    expect(app).toMatch(/if \(runMenuOpen\) serverSeedsRef\.current\.read\(\)\s*\}, \[runMenuOpen\]\)/)
  })

  it('picks the toolbar\'s configuration with serverRunPick, the running one when nothing was picked', () => {
    expect(app).toMatch(/const serverRunLiveConfig = serverRuns\.rows\.find\(\(r\) => r\.status !== 'exited'\)\?\.configId/)
    const pick = between('const serverRunLiveConfig = ', '\n  const applyServerRunSelection')
    expect(pick).toMatch(/serverRunPick\(serverRunConfigs, remembered, serverRunLiveConfig\)/)
    expect(pick).toMatch(/if \(p\.remember\) serverRunSelectedBy\.current\[serverRunKey\] = p\.id/)
    expect(pick).toMatch(/\}, \[serverRunKey, serverRunConfigs, serverRunLiveConfig\]\)/)
  })

  it('keeps the run on screen when it ends, with serverRunShown and the run shown last', () => {
    expect(app).toMatch(/const serverRunShownId = serverRunShown\(serverRuns\.runs, serverRuns\.selected, serverRunLastShown\.current\)\s*serverRunLastShown\.current = serverRunShownId/)
  })

  it('gives each server run console a serverRunSource, kept while its pty and pairing stay', () => {
    const source = between('const serverRunSourceOf = ', '\n  }\n')
    expect(source).toMatch(/serverRunSource\(\{/)
    expect(source).toMatch(/ptyId: row\?\.ptyId \?\? null/)
    expect(source).toMatch(/readOnly: serverRunReadOnly/)
    expect(source).toMatch(/call: remoteCall/)
    expect(source).toMatch(/held\?\.key === want/)
    const prop = between('serverRun={', '\n                    }')
    expect(prop).toMatch(/source: serverRunSourceOf/)
    expect(prop).toMatch(/byOther: \(id\) => serverRuns\.rows\.some\(\(r\) => r\.runId === id && r\.byOther\)/)
    expect(prop).toMatch(/offline: serverRuns\.offline/)
    expect(prop).toMatch(/readOnly: serverRunReadOnly/)
  })

  it('opens a server console\'s link with openServerFile, and a web address by the remote link rule', () => {
    // A run console's links, not the panel's: a local terminal beside it keeps opening this computer's files
    const prop = between('serverRun={', '\n                    }')
    expect(prop).toMatch(/onOpenFile: \(rel, at\) => openServerFile\(serverRunRoot, rel, at\.line !== undefined/)
    expect(prop).toMatch(/onOpenUrl: openServerRunUrl/)
    // The server's own address opens its remote preview (remote preview design §7.2); App.remotePreview.test.ts pins the rule
    expect(between('const openServerRunUrl = ', '\n  const serverRunSourceOf')).toContain('openRemoteUrl(remoteCtxOfRoot(serverRunRoot), url, ev)')
    expect(app).toMatch(/onOpenFile=\{openLinkedPath\}/)
    expect(app).toMatch(/onOpenUrl=\{openUrl\}/)
  })

  // A server run's preview URL is opened by lib/remotePreview's runsToPreview, as a remote preview (remote preview design
  // §7.7); the local handler still never opens one for a server run
  it('only the local run:status handler reads previewUrl in App', () => {
    const reads = [...app.matchAll(/previewUrl/g)].map((m) => m.index!)
    const handler = app.indexOf("window.api.on('run:status'")
    expect(handler).toBeGreaterThan(-1)
    for (const at of reads) expect(at).toBeGreaterThan(handler)
  })

  it("drives the toolbar with the server's configurations and runs, and keeps the global badge this computer's", () => {
    const bar = between('<RunToolbar', '/>')
    expect(bar).toMatch(/configs=\{serverRunRoot !== null \? serverRunConfigs : runConfigs\}/)
    expect(bar).toMatch(/runs=\{serverRunRoot !== null \? serverRuns\.runs : runs\}/)
    expect(bar).toMatch(/activeRuns=\{activeRuns\}/)
    expect(bar).toMatch(/actionsOff=\{serverRunActionsOff\}/)
    expect(app).toMatch(/runSlot=\{\s*currentProject \|\| serverRunRoot !== null \?/)
  })
})

describe("App: a server project's configuration editor", () => {
  it("opens on the server's list, with its locks read live and Apply through saveConfigs", () => {
    const open = between('const openRunManager = ', '\n  }\n')
    // Final review (server runs), Important 3: a list the server refused (a damaged file) is said, and asked for again
    expect(open).toMatch(/if \(serverRunRoot !== null\) \{\s*if \(serverRuns\.configs === null\) \{\s*(\/\/[^\n]*\n\s*)*const why = serverRuns\.offline \? 'OFFLINE' : serverRuns\.configsRefused\s*if \(why !== null\) toast\.error\(serverRefusal\(why, t\) \?\? t\('serverRun\.config\.readFailed', \{ detail: why \}\)\)\s*void serverRuns\.reloadConfigs\(\)\s*return\s*\}[\s\S]*?setServerManagerFor\(/)
    // Real check (server runs): the server's own app attached after the list was read, and the editor opened unlocked
    // until a save was refused. Opening reads the list again, so the lock is the server's state now.
    expect(open).toMatch(/\}\s*(\/\/[^\n]*\n\s*)*void serverRuns\.reloadConfigs\(\)\s*setServerManagerFor\(/)
    const dialog = between('{serverManagerShown && serverRunRoot !== null && serverRuns.configs !== null && (', '/>')
    expect(dialog).toMatch(/configs=\{serverRuns\.configs\.configs\}/)
    expect(dialog).toMatch(/context=\{serverRuns\.configs\.context\}/)
    expect(dialog).toMatch(/projectPath=\{serverRunRoot\.path\}/)
    expect(dialog).toMatch(/lock: serverRunReadOnly \? 'readOnly' : serverRuns\.configs\.appAttached \? 'appAttached' : null/)
    expect(dialog).toMatch(/readOnlyIds: serverRuns\.configs\.readOnlyIds/)
    expect(dialog).toMatch(/helpers: serverRuns\.helpers/)
    expect(dialog).toMatch(/reload: async \(\) => \(await serverRuns\.reloadConfigs\(\)\)\?\.configs \?\? null/)
    expect(dialog).toMatch(/onApply=\{serverManagerApply\}/)
    const apply = between('const serverManagerApply = ', '\n  }\n')
    expect(apply).toMatch(/const r = await serverRuns\.saveConfigs\(list\)/)
    expect(apply).toMatch(/return serverApplyResult\(r, list\)/)
    // Final review (server runs), Minor 3: every refusal the app can name is worded (REPAIR_NEEDED, TOO_LARGE, a read-only
    // pairing), the bare code only for one it cannot
    expect(apply).toMatch(/toast\.error\(serverRefusal\(r\.refused, t\) \?\? t\('run\.config\.saveFailed', \{ detail: r\.refused \}\)\)/)
    // The workbench's shortcuts stay away while it is open, as with this computer's editor
    expect(app).toMatch(/const runManagerVisible = managerFor !== null \|\| serverManagerShown/)
  })
})
