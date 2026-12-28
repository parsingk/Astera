import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPluginFolder, sdkCopyWarning } from './folderCheck'
import { PLUGIN_SERVED_CAPABILITIES } from './manager'

// Phase 2 step 4a (spec E4 validate): a plugin folder checked the way an install checks it, every problem named by a code
// a program can read, the manifest field it is about, and the install's own sentence.
const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/plugins')
const host = { version: '1.6.0', capabilities: PLUGIN_SERVED_CAPABILITIES }
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-folder-check-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const uiPlugin = (over: Record<string, unknown> = {}) => ({
  name: 'hello',
  version: '0.1.0',
  license: 'MIT',
  astera: {
    apiVersion: '2',
    ui: 'ui/index.html',
    permissions: ['commands.register', 'panels.register'],
    contributes: { panels: [{ id: 'main', title: 'Main' }], commands: [{ id: 'open', title: 'Open', panel: 'main' }] }
  },
  ...over
})
/** A plugin folder from a package.json and its files. */
async function folder(pkg: unknown, files: Record<string, string> = { 'ui/index.html': '<!doctype html>', LICENSE: 'MIT License' }): Promise<string> {
  const f = path.join(dir, 'plugin')
  await fs.mkdir(f, { recursive: true })
  if (pkg !== undefined) await fs.writeFile(path.join(f, 'package.json'), typeof pkg === 'string' ? pkg : JSON.stringify(pkg))
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(f, rel)), { recursive: true })
    await fs.writeFile(path.join(f, rel), body)
  }
  return f
}
const codes = (r: { problems: { code: string }[] }): string[] => r.problems.map((p) => p.code)

describe('checkPluginFolder', () => {
  // PE-J design §4: an SDK copy the package carries and no shipped script imports is warned; the SDK's runtime code a
  // script does import is left alone
  describe('the SDK copy nothing imports (PE-J)', () => {
    const SDK = '@astera-app/plugin-sdk'
    const carried = { dependencies: { [SDK]: '0.4.0' }, bundleDependencies: [SDK] }
    const sdkFiles = { [`node_modules/${SDK}/package.json`]: JSON.stringify({ name: SDK, version: '0.4.0' }), [`node_modules/${SDK}/index.js`]: `export * from '${SDK}/panel'` }
    const base = { 'ui/index.html': '<!doctype html>', LICENSE: 'MIT License' }

    // Review Focus 2: a comment or a JSDoc type is not an import
    it('warns when the SDK is bundled and only a comment or a JSDoc type names it', async () => {
      const f = await folder(uiPlugin(carried), {
        ...base,
        ...sdkFiles,
        'ui/app.js': `/** @type {import('${SDK}').PluginDefinition} */\nconst p = {}\n// see require('${SDK}')\n/* import x from '${SDK}' */\nexport default p\n`
      })
      expect(await sdkCopyWarning(f)).toMatchObject({ code: 'SDK_UNUSED', message: expect.stringMatching(/devDependencies/) })
      expect((await checkPluginFolder(f, host)).warnings.map((w) => w.code)).toContain('SDK_UNUSED')
    })

    it('does not warn when a shipped script imports the SDK or its panel part', async () => {
      for (const body of [`import { definePlugin } from '${SDK}'\nexport default definePlugin({})\n`, `const panel = require("${SDK}/panel")\n`, `import '${SDK}'\n`, `const m = await import('${SDK}/panel')\n`]) {
        const f = await folder(uiPlugin(carried), { ...base, ...sdkFiles, 'ui/app.mjs': body })
        expect(await sdkCopyWarning(f), body).toBeNull()
      }
    })

    it('does not warn when the SDK is not bundled', async () => {
      expect(await sdkCopyWarning(await folder(uiPlugin({ devDependencies: { [SDK]: '0.4.0' } }), base))).toBeNull()
      expect(await sdkCopyWarning(await folder(uiPlugin({ dependencies: { [SDK]: '0.4.0' } }), base))).toBeNull()
    })

    // PE-J final review M2: a // or /* inside a string is not a comment; a panel page and a TypeScript entry count
    it('finds an import a string with // or /* sits before, in a page script by a node_modules path, and in a .ts file', async () => {
      const cases: Record<string, string>[] = [
        { 'ui/app.js': `"use strict";var r="a//b",s=require("${SDK}")\n` },
        { 'ui/app.js': `const g = "a/*"; import { definePlugin } from '${SDK}' // */\n` },
        { 'ui/index.html': `<!doctype html><script type="module">import { bridge } from '../node_modules/${SDK}/panel.js'</script>` },
        { 'ui/index.html': `<!doctype html><script src="../node_modules/${SDK}/panel.js"></script>` },
        { 'index.ts': `import { definePlugin } from '${SDK}'\nexport default definePlugin({})\n` }
      ]
      for (const files of cases) {
        const f = await folder(uiPlugin(carried), { ...base, ...sdkFiles, ...files })
        expect(await sdkCopyWarning(f), JSON.stringify(files)).toBeNull()
      }
    })

    // PE-J final review: the comment scan was quadratic on many unclosed /*
    it('reads a script of many unclosed /* at once', async () => {
      const f = await folder(uiPlugin(carried), { ...base, ...sdkFiles, 'ui/app.js': '/*'.repeat(40_000) })
      const t0 = Date.now()
      expect(await sdkCopyWarning(f)).toMatchObject({ code: 'SDK_UNUSED' })
      expect(Date.now() - t0).toBeLessThan(1_000)
    })

    it('counts bundleDependencies: true as carrying a listed SDK', async () => {
      const f = await folder(uiPlugin({ dependencies: { [SDK]: '0.4.0' }, bundleDependencies: true }), { ...base, ...sdkFiles, 'ui/app.js': 'export default {}\n' })
      expect(await sdkCopyWarning(f)).toMatchObject({ code: 'SDK_UNUSED' })
    })
  })

  it('passes the samples: a restricted UI plugin and a trusted one', async () => {
    const ui = await checkPluginFolder(path.join(examples, 'hello-panel'), host)
    expect(ui).toMatchObject({ plugin: { id: 'astera-hello-panel', name: 'astera-hello-panel', version: '0.1.0', trust: 'restricted-ui' }, problems: [] })
    // A sample is what an author copies: it raises no warning either (PE-B part 3)
    for (const sample of await fs.readdir(examples, { withFileTypes: true }))
      if (sample.isDirectory()) expect((await checkPluginFolder(path.join(examples, sample.name), host)).warnings, sample.name).toEqual([])
    const trusted = await checkPluginFolder(path.join(examples, 'debug-leftovers'), host)
    expect(trusted).toMatchObject({ plugin: { id: 'astera-debug-leftovers', trust: 'trusted' }, problems: [] })
    // Phase 2 remaining: a themes-only plugin is declarative
    expect(await checkPluginFolder(path.join(examples, 'dusk-theme'), host)).toMatchObject({ plugin: { id: 'astera-dusk-theme', trust: 'declarative' }, problems: [] })
  })

  it('says a path that is no folder is not one', async () => {
    expect(codes(await checkPluginFolder(path.join(dir, 'missing'), host))).toEqual(['NOT_A_FOLDER'])
    await fs.writeFile(path.join(dir, 'file.txt'), 'x')
    expect(codes(await checkPluginFolder(path.join(dir, 'file.txt'), host))).toEqual(['NOT_A_FOLDER'])
  })

  it('says a package.json that is missing or not JSON cannot be read', async () => {
    expect(codes(await checkPluginFolder(await folder(undefined), host))).toEqual(['MANIFEST_UNREADABLE'])
    await fs.writeFile(path.join(dir, 'plugin', 'package.json'), '{ not json')
    expect(codes(await checkPluginFolder(path.join(dir, 'plugin'), host))).toEqual(['MANIFEST_UNREADABLE'])
  })

  it('names each manifest problem with the field it is about', async () => {
    const r = await checkPluginFolder(
      await folder(
        uiPlugin({
          version: 'one',
          engines: { astera: 'soon' },
          astera: { ...uiPlugin().astera, contributes: { panels: [{ id: 'main', title: 'Main' }], commands: [{ id: 'open', title: 'Open', panel: 'gone' }] } }
        })
      ),
      host
    )
    expect(r.problems.every((p) => p.code === 'MANIFEST_INVALID')).toBe(true)
    expect(r.problems.map((p) => p.field).sort()).toEqual(['astera.contributes.commands', 'engines.astera', 'version'])
    expect(r.problems.find((p) => p.field === 'version')?.message).toMatch(/^version "one" is not a semver version/)
  })

  // Final review m2: an install takes a plugin this Astera will not run (it says so), so it is a warning, not a problem
  it('warns that a plugin this Astera will not run is incompatible, which an install still takes', async () => {
    const r = await checkPluginFolder(await folder(uiPlugin({ engines: { astera: '>=9.0.0' } })), host)
    expect(r.problems).toEqual([])
    expect(r.warnings).toEqual([{ code: 'INCOMPATIBLE', message: 'the plugin needs Astera >=9.0.0; this is 1.6.0' }])
  })

  // Final review m3: a settings key with an underscore is named whole, as one without is
  it('names a settings field by its whole key', async () => {
    const trusted = { name: 'runner', version: '0.1.0', astera: { apiVersion: '1', entry: 'index.mjs', permissions: [], settingsSchema: { type: 'object', properties: { api_key: { type: 'list' } } } } }
    const r = await checkPluginFolder(await folder(trusted, { 'index.mjs': '' }), host)
    expect(r.problems.map((p) => p.field)).toEqual([expect.stringMatching(/^astera\.settingsSchema\..*api_key/)])
  })

  it('says a node_modules layout a copy cannot keep is refused', async () => {
    const f = await folder(uiPlugin())
    await fs.mkdir(path.join(f, 'node_modules', '.pnpm'), { recursive: true })
    expect(codes(await checkPluginFolder(f, host))).toEqual(['LAYOUT_REFUSED'])
  })

  it('says a link that leaves the plugin is refused', async () => {
    const f = await folder(uiPlugin())
    await fs.mkdir(path.join(dir, 'outside'), { recursive: true })
    await fs.symlink(path.join(dir, 'outside'), path.join(f, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(codes(await checkPluginFolder(f, host))).toEqual(['COPY_REFUSED'])
  })

  it('says an agent script that is not a file in the plugin is missing', async () => {
    const agents = {
      name: 'echo',
      version: '0.1.0',
      engines: { astera: '>=1.5.12' },
      astera: { apiVersion: '2', permissions: ['agents.register'], contributes: { agents: [{ id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }] } }
    }
    const r = await checkPluginFolder(await folder(agents, {}), host)
    expect(r.problems).toEqual([{ code: 'SCRIPT_MISSING', message: 'the script dist/echo.mjs of agent echo is not a file in the plugin' }])
    expect(codes(await checkPluginFolder(await folder(agents, { 'dist/echo.mjs': '' }), host))).toEqual([])
  })

  it('says an entry or a ui that is not a file in the plugin is missing', async () => {
    expect(codes(await checkPluginFolder(await folder(uiPlugin(), {}), host))).toEqual(['UI_MISSING'])
    await fs.rm(path.join(dir, 'plugin'), { recursive: true })
    const trusted = { name: 'runner', version: '0.1.0', astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['event'], permissions: ['events.subscribe'] } }
    expect(codes(await checkPluginFolder(await folder(trusted, {}), host))).toEqual(['ENTRY_MISSING'])
  })

  // PE-B part 3 (spec validate): license and reserved names are warnings, never problems, since an install takes them
  describe('license and reserved names', () => {
    const warned = async (pkg: Record<string, unknown>, files?: Record<string, string>) => {
      const r = await checkPluginFolder(await folder(uiPlugin(pkg), files), host)
      expect(r.problems).toEqual([])
      return r.warnings
    }
    const fresh = async (): Promise<void> => fs.rm(path.join(dir, 'plugin'), { recursive: true, force: true })

    it('warns LICENSE_MISSING for a package.json without license, saying the official registry needs one', async () => {
      const w = await warned({ license: undefined })
      expect(w).toEqual([{ code: 'LICENSE_MISSING', field: 'license', message: expect.stringMatching(/official registry/) }])
    })

    it('warns LICENSE_UNKNOWN for an id it does not know, and not for known ids, expressions and the npm forms', async () => {
      expect(await warned({ license: 'Banana-1.0' })).toEqual([{ code: 'LICENSE_UNKNOWN', field: 'license', message: expect.stringContaining('Banana-1.0') }])
      for (const license of ['MIT', 'Apache-2.0', '(MIT OR Apache-2.0)', 'MIT AND BSD-3-Clause', 'GPL-2.0-only WITH Classpath-exception-2.0', 'LicenseRef-Acme', 'SEE LICENSE IN LICENSE', 'UNLICENSED']) {
        await fresh()
        expect(await warned({ license }), license).toEqual([])
      }
    })

    it('warns LICENSE_FILE_MISSING when no LICENSE or LICENCE file is at the top, and not when it is UNLICENSED', async () => {
      expect(await warned({}, { 'ui/index.html': '<!doctype html>' })).toEqual([{ code: 'LICENSE_FILE_MISSING', message: expect.stringMatching(/LICENSE/) }])
      for (const name of ['LICENSE.md', 'licence']) {
        await fresh()
        expect(await warned({}, { 'ui/index.html': '<!doctype html>', [name]: 'text' }), name).toEqual([])
      }
      await fresh()
      expect(await warned({ license: 'UNLICENSED' }, { 'ui/index.html': '<!doctype html>' })).toEqual([])
      // A folder named LICENSE is not the license text
      await fresh()
      expect((await warned({}, { 'ui/index.html': '<!doctype html>', 'LICENSE/x.txt': 'text' })).map((x) => x.code)).toEqual(['LICENSE_FILE_MISSING'])
    })

    // Final review minor: SEE LICENSE IN names the file that holds the text, whatever its name
    it('takes the file SEE LICENSE IN names as the license file, and says when it is not there', async () => {
      await fresh()
      expect(await warned({ license: 'SEE LICENSE IN COPYING.txt' }, { 'ui/index.html': '<!doctype html>', 'COPYING.txt': 'text' })).toEqual([])
      await fresh()
      expect(await warned({ license: 'SEE LICENSE IN COPYING.txt' }, { 'ui/index.html': '<!doctype html>' })).toEqual([
        { code: 'LICENSE_FILE_MISSING', message: expect.stringContaining('COPYING.txt') }
      ])
    })

    it('warns NAME_RESERVED for @astera-app/x and astera.x, and not for astera-x, @acme/astera.x or x', async () => {
      for (const name of ['@astera-app/x', 'astera.x']) {
        await fresh()
        expect(await warned({ name }), name).toEqual([{ code: 'NAME_RESERVED', field: 'name', message: expect.stringMatching(/Astera's own plugins/) }])
      }
      for (const name of ['astera-x', '@acme/astera.x', 'x']) {
        await fresh()
        expect(await warned({ name }), name).toEqual([])
      }
    })

    // Plugin rail icons (2026-12-08): a name Astera does not draw installs with the puzzle, and validate says so
    it('warns SIDEBAR_ICON_UNKNOWN for a sidebar view naming an icon Astera does not draw, and not for one it does', async () => {
      const withIcon = (icon: unknown) => ({
        astera: { ...uiPlugin().astera, contributes: { ...uiPlugin().astera.contributes, sidebar: [{ id: 'side', title: 'Side', panel: 'main', icon }] } }
      })
      expect(await warned(withIcon('rocket-ship'))).toEqual([
        { code: 'SIDEBAR_ICON_UNKNOWN', field: 'astera.contributes.sidebar', message: expect.stringMatching(/side.*rocket-ship.*puzzle/s) }
      ])
      await fresh()
      expect(await warned(withIcon(3))).toEqual([{ code: 'SIDEBAR_ICON_UNKNOWN', field: 'astera.contributes.sidebar', message: expect.stringContaining('side') }])
      await fresh()
      expect(await warned(withIcon('database'))).toEqual([])
    })

    it('puts its warnings after INCOMPATIBLE', async () => {
      const w = await warned({ license: undefined, engines: { astera: '>=9.0.0' } })
      expect(w.map((x) => x.code)).toEqual(['INCOMPATIBLE', 'LICENSE_MISSING'])
    })
  })

  it('keeps the copy it checked when asked, and removes it otherwise', async () => {
    const f = await folder(uiPlugin())
    const keep = path.join(dir, 'copy')
    const r = await checkPluginFolder(f, host, { keepCopy: keep })
    expect(r.problems).toEqual([])
    expect(r.copy).toBe(keep)
    expect(await fs.readFile(path.join(keep, 'ui', 'index.html'), 'utf8')).toBe('<!doctype html>')
    // Final review m13: a check that keeps no copy makes none, walking the folder by the copier's rules instead (a large
    // node_modules is not copied into TEMP on every validate)
    const spy = vi.spyOn(fs, 'mkdtemp')
    const copyFile = vi.spyOn(fs, 'copyFile')
    try {
      expect((await checkPluginFolder(f, host)).problems).toEqual([])
      expect(spy).not.toHaveBeenCalled()
      expect(copyFile).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      copyFile.mockRestore()
    }
  })
})
