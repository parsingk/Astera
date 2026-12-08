// `astera plugins guide` (PE-B part 4): the plugin authoring guide, and with --api the plugin SDK reference, read from the
// installed Astera's skills folder as the other guides are. docs/plugin-api.md is the reference's one source: the package
// ships it beside the guides, and a development tree, where it is not copied there, reads it from docs/.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readGuide, resolveGuidePath } from './run'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('astera plugins guide', () => {
  it('resolves the authoring guide beside the other guides', () => {
    expect(resolveGuidePath({ args: {}, env: {}, bundled: '/x/skills', guide: 'plugin-authoring' })).toEqual({
      ok: true,
      path: path.join('/x/skills', 'plugin-authoring-guide.md')
    })
  })

  it('resolves the reference in the skills folder when it is there', () => {
    expect(resolveGuidePath({ args: {}, env: {}, bundled: '/x/skills', guide: 'plugin-api', exists: () => true })).toEqual({
      ok: true,
      path: path.join('/x/skills', 'plugin-api.md')
    })
  })

  it('falls back to docs/ in a development tree, where the reference is not copied beside the guides', () => {
    const inTree = path.resolve('/repo/docs/plugin-api.md')
    const r = resolveGuidePath({ args: {}, env: {}, bundled: '/repo/resources/skills', guide: 'plugin-api', exists: (p) => p === inTree })
    expect(r).toEqual({ ok: true, path: inTree })
  })

  // Final review I2: a package missing its copy named a docs/ path no package has; it names the path the package should hold
  it('names the packaged reference when it is missing, never a docs/ path the package does not have', () => {
    const r = resolveGuidePath({ args: {}, env: {}, bundled: '/app/resources/skills', guide: 'plugin-api', exists: () => false })
    expect(r).toEqual({ ok: true, path: path.join('/app/resources/skills', 'plugin-api.md') })
  })

  it('takes ASTERA_SKILLS first inside a session, as the other guides do', () => {
    const r = resolveGuidePath({ args: {}, env: { ASTERA_SKILLS: '/s' }, bundled: '/b', guide: 'plugin-authoring' })
    expect(r).toEqual({ ok: true, path: path.join('/s', 'plugin-authoring-guide.md') })
  })

  it('names the file it could not read', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera guide '))
    try {
      const missing = path.join(dir, 'plugin-api.md')
      const r = readGuide(missing)
      expect(r.ok).toBe(false)
      expect(r.ok ? '' : r.error).toContain(missing)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the package ships the reference beside the guides', () => {
    const yml = readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/^ {2}- from: docs\/plugin-api\.md\r?\n {4}to: skills\/plugin-api\.md$/m)
  })

  // Final review recommendation: nothing ran a package's own copy; the Linux release build now checks it is the page
  it('the Linux release build checks the packaged reference is docs/plugin-api.md', () => {
    const wf = readFileSync(path.join(root, '.github', 'workflows', 'linux-package.yml'), 'utf8')
    expect(wf).toContain('cmp docs/plugin-api.md dist-installer/linux-unpacked/resources/skills/plugin-api.md')
  })

  it('run.ts answers plugins-guide before it looks for a Host', () => {
    const run = readFileSync(path.join(root, 'src', 'cli', 'run.ts'), 'utf8')
    const guide = run.indexOf("parsed.cmd === 'plugins-guide'")
    expect(guide).toBeGreaterThan(run.indexOf("parsed.cmd === 'app-help'"))
    // main's own lookup of the Host, a call with its options on the next lines (two helpers above make one-line calls)
    const lookup = run.indexOf('const { address, profileDir } = cliHostTarget({\n')
    expect(lookup).toBeGreaterThan(0)
    expect(guide).toBeLessThan(lookup)
  })
})

// Final review I2 of the panel theme work: an agent that writes a panel inside Astera reads these two, so they carry the
// theme variables and the clipboard method a page has
describe('what the authoring notes tell a panel author', () => {
  for (const file of ['resources/skills/plugin-authoring-guide.md', 'docs/plugin-authoring-agent.md'])
    it(`${file} names the theme variables, their event and the clipboard method`, () => {
      const text = readFileSync(path.join(root, file), 'utf8')
      for (const name of ['--astera-', 'PANEL_THEME_VARIABLES', 'astera:themechange', 'window.astera.clipboard.writeText']) expect(text, name).toContain(name)
    })
})
