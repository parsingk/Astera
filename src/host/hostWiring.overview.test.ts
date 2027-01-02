// Remote status design §7: the Host says the overview capability in its hello, builds one sampler for its life, and
// hands the orchestration server the overview, the facts `astera runtime status` asks for and the note of where a
// session was asked from. A text pin: host/index.ts starts a Host and cannot be loaded in a test. The parts themselves
// are tested where they live (overview/answer, overview/wiring, overview/live).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = readFileSync(path.join(__dirname, 'index.ts'), 'utf8')

describe('the Host and its overview', () => {
  it('says the capability in its hello', () => {
    const hello = src.match(/capabilities: \[[^\n]*\]/g)?.find((l) => l.includes("'remote.files'")) ?? ''
    expect(hello).toContain('OVERVIEW_CAPABILITY')
  })
  it('samples the disks of the registered projects as the orchestration state has them now', () => {
    expect(src).toMatch(/createLiveSampler\(\{\s*platform: process\.platform,\s*profileDir,\s*projectRoots: \(\) => orch\.state\(\)\.projects\.map\(\(p\) => p\.path\),/)
  })
  // Remote short resources design §5.2: the disk Job worktrees are made on is measured too, and a Host that starts no
  // agent has none
  it('samples the disk the Job worktrees are made on', () => {
    const made = src.slice(src.indexOf('const overviewSampler = createLiveSampler({'))
    expect(made.slice(0, made.indexOf('\n  })'))).toMatch(/worktreeRoot: \(\) => \(spawner \? worktrees\.root\(\) : null\)\s*$/)
  })
  it('gathers the rows from its own registries, runs, terminals and language servers', () => {
    const rows = src.slice(src.indexOf('const overviewInputs = overviewRowInputs({'), src.indexOf('const overview = createOverview({'))
    for (const part of ['sessions: () => hostSessions.listSessions()', 'acp: acpSessions', 'ptys: registry', 'procs,', 'starters: sessionStarters', 'chats: rollingWiring?.chats ?? null', 'serverRuns,', 'serverShells,', 'lsp: lspManager'])
      expect(rows, part).toContain(part)
  })
  it('judges the checks with its own disk reading and the ffprobe the outputs strip uses', () => {
    expect(src).toMatch(/const ffprobeFound = async \(\): Promise<boolean> => \(await findFfprobe\(\{ loginPath, env: process\.env, platform: process\.platform \}\)\) !== null/)
    expect(src).toMatch(/const checkDeps: [^\n]+ = \{[\s\S]{0,300}runningVersion: hostVersion,\s*disk: \(\) => overviewSampler\.disk\(\),\s*ffprobe: ffprobeFound/)
    // One set of what they are judged by, so the window and the diagnostic file say the same
    expect(src).toMatch(/checks: hostChecks\(checkDeps\)/)
    expect(src).toMatch(/checks: hostStatusChecks\(checkDeps\)/)
  })
  // Final review I1 and M9: `astera runtime status` reads the disk alone and counts what runs from the registries,
  // with no CPU reading and no process table
  it('answers the status command without a machine reading', () => {
    expect(src).toMatch(/statusFacts: async \(\) => \(\{ disk: await overviewSampler\.disk\(\), ffprobe: await ffprobeFound\(\), memory: await overviewSampler\.memory\(\) \}\)/)
    expect(src).toMatch(/const runningCounts = async \(\)[^\n]+ => overviewRows\(\{ \.\.\.\(await overviewInputs\(\)\), caller: \{ clientId: null, permission: 'full-control' \} \}\)\.counts/)
    expect(src).toMatch(/running: runningCounts,/)
    expect(src).toMatch(/rowInputs: overviewInputs,/)
    expect(src).not.toMatch(/overviewSampler\.machine\(\)/)
  })
  // Design §7.9: stop-all goes through this Host's own doors, so a run is stopped as `runs-stop` stops it (over a
  // worker's hold, which only the Host's own caller may clear) and a session as `sessions-stop` ends it
  it('stops everything through its own runs-stop and sessions-stop, its server runs and its terminals', () => {
    const made = src.slice(src.indexOf('const orch = createHostOrch({'))
    const wired = made.slice(made.indexOf('stopAll: () =>'), made.indexOf('sleep: (ms) =>'))
    expect(wired).toMatch(/^stopAll: \(\) =>\s*stopAll\(\s*stopAllOver\(\{/)
    for (const part of [
      'state: () => orch.state()',
      "hostStop: (id) => orch.handle('runs-stop', { id, force: true })",
      'sessions: async () => [...(await hostSessions.listSessions()), ...(acpSessions?.rows() ?? [])]',
      'chatHeldByHost: (id) => rollingWiring?.chats?.has(id) ?? false',
      "stopSession: async (id) => (await remoteSessions?.change('sessions-stop', { id }, () => {})) ?? { status: 501 }",
      'serverRuns,',
      'serverShells,'
    ])
      expect(wired, part).toContain(part)
  })
  // Design §7.10: a Runtime shut down from another computer is closed as one with Remote off is. The same reading
  // decides whether Remote holds this Host from leaving idle and whether it loads its state unattended
  it('counts Remote as on only while the Runtime is open to other computers', () => {
    expect(src).toMatch(/const s = await readRemoteSettings\(profileDir\)\s*(\/\/[^\n]*\s*)*const before = [^\n]*\s*remoteAccess\.apply\(s\)/)
  })
  // Mobile M1 design §5: phones need the Gateway, the identity and a Host that stays. What a computer used as a remote does
  // besides (holding work back, giving up on a worktree) is for computers alone
  it('serves phones by the same Gateway, and keeps the rules of a remote computer to computers', () => {
    expect(src).toMatch(/phones: \{ registry: phones, on: remoteAccess\.phones, listen: remoteAccess\.phonesListen \},\s*computersOn: remoteAccess\.computers,/)
    expect(src).toMatch(/gateway: \(\) => gateway\.phonesStatus\(\),\s*at: \(\) => gateway\.phonesAt\(\),/)
    expect(src).toContain('if (s.enabled || s.phones) remoteIdentity = await loadIdentity(remoteStore)')
    expect(src).toContain('armEarlyLoad({ remoteEnabled: remoteAccess.open,')
    expect(src).toContain('remoteOpenNow = remoteAccess.computers')
    expect(src).toContain('remote: async () => ({ open: remoteAccess.computers(), limits: runtimeLimits })')
  })
  // Final review, Minor 10: `astera runtime limits` writes the file and asks for this read. Work that waited for the
  // old limits starts at once when the read changed them, and a read that changed nothing wakes nothing
  it('wakes the loop when that read changed what work is held back for, and only then', () => {
    const read = src.slice(src.indexOf('const s = await readRemoteSettings(profileDir)'), src.indexOf('if (s.enabled || s.phones) remoteIdentity ='))
    expect(read).toMatch(/const before = \{ open: remoteAccess\.computers\(\), limits: runtimeLimits \}/)
    expect(read).toMatch(/runtimeLimits = limitsOf\(s\.limits\)/)
    expect(read).toMatch(/if \(holdRulesChanged\(before, \{ open: remoteAccess\.computers\(\), limits: runtimeLimits \}\)\) wiring\?\.driving\.kick\('the limits changed'\)/)
    expect(read.indexOf('const before =')).toBeLessThan(read.indexOf('remoteAccess.apply(s)'))
  })
  it('hands the orchestration server the overview, the status facts and the note of who asked for a session', () => {
    const made = src.slice(src.indexOf('const orch = createHostOrch({'))
    expect(made).toMatch(/^const orch = createHostOrch\(\{\s*profileDir,\s*overview,/)
    expect(made).toMatch(/statusFacts: async \(\) => \(\{ disk: await overviewSampler\.disk\(\), ffprobe: await ffprobeFound\(\), memory: await overviewSampler\.memory\(\) \}\)/)
    expect(made).toMatch(/noteSessionStarter: \(id, by\) => sessionStarters\.note\(id, by\)/)
  })
})

// Remote status real check, finding B: the Host's server runs are stopped with the tree ender
describe('the Host stops a server run with everything it started', () => {
  it('hands the server runs the tree ender', () => {
    expect(src).toContain("import { endRunTree } from './runs/endRun'")
    expect(src).toMatch(/createServerRuns\(\{[^}]*\n    endTree: endRunTree,/)
  })
})

describe('the live Linux reader asks the machine for its units', () => {
  it('hands the reader getconf', () => {
    const live = readFileSync(path.join(__dirname, 'overview', 'live.ts'), 'utf8')
    expect(live).toContain('units: () => linuxUnits(execTextWithin(PS_TIMEOUT_MS))')
  })
})
