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
type Step = { uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, unknown> }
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

  it('the release grants write to the publish job alone', () => {
    const w = workflow('.github/workflows/release.yml')
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(w.jobs.publish.permissions).toEqual({ contents: 'write' })
    expect(w.jobs.windows.permissions).toEqual({ contents: 'read', actions: 'read' })
    for (const [name, job] of Object.entries(w.jobs))
      if (name !== 'publish') expect(Object.values((job.permissions ?? {}) as Record<string, string>), name).not.toContain('write')
  })

  it('the release refuses a build whose trust root still holds test keys', () => {
    expect(runs(workflow('.github/workflows/release.yml'))).toContain('node scripts/check-trust-root.mjs')
  })
})
