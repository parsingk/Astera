// The plugin reference pages (PE-B part 4, spec §8: docs and API version checked automatically), held to what they
// describe: docs/plugin-api.md names every export of both SDK entry points, every member, panel method and error code,
// every method `ctx.astera` opens with its permission, and the SDK versions as the CHANGELOG has them. Every page here
// invents no name the SDK, the manifest or the CLI lacks, its links land, it uses no dash as punctuation, and it is
// published.
import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  brokenLinks,
  commandOf,
  fenced,
  interfaceMembers,
  inventedNames,
  noDashes,
  prose,
  read,
  ROOT,
  sdkExports,
  sdkMethods,
  section
} from './docsTestkit'
import { PLUGIN_COMMAND_PERMISSIONS, SDK_COMMANDS_CLOSED_TO_PLUGINS } from '../host/pluginGate'
import { PLUGIN_UI_PERMISSIONS } from './manifest'
import { PANEL_ERROR_CODES, PANEL_METHODS } from '../../../packages/plugin-sdk/src/panel'
import { typecheckBlocks } from '../../../packages/client/test/typecheck'

const INDEX = 'packages/plugin-sdk/src/index.ts'
const PANEL = 'packages/plugin-sdk/src/panel.ts'
const API = 'docs/plugin-api.md'
const MIGRATION = 'docs/plugin-migration.md'
const GUIDE = 'resources/skills/plugin-authoring-guide.md'
const STUB = 'resources/skills/plugin-authoring-stub.md'
const TEMPLATE = 'docs/plugin-authoring-agent.md'

/** Every page held to the SDK, the manifest and the CLI. */
const CHECKED: readonly string[] = [API, MIGRATION, GUIDE, STUB, TEMPLATE]
/** Names a checked page cites that do not exist on purpose: old names on the migration page, and what the SDK does not
 *  offer. Each must appear in a checked page and must not be a real name. */
const ALLOW: ReadonlySet<string> = new Set<string>([
  // The reference says this namespace is closed to plugins
  'ctx.astera.agentProfiles'
])
/** What an agent session refuses (or a person must run): the guide shows none of them as a command to type. */
const REFUSED_TO_AGENTS = ['install', 'enable', 'disable', 'remove', 'configure', 'catalog-install', 'catalog-configure', 'safe-mode', 'grants', 'dev']

/** Whether `git check-ignore` passes `file` (exit 1: nothing ignores it). */
const published = (file: string): boolean => {
  try {
    execFileSync('git', ['check-ignore', '-q', file], { cwd: ROOT, stdio: 'ignore' })
    return false
  } catch (e) {
    return (e as { status?: unknown }).status === 1
  }
}
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

describe('the source readers', () => {
  it('find what they must, so a pattern that finds nothing fails', () => {
    const exports = sdkExports(INDEX).map((e) => e.name)
    expect(exports.length).toBe(read(INDEX).split('\n').filter((l) => l.startsWith('export ')).length)
    expect(exports).toEqual(expect.arrayContaining(['definePlugin', 'PluginContext', 'defineCompletionCheckProvider']))
    expect(sdkExports(PANEL).map((e) => e.name)).toEqual(expect.arrayContaining(['PANEL_METHODS', 'AsteraPanelBridge']))
    expect(interfaceMembers(INDEX, 'PluginContext')).toEqual(expect.arrayContaining(['astera', 'signal', 'plugin.dir', 'panels.post']))
    expect(interfaceMembers(INDEX, 'PluginDefinition')).toEqual(['activate', 'deactivate', 'onEvent', 'onPanelMessage'])
    expect(interfaceMembers(PANEL, 'AsteraPanelBridge')).toEqual(expect.arrayContaining(['context', 'net', 'net.request', 'host.onMessage']))
    // The bridge's methods, read from its interface, are the list the SDK exports
    const bridge = interfaceMembers(PANEL, 'AsteraPanelBridge').filter((m) => !['net', 'secrets', 'files', 'storage', 'host'].includes(m))
    expect([...bridge].sort()).toEqual([...PANEL_METHODS].sort())
  })

  it('find an invented name, and pass a real one', () => {
    expect(inventedNames('`ctx.astera.projects.list()` and `window.astera.net.request` and `projects.read`', new Set())).toEqual([])
    expect(inventedNames('ctx.storage and window.astera.fetch and `projects.write` and defineThing and astera plugins publishh', new Set())).toEqual([
      'ctx.storage',
      'window.astera.fetch',
      'defineThing',
      'projects.write',
      'astera plugins publishh'
    ])
    expect(inventedNames('ctx.astera.agentProfiles.list() and ctx.astera.jobs.remove()', new Set())).toEqual([
      'ctx.astera.agentProfiles',
      'ctx.astera.jobs.remove'
    ])
  })
})

describe('docs/plugin-api.md', () => {
  let doc = ''
  beforeAll(() => {
    doc = read(API)
  })

  it('names every export of both entry points as a heading', () => {
    for (const file of [INDEX, PANEL])
      for (const { name } of sdkExports(file)) expect(doc, name).toMatch(new RegExp(`^#{2,4} \`${name}\`$`, 'm'))
  })

  it('names every member under its type', () => {
    const types: [string, string][] = [
      [INDEX, 'PluginContext'],
      [INDEX, 'PluginDefinition'],
      [INDEX, 'PluginLog'],
      [INDEX, 'PluginSecrets'],
      [INDEX, 'NotificationProvider'],
      [INDEX, 'JobSourceProvider'],
      [INDEX, 'CompletionCheckProvider'],
      [PANEL, 'AsteraPanelBridge']
    ]
    for (const [file, type] of types) {
      const members = interfaceMembers(file, type)
      expect(members.length, type).toBeGreaterThan(0)
      const sec = section(doc, `### \`${type}\``)
      for (const m of members) expect(sec, `${type}.${m}`).toMatch(new RegExp(`\`(?:[\\w.]+\\.)?${escape(m)}\\b`))
    }
  })

  it('gives every panel method its permission and every error code its meaning', () => {
    for (const m of PANEL_METHODS) expect(doc, m).toMatch(new RegExp(`\`window\\.astera\\.${escape(m)}[(\`]`))
    const errors = section(doc, '### `PANEL_ERROR_CODES`')
    for (const code of PANEL_ERROR_CODES) expect(errors, code).toMatch(new RegExp(`^\\| \`${code}\` \\| .+ \\|$`, 'm'))
  })

  it('lists every method ctx.astera opens, with the permission it needs', () => {
    const sec = section(doc, '#### `ctx.astera`')
    const rows = new Map([...sec.matchAll(/^\| `ctx\.astera\.([a-zA-Z]+\.[a-zA-Z]+)\(\)` \| `([a-z.-]+)` \|$/gm)].map((m) => [m[1], m[2]]))
    const open = sdkMethods.filter((m) => !SDK_COMMANDS_CLOSED_TO_PLUGINS.has(commandOf(m)))
    expect([...rows.keys()].sort()).toEqual([...open].sort())
    for (const [m, permission] of rows) expect(permission, m).toBe(PLUGIN_COMMAND_PERMISSIONS[commandOf(m)])
    expect(sec).toContain('](sdk.md')
  })

  it('has a supported versions table that matches the SDK', () => {
    const log = read('packages/plugin-sdk/CHANGELOG.md')
    const version = (JSON.parse(read('packages/plugin-sdk/package.json')) as { version: string }).version
    const minors = [...new Set([...log.matchAll(/^## (\d+\.\d+)\.\d+$/gm)].map((m) => m[1]))]
    const rows = [...section(doc, '## Supported versions').matchAll(/^\| (\d+\.\d+) \| (.+) \|$/gm)].map((m) => ({ sdk: m[1], rest: m[2] }))
    expect(rows.map((r) => r.sdk).sort()).toEqual([...minors].sort())
    expect(rows.map((r) => r.sdk).sort().at(-1)).toBe(version.split('.').slice(0, 2).join('.'))
    for (const { sdk, rest } of rows) {
      const entry = section(log, `## ${sdk}.0`)
      const needs = /Astera (?:newer than )?(\d+\.\d+\.\d+)/.exec(entry)?.[1]
      expect(needs, sdk).toBeDefined()
      expect(rest, sdk).toContain(needs!)
    }
  })

  // A signature block (```typescript) is the SDK's own text, spaces aside; an example block (```ts) is compiled below
  it("every signature block is the SDK's own declaration", () => {
    const squeeze = (s: string): string => s.replace(/\s+/g, '')
    const source = squeeze(
      [INDEX, PANEL]
        .map(read)
        .join('\n')
        .replace(/\/\*[\s\S]*?\*\//g, '')
    )
    const blocks = fenced(doc, 'typescript')
    expect(blocks.length).toBeGreaterThanOrEqual(7)
    for (const b of blocks) expect(source, b).toContain(squeeze(b))
  })

  it('every TypeScript block compiles against the SDK', () => {
    const blocks = fenced(doc, 'ts')
    expect(blocks.length).toBeGreaterThanOrEqual(3)
    expect(typecheckBlocks(blocks)).toBe('')
  }, 60_000)

  it('is published and linked from the guide and the SDK README', () => {
    expect(published(API)).toBe(true)
    expect(read('docs/plugins.md')).toContain('](plugin-api.md)')
    expect(read('packages/plugin-sdk/README.md')).toContain('docs/plugin-api.md')
  })
})

describe('docs/plugin-migration.md', () => {
  let doc = ''
  beforeAll(() => {
    doc = read(MIGRATION)
  })

  it('covers each step, with the Astera each SDK step needs', () => {
    for (const h of ['## Plugin API 1 to 2', '## SDK 0.1 to 0.2', '## SDK 0.2 to 0.3', '## SDK 0.3.0 to 0.3.1', '## The plugin tools', '## Checklist'])
      expect(doc, h).toContain(`\n${h}\n`)
    const log = read('packages/plugin-sdk/CHANGELOG.md')
    for (const [step, entry] of [
      ['## SDK 0.1 to 0.2', '## 0.2.0'],
      ['## SDK 0.2 to 0.3', '## 0.3.0']
    ]) {
      const needs = /Astera (?:newer than )?(\d+\.\d+\.\d+)/.exec(section(log, entry))?.[1]
      expect(section(doc, step), step).toContain(needs!)
    }
    expect(section(doc, '## SDK 0.3.0 to 0.3.1')).toMatch(/no API change/i)
  })

  it('says what Plugin API 2 adds and what an API 1 plugin keeps', () => {
    const api = prose(section(doc, '## Plugin API 1 to 2'))
    for (const word of ['`ui`', '`contributes`', 'restricted UI', 'themes only', 'unchanged', ...PLUGIN_UI_PERMISSIONS.map((p) => `\`${p}\``)])
      expect(api, word).toContain(word)
  })

  it('names the change a completion check needs for revision', () => {
    const step = prose(section(doc, '## SDK 0.2 to 0.3'))
    for (const word of ['`revision`', '`astera.minAsteraVersion`', '`pending`', '`unknown`']) expect(step, word).toContain(word)
  })

  it('names what the plugin tools changed for a folder', () => {
    const tools = prose(section(doc, '## The plugin tools'))
    for (const word of ['--license', 'LOCKFILE_MISSING', '--fixtures', '`crash`', '`stale`', '--registry', 'settings and secrets', 'astera plugins dev'])
      expect(tools, word).toContain(word)
  })

  it('is published and linked from the guide and the reference', () => {
    expect(published(MIGRATION)).toBe(true)
    expect(read('docs/plugins.md')).toContain('](plugin-migration.md)')
    expect(read(API)).toContain('](plugin-migration.md)')
  })
})

describe('resources/skills/plugin-authoring-guide.md', () => {
  let doc = ''
  beforeAll(() => {
    doc = read(GUIDE)
  })

  it('teaches the loop, the trust levels and the rule, and where the reference is', () => {
    for (const h of [
      '## Choose the least trust',
      '## The manifest',
      '## The loop',
      '## Use only what the SDK declares',
      '## Permissions, secrets and the panel broker',
      '## Never'
    ])
      expect(doc, h).toContain(`\n${h}\n`)
    for (const word of ['astera plugins guide --api', 'manifest.schema.json', '--fixtures', '--registry']) expect(prose(doc), word).toContain(word)
  })

  it('shows no command an agent session refuses as one to type', () => {
    const lines = ['sh', 'text', 'bash', ''].flatMap((lang) => fenced(doc, lang)).join('\n').split('\n')
    for (const line of lines)
      for (const verb of REFUSED_TO_AGENTS) expect(line.trim().startsWith(`astera plugins ${verb} `) || line.trim() === `astera plugins ${verb}`, line).toBe(false)
  })
})

describe('resources/skills/plugin-authoring-stub.md', () => {
  it('sends an agent to the guide and the reference, and says when Astera did not start the session', () => {
    const doc = read(STUB)
    const description = /^description: (.+)$/m.exec(doc)?.[1] ?? ''
    expect(description).toMatch(/Astera plugin/)
    expect(description).toContain('package.json')
    expect(doc).toContain('astera plugins guide\n')
    expect(doc).toContain('astera plugins guide --api')
    expect(prose(doc)).toMatch(/not found, this session was not started by Astera/)
  })
})

describe('docs/plugin-authoring-agent.md', () => {
  it('says what parts 1 to 3 changed, and that inside Astera the skill is the source', () => {
    const text = prose(read(TEMPLATE))
    expect(text).not.toMatch(/no network/)
    for (const word of ['window.astera.net', 'publish --registry', '](plugin-api.md)', 'astera-plugin-authoring', 'astera plugins guide'])
      expect(text, word).toContain(word)
    expect(text).toMatch(/dev[^.]*asks[^.]*terminal/)
  })
})

describe('every checked page', () => {
  it.each(CHECKED)('%s invents no name', (file) => {
    expect(inventedNames(read(file), ALLOW)).toEqual([])
  })

  it.each(CHECKED)('%s has links that land', (file) => {
    expect(brokenLinks(file)).toEqual([])
  })

  it.each(CHECKED)('%s uses no dash as punctuation', (file) => {
    expect(noDashes(read(file))).toEqual([])
  })

  it('the allowlist names only what a checked page cites and the SDK does not have', () => {
    const all = CHECKED.map(read).join('\n')
    for (const name of ALLOW) {
      expect(all, name).toContain(name)
      expect(inventedNames(name, new Set()), name).toEqual([name])
    }
  })
})
