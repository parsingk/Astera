import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_SERVED_CAPABILITIES, parseManifest } from '../core/plugins/manifest'
import { AGENTS_MIN_ASTERA } from '../core/plugins/agentDeclarations'
import { checkPluginFolder } from '../host/plugins/folderCheck'
import { PLUGIN_TEMPLATES, pluginTemplate as templateWith } from './pluginTemplates'

// Phase 2 step 4a (spec E4 init): the four templates, UI only, a Host plugin, a completion check and a job source, each
// the smallest plugin of its kind that installs, in plain JavaScript with no dependency.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sdkVersion = (JSON.parse(readFileSync(path.join(repo, 'packages/plugin-sdk/package.json'), 'utf8')) as { version: string }).version
const pluginTemplate = (kind: (typeof PLUGIN_TEMPLATES)[number], name: string): Record<string, string> =>
  templateWith(kind, name, { id: 'Apache-2.0', year: 2026 })
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-templates-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const write = async (files: Record<string, string>, at: string): Promise<void> => {
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(at, rel)), { recursive: true })
    await fs.writeFile(path.join(at, rel), body)
  }
}

describe('plugin templates', () => {
  it('has the four the spec names, an agent tool plugin, and two that add an agent', () => {
    expect([...PLUGIN_TEMPLATES]).toEqual(['ui', 'host', 'check', 'source', 'tools', 'agent', 'adapter'])
  })

  for (const kind of PLUGIN_TEMPLATES) {
    it(`${kind}: installs as written, named as asked, with a README`, async () => {
      const files = pluginTemplate(kind, '@acme/my-plugin')
      const at = path.join(dir, kind)
      await write(files, at)
      const r = await checkPluginFolder(at, { version: '1.6.0', capabilities: PLUGIN_SERVED_CAPABILITIES })
      expect(r.problems).toEqual([])
      // Nor a warning: the license checks validate makes are met as written
      expect(r.warnings).toEqual([])
      expect(r.plugin).toMatchObject({ name: '@acme/my-plugin', version: '0.1.0', trust: kind === 'ui' ? 'restricted-ui' : 'trusted' })
      expect(Object.keys(files)).toContain('README.md')
      // No dependency to install: the folder installs as it is
      expect(JSON.parse(files['package.json']).dependencies).toBeUndefined()
    })

    it(`${kind}: pins the SDK the Astera build was made with, as a devDependency only`, () => {
      const pkg = JSON.parse(pluginTemplate(kind, 'x')['package.json'])
      expect(pkg.devDependencies).toEqual({ '@astera-app/plugin-sdk': sdkVersion })
      expect(pkg.dependencies).toBeUndefined()
    })
  }

  it("writes Apache-2.0 by default: the repository's own LICENSE, its appendix left as the standard text has it", () => {
    const files = pluginTemplate('host', 'x')
    expect(JSON.parse(files['package.json']).license).toBe('Apache-2.0')
    const own = readFileSync(path.join(repo, 'LICENSE'), 'utf8').replace(/^ {3}Copyright \d{4} .+$/m, '   Copyright [yyyy] [name of copyright owner]')
    expect(files.LICENSE).toBe(own)
    expect(files.LICENSE).not.toMatch(/parsingk/)
  })

  it('writes MIT with the holder and year', () => {
    const files = templateWith('host', 'x', { id: 'MIT', holder: 'Ada', year: 2026 })
    expect(JSON.parse(files['package.json']).license).toBe('MIT')
    expect(files.LICENSE.startsWith('MIT License\n\nCopyright (c) 2026 Ada\n')).toBe(true)
    expect(files.LICENSE).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND')
  })

  it('still installs after npm install put the SDK in node_modules', async () => {
    const at = path.join(dir, 'installed')
    await write(pluginTemplate('host', 'x'), at)
    await write({ 'package.json': JSON.stringify({ name: '@astera-app/plugin-sdk', version: sdkVersion }), 'dist/index.d.ts': 'export {}\n' }, path.join(at, 'node_modules', '@astera-app', 'plugin-sdk'))
    const r = await checkPluginFolder(at, { version: '1.6.0', capabilities: PLUGIN_SERVED_CAPABILITIES })
    expect(r.problems).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it("types the UI template's page from the panel entry point", () => {
    expect(pluginTemplate('ui', 'x')['ui/panel.js'].startsWith('// @ts-check\n/// <reference types="@astera-app/plugin-sdk/panel" />\n')).toBe(true)
  })

  it('gives each kind its own capability and nothing it does not need', () => {
    const manifest = (kind: (typeof PLUGIN_TEMPLATES)[number]) => {
      const parsed = parseManifest(JSON.parse(pluginTemplate(kind, 'my-plugin')['package.json']))
      if (!parsed.ok) throw new Error(parsed.problems.join('; '))
      return parsed.manifest
    }
    expect(manifest('ui').contributes.panels).toEqual([{ id: 'main', title: 'My plugin' }])
    expect(manifest('ui').contributes.commands).toEqual([{ id: 'open', title: 'Open My plugin', panel: 'main' }])
    expect(manifest('host').permissions).toEqual(['projects.read'])
    expect(manifest('check')).toMatchObject({ capabilities: ['completion-check'], permissions: [] })
    expect(manifest('source')).toMatchObject({ capabilities: ['job-source'], permissions: [] })
    expect(manifest('tools')).toMatchObject({ capabilities: ['agent-tool'], permissions: [] })
    expect(manifest('tools').agentTools?.map((t) => [t.name, t.effect])).toEqual([['greet', 'read']])
    // Provider plugin SDK §9: an agent on a program of its own, and one whose adapter is a script in the plugin
    for (const kind of ['agent', 'adapter'] as const)
      expect(manifest(kind), kind).toMatchObject({ apiVersion: '2', permissions: ['agents.register'], capabilities: [], trust: 'trusted' })
    expect(manifest('agent').contributes.agents).toEqual([
      { id: 'main', name: 'My plugin', publisher: 'My plugin', command: 'my-plugin', version: { args: ['--version'] }, roles: ['interactive', 'worker'], acp: { args: ['acp'] } }
    ])
    expect(manifest('adapter').contributes.agents).toEqual([{ id: 'main', name: 'My plugin', publisher: 'My plugin', script: 'agent.mjs', roles: ['interactive'], acp: { args: [] } }])
  })

  // A plugin that declares agents leaves out every Astera before the first that runs them
  it('gives the agent templates the Astera that runs declared agents', () => {
    for (const kind of ['agent', 'adapter'] as const) expect(JSON.parse(pluginTemplate(kind, 'x')['package.json']).engines, kind).toEqual({ astera: `>=${AGENTS_MIN_ASTERA}` })
  })

  it("writes the Echo sample's adapter as the adapter template's script, byte for byte", () => {
    const echo = readFileSync(path.join(repo, 'examples/plugins/echo-adapter/dist/echo.mjs'), 'utf8')
    expect(pluginTemplate('adapter', 'x')['agent.mjs']).toBe(echo)
  })

  it('keeps every page and script of the UI template to what a plugin page may do', () => {
    const files = pluginTemplate('ui', 'my-plugin')
    expect(files['ui/index.html']).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/)
    expect(files['ui/index.html']).not.toMatch(/\son[a-z]+=/i)
    // The page's own files: the LICENSE names its address as text, which no page loads
    for (const [rel, text] of Object.entries(files)) if (rel.startsWith('ui/')) expect(text).not.toMatch(/https?:\/\/(?!localhost)/)
    expect(files['ui/panel.js']).toContain('window.astera.context()')
    expect(files['ui/panel.css']).toMatch(/color-scheme: dark;/)
    // Plugin panel theme design: the page draws from the theme Astera hands it, never the system's colours
    for (const v of ['--astera-bg', '--astera-text', '--astera-accent', '--astera-accent-ink', '--astera-font-sans', '--astera-radius'])
      expect(files['ui/panel.css'], v).toContain(`var(${v},`)
    expect(files['ui/panel.css']).not.toMatch(/Canvas|GrayText/)
    expect(files['ui/panel.css']).toContain('var(--astera-tracking,')
    expect(files['ui/panel.css']).toContain('button:focus-visible')
    expect(files['ui/panel.css']).toContain('var(--astera-ring,')
  })
})
