// Text guard for src/main/ipc.ts, the same kind as ipcConvergenceWiring.test.ts: ipc.ts has no unit
// tests of its own, so this is the only place that can see what `installStubsForCurrentToggles`
// builds its list from.
//
// **Why it matters (design R2.2).** The app and `astera skills install` must install the same set of
// skills behind the same gates, and they do only because both build from `skillStubs()` in stub.ts.
// An inline list reintroduced here would compile, pass every other test, and quietly let the two
// drift apart.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ipcSource = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../ipc.ts'), 'utf8')

/** The function's text, comments removed so a comment cannot satisfy the checks. Throws when the
 *  markers move rather than silently scanning the wrong span. */
function installerBody(): string {
  const startMarker = 'const installStubsForCurrentToggles = (): void => {'
  const start = ipcSource.indexOf(startMarker)
  if (start < 0) throw new Error('installStubsForCurrentToggles not found in ipc.ts')
  const end = ipcSource.indexOf('\n  }\n', start)
  if (end < 0) throw new Error('end of installStubsForCurrentToggles not found in ipc.ts')
  return ipcSource
    .slice(start, end)
    .split('\n')
    .map((line) => {
      const at = line.indexOf('//')
      return at === -1 ? line : line.slice(0, at)
    })
    .join('\n')
}

describe('ipc.ts skill stub wiring (source guard)', () => {
  it('installStubsForCurrentToggles builds its list from skillStubs()', () => {
    const body = installerBody()
    expect(body).toMatch(/skillStubs\(\s*orch\.skillsPath\s*,/)
    expect(body).toMatch(/\.filter\(\s*\(s\)\s*=>\s*s\.enabled\s*\)/)
  })

  // Agent Control Plane release 1 (inventory §4): a new account used to wait for the next app start for its skills
  it('installs the skills and syncs the shared extensions when an account is added', () => {
    const after = ipcSource.slice(ipcSource.indexOf('const syncExtensionsAfter = (what: string): void => {'), ipcSource.indexOf("ipcMain.handle('accounts.create'"))
    expect(after).toMatch(/const afterAccountAdded = \(\): void => \{/)
    expect(after).toMatch(/installStubsForCurrentToggles\(\)/)
    expect(after).toMatch(/cmd: 'extensions-sync'/)
    expect(after).toMatch(/syncExtensionsAfter\('an account was added'\)/)
    for (const channel of ['accounts.create', 'accounts.import']) {
      const start = ipcSource.indexOf(`ipcMain.handle('${channel}'`)
      expect(ipcSource.slice(start, ipcSource.indexOf('})', start))).toMatch(/afterAccountAdded\(\)/)
    }
  })

  // Codex plugin sharing C6: the import keeps the target's plugin tables, and the Host then brings that account in line
  it('asks the Host to sync the shared extensions after a settings import into a Codex account', () => {
    const start = ipcSource.indexOf("ipcMain.handle('accounts.syncSettings'")
    expect(start).toBeGreaterThan(-1)
    const handler = ipcSource.slice(start, ipcSource.indexOf('\n  })\n', start))
    expect(handler).toMatch(/core\.accountSyncSettings\(id\)/)
    expect(handler).toMatch(/r\.ok\s*&&\s*providerOf\(core\.accounts\.get\(id\)\)\s*===\s*'codex'/)
    expect(handler).toMatch(/syncExtensionsAfter\('a settings import'\)/)
  })

  it('names no stub file or skill directory of its own', () => {
    const body = installerBody()
    for (const name of ['-stub.md', 'astera-orchestration', 'astera-task', 'astera-browser', 'astera-handoff', 'astera-app', 'astera-plugin-authoring'])
      expect(body.includes(name), `${name} appears in installStubsForCurrentToggles`).toBe(false)
  })
})
