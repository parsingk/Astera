// Releasing an official plugin (docs/releasing.md, "Releasing an official plugin"): a tag names the plugin's folder and
// its version, and the release notes are its CHANGELOG's section for that version.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeFixture } from '../src/core/testFixtures'
import { pluginDryRunTarget, pluginNotes, pluginReleaseTarget } from './plugin-release-target.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const script = path.join(here, 'plugin-release-target.mjs')
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
const read = (dir) => (dir === 'sonarqube-check' ? { name: '@astera-app/sonarqube-check', version: '0.1.0' } : null)

describe('pluginReleaseTarget', () => {
  it('reads a plugin tag as its folder and version', () => {
    expect(pluginReleaseTarget('plugin-sonarqube-check-v0.1.0', read)).toEqual({
      dir: 'sonarqube-check',
      name: '@astera-app/sonarqube-check',
      version: '0.1.0',
      asset: 'sonarqube-check-0.1.0.tgz'
    })
  })

  it('refuses a tag naming no plugin folder, another version, or the SDK’s tags', () => {
    expect(() => pluginReleaseTarget('plugin-nope-v0.1.0', read)).toThrow(/plugin-nope-v0\.1\.0 names no plugin under plugins\//)
    expect(() => pluginReleaseTarget('plugin-sonarqube-check-v0.2.0', read)).toThrow(
      'plugin-sonarqube-check-v0.2.0 does not match plugins/sonarqube-check/package.json (0.1.0): push plugin-sonarqube-check-v0.1.0, or change its version first'
    )
    for (const tag of ['plugin-sdk-v0.3.2', 'v1.5.7', 'client-v0.1.1', 'plugin-sonarqube-check-v0.1', 'plugin-sonarqube-check-v0.1.0-beta.1', 'plugin--v0.1.0', 'plugin-../x-v0.1.0']) {
      expect(() => pluginReleaseTarget(tag, read), tag).toThrow()
    }
  })

  it('never takes the SDK’s tag, even with a folder of that name, nor a package outside the official scope', () => {
    const any = (dir) => ({ name: `@astera-app/${dir}`, version: '0.3.2' })
    expect(() => pluginReleaseTarget('plugin-sdk-v0.3.2', any)).toThrow(/names no plugin/)
    expect(pluginDryRunTarget('mermaid-editor', any)).toMatchObject({ name: '@astera-app/mermaid-editor' })
    const stray = () => ({ name: 'mermaid-editor', version: '0.3.2' })
    expect(() => pluginReleaseTarget('plugin-mermaid-editor-v0.3.2', stray)).toThrow(
      'plugins/mermaid-editor/package.json names mermaid-editor: an official plugin is @astera-app/mermaid-editor'
    )
    expect(() => pluginDryRunTarget('mermaid-editor', stray)).toThrow(/an official plugin is @astera-app\/mermaid-editor/)
  })

  it('reads the real plugins folder', () => {
    const version = JSON.parse(readFileSync(path.join(here, '../plugins/sonarqube-check/package.json'), 'utf8')).version
    expect(pluginReleaseTarget(`plugin-sonarqube-check-v${version}`)).toMatchObject({ dir: 'sonarqube-check', name: '@astera-app/sonarqube-check', version })
    expect(() => pluginReleaseTarget('plugin-nope-v0.1.0')).toThrow(/names no plugin/)
  })
})

describe('pluginNotes', () => {
  it('takes the release notes from the CHANGELOG section of that version', () => {
    const changelog = '# Changelog\n\n## 0.2.0\n\nB\n\n## 0.1.0\n\nA\nand more.\n'
    expect(pluginNotes(changelog, '0.1.0')).toBe('A\nand more.')
    expect(pluginNotes(changelog, '0.2.0')).toBe('B')
    expect(pluginNotes(changelog.replace(/\n/g, '\r\n'), '0.2.0')).toBe('B')
    expect(() => pluginNotes(changelog, '0.3.0')).toThrow(/## 0\.3\.0/)
    expect(() => pluginNotes('## 0.1.0\n\n## 0.0.9\n\nx\n', '0.1.0')).toThrow(/## 0\.1\.0/)
    expect(() => pluginNotes('## 0.1.00\n\nx\n', '0.1.0')).toThrow()
  })
})

describe('plugin-release-target.mjs', () => {
  it('writes the outputs for $GITHUB_OUTPUT and the notes to a file, by tag or by folder', async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'astera-plugin-release-'))
    try {
      const pkg = JSON.parse(readFileSync(path.join(here, '../plugins/sonarqube-check/package.json'), 'utf8'))
      const notes = path.join(work, 'notes.md')
      const byTag = run('--tag', `plugin-sonarqube-check-v${pkg.version}`, '--notes-out', notes)
      expect(byTag.status, byTag.stderr).toBe(0)
      expect(byTag.stdout).toBe(`dir=sonarqube-check\nname=@astera-app/sonarqube-check\nversion=${pkg.version}\nasset=sonarqube-check-${pkg.version}.tgz\n`)
      expect(readFileSync(notes, 'utf8').trim()).not.toBe('')
      const byFolder = run('--plugin', 'sonarqube-check', '--notes-out', notes)
      expect(byFolder.stdout).toBe(byTag.stdout)
      const wrong = run('--tag', 'plugin-sdk-v0.3.2', '--notes-out', notes)
      expect(wrong.status).toBe(1)
      expect(wrong.stdout).toBe('')
      expect(run('--tag', `plugin-sonarqube-check-v${pkg.version}`).status).toBe(1)
    } finally {
      await removeFixture(work)
    }
  })
})
