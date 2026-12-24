// How useServerRuns words a refused ▶ (server runs final review, Minor 3). The hook needs React's runtime to run, so its
// wiring is pinned by its text; serverRefusal itself is tested in lib/serverRuns.test.ts.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const hook = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'useServerRuns.ts'), 'utf8')

describe('useServerRuns: a refused ▶', () => {
  it("says the refusal in this app's words, and the Host's detail only for one it cannot name", () => {
    const start = hook.slice(hook.indexOf('const start = useCallback('), hook.indexOf('const stop = useCallback('))
    expect(start).toMatch(/serverRefusal\(r === null \? 'OFFLINE' : codeOf\(r\.body\), t\) \?\?\s*t\('serverRun\.launchFailed', \{ name, reason: errorOf\(r\?\.body\) \|\| String\(r\?\.status\) \}\)/)
    expect(start).not.toMatch(/max: 16/)
  })
})

describe('useServerRuns: what a watch answer says beside the runs', () => {
  const effect = hook.slice(hook.indexOf('onAnswer: (a) => {'), hook.indexOf('sleep: (ms) =>'))
  // Final review (server runs), Important 2
  it("keeps the runs a restarted Host took along, each ended, until they are dismissed", () => {
    expect(effect).toMatch(/const ended = endedWithHost\(last\.current, a\)\s*if \(ended\.length > 0\) setGone\(\(g\) => \[\.\.\.g, \.\.\.ended\]\)\s*last\.current = a/)
    expect(hook).toMatch(/const rows = useMemo\(\(\) => \[\.\.\.\(answer\?\.runs \?\? \[\]\), \.\.\.gone\], \[answer, gone\]\)/)
    const dismiss = hook.slice(hook.indexOf('const dismiss = useCallback('), hook.indexOf('const saveConfigs = useCallback('))
    expect(dismiss).toMatch(/setGone\(\(g\) => g\.filter\(\(r\) => r\.runId !== runId\)\)/)
    // A new project starts with none
    expect(hook).toMatch(/setGone\(\[\]\)\s*last\.current = null/)
  })
  // Final review (server runs), Minor 11
  it("reads the runs' times on this computer's clock, by the server's lead", () => {
    expect(effect).toMatch(/if \(a\.now !== undefined\) setLead\(a\.now - Date\.now\(\)\)/)
    expect(hook).toMatch(/runStatusOf\(row, \{ path: root\.path, projectName: root\.projectName \}, lead\)/)
  })
  // Final review (server runs), Important 3
  it('reads the configurations again when the watch names another revision or hold, or a first read failed', () => {
    expect(effect).toMatch(/const k = configsKeyOf\(a\.configs\)\s*if \(k !== seen\.current && k !== tried\.current\) \{\s*tried\.current = k\s*void reloadConfigs\(\)\.then\(\(got\) => \{\s*if \(got === null && refused\.current === 'OFFLINE'\) tried\.current = null/)
    const reload = hook.slice(hook.indexOf('const reloadConfigs = useCallback('), hook.indexOf('useEffect(() => {'))
    expect(reload).toMatch(/seen\.current = configsKeyOf\(answer\)/)
    expect(reload).toMatch(/refuse\(r === null \? 'OFFLINE' : \(codeOf\(r\.body\) \?\? String\(r\.status\)\)\)/)
    expect(hook).toMatch(/configsRefused,/)
  })
})

// Server tests (design §5.10): the count the watch names for the Tests tab, and a rerun followed as a ▶ is
describe('useServerRuns: tests', () => {
  it('names the test results count of the last watch answer', () => {
    expect(hook).toMatch(/testsSeq: answer\?\.testsSeq,/)
    expect(hook).toMatch(/configsRevision: answer\?\.configs\?\.revision,/)
  })
  it('reruns on the server, follows the launch, and says how far it narrowed or why it was refused', () => {
    const rerun = hook.slice(hook.indexOf('const rerunTests = useCallback('), hook.indexOf('const stop = useCallback('))
    expect(rerun).toMatch(/remoteCall\(runtimeId, 'tests-rerun', \{ root: projectId, config: configId, failures: failuresOnly, lang \}\)/)
    // Remembered as this window's own too: a rerun's preview opens as a ▶'s does (remote preview design §7.7)
    expect(rerun).toMatch(/held\.current\.push\(\{ launchId \}\)\s*setOwn\(\(prev\) => new Set\(prev\)\.add\(launchId\)\)\s*setSelected\(firstRunId\)\s*loop\.current\?\.now\(\)/)
    expect(rerun).toMatch(/const note = failuresOnly \? rerunNote\(scope, why\) : null\s*if \(note !== null\) toast\.info\(t\(note\)\)/)
    expect(rerun).toMatch(/serverRefusal\(r === null \? 'OFFLINE' : codeOf\(r\.body\), t\) \?\?\s*t\('tests\.rerunFailed', \{ error: errorOf\(r\?\.body\) \|\| String\(r\?\.status\) \}\)/)
  })
})
