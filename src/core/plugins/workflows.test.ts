// PE-C (trust root design, "The registry repository" and "App CI hardening"; spec §4.4, PE-T23): the registry template's
// workflows keep secrets and signing rights out of reach of a pull request's code, and the app's own workflows read only
// unless a job must write. Read from the files, as GitHub reads them.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const text = (f: string): string => readFileSync(path.join(root, f), 'utf8')
type Step = { if?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, unknown> }
type Job = { permissions?: unknown; environment?: unknown; if?: string; uses?: string; steps?: Step[] }
type Workflow = { on: unknown; permissions?: unknown; jobs: Record<string, Job> }
const workflow = (f: string): Workflow => parse(text(f)) as Workflow
const triggers = (w: Workflow): string[] => (typeof w.on === 'string' ? [w.on] : Array.isArray(w.on) ? (w.on as string[]) : Object.keys(w.on as object))
const steps = (w: Workflow): Step[] => Object.values(w.jobs).flatMap((j) => j.steps ?? [])
const uses = (w: Workflow): string[] => [...Object.values(w.jobs).flatMap((j) => (j.uses ? [j.uses] : [])), ...steps(w).flatMap((s) => (s.uses ? [s.uses] : []))]
const runs = (w: Workflow): string => steps(w).map((s) => s.run ?? '').join('\n')
const REGISTRY = 'examples/plugin-registry/.github/workflows/'

describe('the registry template’s workflows (PE-T23)', () => {
  it('validates pull requests read-only, with no secret, using tooling pinned to a commit', () => {
    const w = workflow(`${REGISTRY}validate.yml`)
    expect(triggers(w)).toEqual(['pull_request'])
    expect(w.permissions).toEqual({ contents: 'read' })
    for (const [name, job] of Object.entries(w.jobs)) expect(job.permissions, name).toBeUndefined()
    expect(text(`${REGISTRY}validate.yml`)).not.toMatch(/secrets\.|pull_request_target/)
    const tooling = steps(w).find((s) => s.with?.repository === 'parsingk/astera')
    expect(String(tooling?.with?.ref)).toMatch(/^[0-9a-f]{40}$/)
    expect(tooling?.with?.['persist-credentials']).toBe(false)
    expect(runs(w)).toMatch(/registry-validate[^\n]*--official/)
    expect(runs(w)).toContain('--previous')
    expect(runs(w)).toContain('--same-stamp')
    expect(runs(w)).toMatch(/registry-validate[^\n]*--key-list registry\/keys\.json/)
  })

  it('signs only when started by hand on main, in the catalog-signing environment, with the catalog key its only secret', () => {
    const w = workflow(`${REGISTRY}sign.yml`)
    expect(triggers(w)).toEqual(['workflow_dispatch'])
    expect(w.permissions).toEqual({})
    const sign = w.jobs.sign
    expect(sign.environment).toBe('catalog-signing')
    expect(sign.permissions).toEqual({ contents: 'write' })
    expect(sign.if).toContain('refs/heads/main')
    expect([...new Set(text(`${REGISTRY}sign.yml`).match(/secrets\.[A-Za-z_]+/g))]).toEqual(['secrets.CATALOG_SIGNING_KEY'])
    expect(runs(w)).toContain('registry-stamp')
    expect(runs(w)).toMatch(/registry-sign[^\n]*--reviewed/)
    expect(runs(w)).toMatch(/registry-sign[^\n]*--key-list keys\.json/)
    expect(Object.values(w.jobs).some((j) => j.uses === './.github/workflows/pages.yml')).toBe(true)
  })

  // Final review m12: no write token sits on disk while the tooling builds; only the step that pushes is given it
  it('gives the push token to the commit step alone', () => {
    const sign = workflow(`${REGISTRY}sign.yml`).jobs.sign
    const checkout = (sign.steps ?? []).find((s) => s.with?.path === 'registry')
    expect(checkout?.with?.['persist-credentials']).toBe(false)
    const holders = (sign.steps ?? []).filter((s) => JSON.stringify(s).includes('github.token'))
    expect(holders).toHaveLength(1)
    expect(holders[0].run).toContain('git push')
  })

  it('deploys only the four signed files', () => {
    const w = workflow(`${REGISTRY}pages.yml`)
    expect(triggers(w).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
    expect(w.permissions).toEqual({})
    expect(runs(w).match(/^\s*cp\b.*$/gm)?.map((l) => l.trim())).toEqual(['cp index.json index.json.sig keys.json keys.json.sig _site/'])
  })

  // The first signing run failed here: the tooling's build checks its dependency patches, which an install with
  // scripts off does not apply. Both workflows apply them, and only them, before building
  it('builds the pinned tooling with install scripts off and its dependency patches applied', () => {
    for (const f of ['validate.yml', 'sign.yml']) {
      const build = steps(workflow(`${REGISTRY}${f}`)).find((s) => s.run?.includes('electron-vite build'))?.run ?? ''
      expect(build, f).toMatch(/npm ci --ignore-scripts\s+(#[^\n]*\n\s*)?npx patch-package\s+npx electron-vite build/)
    }
  })

  it('pins every action it uses by a commit SHA', () => {
    for (const f of ['validate.yml', 'sign.yml', 'pages.yml'])
      for (const u of uses(workflow(`${REGISTRY}${f}`))) if (!u.startsWith('./')) expect(u, `${f}: ${u}`).toMatch(/@[0-9a-f]{40}$/)
  })
})

describe('the app’s own workflows (spec §4.4)', () => {
  it('CI and the Linux package read only', () => {
    expect(workflow('.github/workflows/ci.yml').permissions).toEqual({ contents: 'read' })
    expect(workflow('.github/workflows/linux-package.yml').permissions).toEqual({ contents: 'read' })
  })

  // The attest job signs statements about the files (release checks design §5.9): it may not write to the repository, and
  // it runs nothing but GitHub's own actions and one line of shell beside that right
  it('the release grants writing to the repository to the publish job alone, and signing to the attest job alone', () => {
    const w = workflow('.github/workflows/release.yml')
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(w.jobs.publish.permissions).toEqual({ contents: 'write' })
    expect(w.jobs.windows.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(w.jobs.attest.permissions).toEqual({ actions: 'read', 'id-token': 'write', attestations: 'write' })
    for (const s of w.jobs.attest.steps ?? []) expect(s.uses ?? 'run').toMatch(/^(actions\/(download-artifact|attest)@v\d+|run)$/)
    for (const [name, job] of Object.entries(w.jobs))
      if (name !== 'publish' && name !== 'attest') expect(Object.values((job.permissions ?? {}) as Record<string, string>), name).not.toContain('write')
  })

  // The app's whole flow on a remote (remote verification design §5): before every merge, and not in a release, which
  // builds what was merged. Nothing it runs on may see a secret or keep the checkout's token
  it('CI plays the app on a remote on three systems, on macOS only when started by hand, a release does not, and what fails leaves its logs', () => {
    const ci = workflow('.github/workflows/ci.yml')
    const linux = workflow('.github/workflows/linux-package.yml')
    const on = linux.on as Record<'workflow_call' | 'workflow_dispatch', { inputs?: Record<string, { type: string; default: boolean }> }>
    for (const how of ['workflow_call', 'workflow_dispatch'] as const) expect(on[how].inputs?.app, how).toMatchObject({ type: 'boolean', default: false })
    expect((ci.jobs['linux-package'] as Job & { with?: unknown }).with).toEqual({ app: true })
    expect(text('.github/workflows/release.yml')).not.toMatch(/^\s+app:/m)

    const plays = (job: Job | undefined, system: string): Step | undefined => (job?.steps ?? []).find((s) => s.run?.includes(`scripts/app-check/flow.mjs --on ${system}`))
    const app = linux.jobs['app-linux'] as Job & { 'timeout-minutes'?: number }
    expect(app.if).toBe('inputs.app')
    expect(app['timeout-minutes']).toBeGreaterThan(0)
    expect(plays(app, 'linux')).toBeDefined()
    const windows = linux.jobs['windows-client']
    expect(plays(windows, 'windows')?.if).toBe('inputs.app')
    // The Ubuntu that the command line's check used is left up for the app's
    expect((windows?.steps ?? []).find((s) => s.run?.includes('release-check/windows.mjs'))?.run).toContain('--keep')
    const macApp = ci.jobs['app-macos']
    const mac = plays(macApp, 'macos') as Step & { 'timeout-minutes'?: number }
    expect(macApp.if).toBe("github.event_name == 'workflow_dispatch'")
    expect(mac['timeout-minutes']).toBeGreaterThan(0)
    for (const job of [app, windows, macApp]) {
      const kept = (job?.steps ?? []).filter((s) => s.uses?.startsWith('actions/upload-artifact@'))
      expect(kept.length).toBeGreaterThan(0)
      for (const s of kept) {
        expect(s.if).toMatch(/^failure\(\)/)
        expect(s.with?.['retention-days']).toBe(7)
      }
    }
    for (const job of [app, windows, macApp, ci.jobs.build]) expect((job?.steps ?? []).find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials']).toBe(false)
  })

  it('the release refuses a build whose trust root still holds test keys', () => {
    expect(runs(workflow('.github/workflows/release.yml'))).toContain('node scripts/check-trust-root.mjs')
  })
})

/** Whether GitHub fires a push filter of tag patterns on `tag`: `*` is any run without `/`, `**` any run, `+` one or
 *  more of the character or class before it, `?` zero or one of it, and a pattern starting with `!` takes back what
 *  the patterns before it matched. */
function fires(patterns: string[], tag: string): boolean {
  const regex = (glob: string): RegExp => {
    let out = ''
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i]
      if (c === '*') {
        if (glob[i + 1] === '*') {
          out += '.*'
          i++
        } else out += '[^/]*'
      } else if (c === '[') {
        const end = glob.indexOf(']', i)
        out += glob.slice(i, end + 1)
        i = end
      } else if (c === '+' || c === '?') out += c
      else out += c.replace(/[.^$|(){}\\]/g, '\\$&')
    }
    return new RegExp(`^${out}$`)
  }
  let fired = false
  for (const p of patterns) {
    if (p.startsWith('!')) {
      if (regex(p.slice(1)).test(tag)) fired = false
    } else if (regex(p).test(tag)) fired = true
  }
  return fired
}
const tagsOf = (f: string): string[] => ((workflow(f).on as { push: { tags: string[] } }).push.tags)

describe('the official plugin release (PE-F batch A)', () => {
  // PE-J design §3: the compatibility smoke reads only, is called from CI and before a plugin release, and never counts a
  // release it could not install into as passed
  it('runs the plugin compatibility smoke from CI and before a plugin release, reading only, with no secret', () => {
    const ci = workflow('.github/workflows/ci.yml')
    expect(ci.jobs['plugin-compat']?.uses).toBe('./.github/workflows/plugin-compat.yml')
    expect(Object.keys(ci.jobs)).toEqual(['build', 'app-macos', 'linux-package', 'plugin-compat'])
    // Final review I4: only in a CI run started by hand, never on a pull request or a push to main (the design: it does
    // not run on every push; before a release its tag cells are red by design)
    expect(ci.jobs['plugin-compat']?.if).toBe("github.event_name == 'workflow_dispatch'")
    const w = workflow('.github/workflows/plugin-compat.yml')
    const on = w.on as { workflow_call?: { inputs?: Record<string, unknown> }; workflow_dispatch?: { inputs?: Record<string, unknown> } }
    expect(Object.keys(on.workflow_call?.inputs ?? {})).toEqual(['plugin'])
    expect(Object.keys(on.workflow_dispatch?.inputs ?? {})).toEqual(['plugin'])
    expect(w.permissions).toEqual({ contents: 'read' })
    for (const [name, job] of Object.entries(w.jobs)) expect(job.permissions, name).toEqual({ contents: 'read' })
    expect(text('.github/workflows/plugin-compat.yml')).not.toMatch(/secrets\.|github\.token/)
    // Final review M2: neither job can hold a runner for GitHub's six hours
    for (const name of ['pack', 'smoke']) expect((w.jobs[name] as Job & { 'timeout-minutes'?: number })['timeout-minutes'], name).toBeGreaterThan(0)
    const steps = (w.jobs.smoke?.steps ?? []).map((s) => s.run ?? '').join('\n')
    expect(steps).toMatch(/plugin-smoke\.mjs" --cli out\/main\/cli\.js --packages/)
    expect(steps).toMatch(/npm version "\$MIN" --no-git-tag-version/)
    expect(steps).toMatch(/develop built as \$MIN/)
  })

  it('fails a compatibility cell whose Astera release does not exist rather than skipping it', () => {
    const smoke = workflow('.github/workflows/plugin-compat.yml').jobs.smoke
    const exists = (smoke?.steps ?? []).find((s) => (s.run ?? '').includes('ls-remote'))
    expect(exists?.run).toMatch(/not run: \$TAG is not released/)
    expect(exists?.run).toMatch(/exit 1/)
    // Final review M7: only ls-remote's exit 2 says the tag is missing; another failure says the check could not be made
    expect(exists?.run).toMatch(/-eq 2/)
    expect(exists?.run).toMatch(/could not check whether \$TAG exists/)
    expect(JSON.stringify(smoke)).not.toMatch(/continue-on-error/)
  })

  it('releases an official plugin only from a plugin tag, never as latest, from tested source on develop', () => {
    const w = workflow('.github/workflows/plugin-release.yml')
    const on = w.on as { push: { tags: string[] }; workflow_dispatch?: { inputs?: Record<string, unknown> } }
    expect(on.push.tags).toEqual(['plugin-*-v[0-9]+.[0-9]+.[0-9]+', '!plugin-sdk-v*'])
    expect(Object.keys(on.workflow_dispatch?.inputs ?? {})).toEqual(['plugin'])
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(Object.keys(w.jobs)).toEqual(['build', 'compat', 'release'])
    const { build, compat, release } = w.jobs as Record<string, Job & { needs?: string | string[]; with?: Record<string, unknown> }>
    const runsOf = (j: Job): string => (j.steps ?? []).map((s) => s.run ?? '').join('\n')

    // The build reads only: it installs and runs the app's dependencies, the plugin's build and its tests
    expect(build.permissions).toEqual({ contents: 'read' })
    expect(build.steps?.find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials']).toBe(false)
    const b = runsOf(build)
    expect(b).toMatch(/plugin-release-target\.mjs --tag "\$GITHUB_REF_NAME"/)
    expect(b).toMatch(/plugin-release-target\.mjs --plugin/)
    expect(b).toMatch(/merge-base --is-ancestor "\$GITHUB_SHA" origin\/develop/)
    expect(b).toMatch(/npm ci/)
    expect(b).toMatch(/npx vitest run "plugins\/\$\{?\w+/)
    expect(b).toMatch(/plugins validate/)
    expect(b).toMatch(/plugins pack/)
    expect(b).toMatch(/sha256sum/)
    expect(build.steps?.some((s) => s.uses?.startsWith('actions/upload-artifact@'))).toBe(true)
    expect(JSON.stringify(build)).not.toContain('github.token')

    // PE-J design §3: the plugin's compatibility smoke runs before the release, which waits for it
    expect(compat.uses).toBe('./.github/workflows/plugin-compat.yml')
    expect(compat.needs).toBe('build')
    expect(compat.with).toEqual({ plugin: '${{ needs.build.outputs.dir }}' })

    // The release writes, for a tag only, from the build's tarball: no checkout, no install, nothing of the repository runs
    expect(release.needs).toEqual(['build', 'compat'])
    expect(release.if).toBe("github.event_name == 'push'")
    expect(release.permissions).toEqual({ contents: 'write' })
    expect(release.steps?.some((s) => s.uses?.startsWith('actions/checkout@'))).toBe(false)
    expect(release.steps?.some((s) => s.uses?.startsWith('actions/download-artifact@'))).toBe(true)
    const r = runsOf(release)
    expect(r).not.toMatch(/\bnpm\b|\bnpx\b|\bnode\b/)
    expect(r).toMatch(/gh release create[^\n]*--repo "\$GITHUB_REPOSITORY"[^\n]*--verify-tag[^\n]*--latest=false/)
    expect(r).toMatch(/releases\/latest/)
    expect(r).toContain(String.raw`^v[0-9]+\.[0-9]+\.[0-9]+$`)
  })

  it('the app’s release and the package publish never fire on a plugin tag, and a plugin release never fires on theirs', () => {
    const plugin = tagsOf('.github/workflows/plugin-release.yml')
    const app = tagsOf('.github/workflows/release.yml')
    const packages = tagsOf('.github/workflows/publish-packages.yml')
    for (const tag of ['plugin-sonarqube-check-v0.1.0', 'plugin-mermaid-editor-v0.1.0', 'plugin-http-client-v1.20.3']) {
      expect(fires(plugin, tag), tag).toBe(true)
      expect(fires(app, tag), tag).toBe(false)
      expect(fires(packages, tag), tag).toBe(false)
    }
    for (const tag of ['plugin-sdk-v0.3.2', 'client-v0.1.1', 'v1.5.7', 'plugin-sonarqube-check-v0.1']) expect(fires(plugin, tag), tag).toBe(false)
    // The matcher reads the patterns as GitHub does
    expect(fires(app, 'v1.5.7')).toBe(true)
    expect(fires(packages, 'plugin-sdk-v0.3.2')).toBe(true)
  })
})
