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
  section
} from './docsTestkit'
import { createNamespaces } from '../../../packages/client/src/namespaces'
import { PLUGIN_COMMAND_PERMISSIONS, SDK_COMMANDS_CLOSED_TO_PLUGINS } from '../host/pluginGate'
import { PLUGIN_UI_PERMISSIONS } from './manifest'
import { AGENTS_MIN_ASTERA } from './agentDeclarations'
import { BROKER_LIMITS } from './broker'
import { BRIDGE_MAX_CALLS_PER_SECOND, BRIDGE_RULES } from './panelGuest'
import { NOUNS } from '../orchestration/cliArgs'
import { PLUGIN_CHANGES } from '../../host/plugins/commands'
import { PLUGIN_TIMINGS } from '../../host/plugins/runtime'
import { SECRET_NAME_MAX, SECRET_VALUE_MAX } from '../../host/plugins/pluginData'
import { JOB_SOURCE_TIMEOUT_MS } from '../../host/jobSources'
import {
  SOURCE_BODY_MAX,
  SOURCE_CURSOR_MAX,
  SOURCE_EVIDENCE_MAX,
  SOURCE_EVIDENCE_TOTAL_MAX,
  SOURCE_FIELD_NAME_MAX,
  SOURCE_FIELD_VALUE_MAX,
  SOURCE_ID_MAX,
  SOURCE_ITEMS_MAX,
  SOURCE_LABEL_MAX,
  SOURCE_OBJECTIVE_MAX,
  SOURCE_STATUS_MAX,
  SOURCE_SUMMARY_MAX,
  SOURCE_TITLE_MAX
} from '../sources/answers'
import { CHECK_DIAGNOSTICS_MAX, CHECK_FILE_MAX, CHECK_MESSAGE_MAX, CHECK_RETRY_AFTER_MAX_S, CHECK_RETRY_AFTER_MIN_S, CHECK_STATE_MAX } from '../orchestration/pluginChecks'
import { CHECK_TIMEOUT_MS } from '../orchestration/types'
import { PLUGIN_TEMPLATES, pluginTemplate } from '../../cli/pluginTemplates'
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
  // The reference says these namespaces, and this method of an open one, are closed to plugins
  'ctx.astera.agentProfiles',
  'ctx.astera.agents',
  'ctx.astera.tasks.delegate',
  'ctx.astera.tasks.result',
  'ctx.astera.tasks.revise',
  'ctx.astera.tasks.review',
  'ctx.astera.tasks.cancel'
])
/** What an agent session refuses: the Host's plugin changes that are CLI verbs, and `dev`, which the CLI refuses itself.
 *  The guide shows none of them as a command to type. */
const PLUGIN_VERBS: readonly string[] = NOUNS.plugins
const REFUSED_TO_AGENTS = [...[...PLUGIN_CHANGES].map((c) => c.replace(/^plugins-/, '')).filter((v) => PLUGIN_VERBS.includes(v)), 'dev']
/** The client's typed methods, `namespace.method`: what `ctx.astera` offers. Listed here, in a test, which may import the
 *  package directly (publicContract.test.ts keeps app source to one door). */
const sdkMethods = Object.entries(createNamespaces(() => Promise.reject(new Error('no Host')), () => [])).flatMap(([name, api]) =>
  Object.keys(api as object).map((m) => `${name}.${m}`)
)
const invented = (doc: string, allow: ReadonlySet<string> = new Set()): string[] => inventedNames(doc, allow, sdkMethods)
/** A number as the pages write it: 65,536. */
const n = (x: number): string => x.toLocaleString('en-US')
const MiB = 1024 * 1024

/** Each row of the reference's bridge table whose Needs or Gesture column says otherwise than the bridge's own rules. */
function panelTableProblems(doc: string): string[] {
  const out: string[] = []
  const rows = new Map(
    [...section(doc, '### `AsteraPanelBridge`').matchAll(/^\| `window\.astera\.([\w.]+)\([^`]*\)` \| ([^|]+) \| (yes|no) \|/gm)].map((m) => [
      m[1],
      { needs: m[2].trim(), gesture: m[3] === 'yes' }
    ])
  )
  for (const [method, rule] of Object.entries(BRIDGE_RULES)) {
    const row = rows.get(method)
    const needs = rule.needs === null ? 'nothing' : rule.needs === 'host' ? 'Host code' : `\`${rule.needs}\``
    if (row === undefined) out.push(`${method}: no row`)
    else if (row.needs !== needs || row.gesture !== rule.gesture) out.push(`${method}: ${row.needs}/${row.gesture}, the bridge says ${needs}/${rule.gesture}`)
  }
  return out
}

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
    expect(sdkExports(PANEL).length).toBe(read(PANEL).split('\n').filter((l) => l.startsWith('export ')).length)
    expect(interfaceMembers(INDEX, 'PluginContext')).toEqual(expect.arrayContaining(['astera', 'signal', 'plugin.dir', 'panels.post']))
    expect(interfaceMembers(INDEX, 'PluginDefinition')).toEqual(['activate', 'deactivate', 'onEvent', 'onPanelMessage'])
    expect(interfaceMembers(PANEL, 'AsteraPanelBridge')).toEqual(expect.arrayContaining(['context', 'net', 'net.request', 'host.onMessage']))
    // The bridge's methods, read from its interface, are the list the SDK exports
    const bridge = interfaceMembers(PANEL, 'AsteraPanelBridge').filter((m) => !['net', 'secrets', 'files', 'storage', 'host', 'clipboard', 'jobs', 'panels'].includes(m))
    expect([...bridge].sort()).toEqual([...PANEL_METHODS].sort())
  })

  it('find an invented name, and pass a real one', () => {
    expect(invented('`ctx.astera.projects.list()` and `window.astera.net.request` and `projects.read`', new Set())).toEqual([])
    expect(invented('ctx.cache and window.astera.fetch and `projects.write` and defineThing and astera plugins publishh', new Set())).toEqual([
      'ctx.cache',
      'window.astera.fetch',
      'defineThing',
      'projects.write',
      'astera plugins publishh'
    ])
    expect(invented('ctx.astera.agentProfiles.list() and ctx.astera.jobs.remove()', new Set())).toEqual([
      'ctx.astera.agentProfiles',
      'ctx.astera.jobs.remove'
    ])
    // A closed method of an open namespace is named alone; the namespace's other methods stay real
    expect(invented('ctx.astera.tasks.delegate() and ctx.astera.tasks.list()', new Set())).toEqual(['ctx.astera.tasks.delegate'])
    // Final review I5 and its minors: a permission with a new verb, a panel method that is not one, a manifest field and
    // a flag no command takes
    expect(invented('`files.delete`, `jobs.cancel`, `storage.clear`, `astera.entryPoint` and astera plugins init x --watch', new Set())).toEqual([
      'files.delete',
      'jobs.cancel',
      'storage.clear',
      'astera.entryPoint',
      'astera plugins init --watch'
    ])
    expect(
      invented('`workspace.head`, `network.origins`, `completion.exhausted`, `astera.minAsteraVersion` and astera plugins test --path . --fixtures f.json', new Set())
    ).toEqual([])
  })

  it('the bridge table check finds a wrong column', () => {
    const doc = read(API)
    expect(panelTableProblems(doc)).toEqual([])
    const wrong = doc.replace('| `window.astera.net.cancel(id)` | `network.request` | no |', '| `window.astera.net.cancel(id)` | `files.read` | yes |')
    expect(wrong).not.toBe(doc)
    expect(panelTableProblems(wrong)).toEqual(['net.cancel: `files.read`/true, the bridge says `network.request`/false'])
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

  // Every exported interface of both entry points (final review minor: the data types too): each member under its type's
  // heading, as itself, with what precedes it (`ctx.plugin.dir`), or, for a member of an object written in place, by its
  // own name (`workspace.root` as `root`)
  it('names every member under its type', () => {
    for (const file of [INDEX, PANEL])
      for (const { name: type } of sdkExports(file).filter((e) => e.kind === 'interface')) {
        const members = interfaceMembers(file, type)
        expect(members.length, type).toBeGreaterThan(0)
        const sec = section(doc, `### \`${type}\``)
        for (const m of members) {
          const last = m.split('.').at(-1)!
          expect(sec, `${type}.${m}`).toMatch(new RegExp(`\`(?:[\\w.]+\\.)?(?:${escape(m)}|${escape(last)})\\b`))
        }
      }
  })

  it('gives every panel method the permission and gesture the bridge requires, and every error code its meaning', () => {
    for (const m of PANEL_METHODS) expect(doc, m).toMatch(new RegExp(`\`window\\.astera\\.${escape(m)}[(\`]`))
    expect(panelTableProblems(doc)).toEqual([])
    const errors = section(doc, '### `PANEL_ERROR_CODES`')
    for (const code of PANEL_ERROR_CODES) expect(errors, code).toMatch(new RegExp(`^\\| \`${code}\` \\| .+ \\|$`, 'm'))
  })

  // Final review I4: a call's arguments are capped as JSON, which `storage.set`'s row alone did not say
  it('says what a bridge call may carry, as the bridge caps it', () => {
    const bridge = prose(section(doc, '### `AsteraPanelBridge`'))
    const large = Object.entries(BRIDGE_RULES)
      .filter(([, r]) => r.maxPayload === BROKER_LIMITS.payloadLarge)
      .map(([m]) => `\`window.astera.${m}\``)
    // net.request, files.save and (plugin panel theme design) clipboard.writeText
    expect(large.length).toBe(3)
    expect(bridge).toContain(`as JSON, at most ${BROKER_LIMITS.payloadDefault / 1024} KiB, or ${BROKER_LIMITS.payloadLarge / MiB} MiB for ${large.slice(0, -1).join(', ')} and ${large[large.length - 1]}`)
    const row = /^\| `PAYLOAD_TOO_LARGE` \| (.+) \|$/m.exec(section(doc, '### `PANEL_ERROR_CODES`'))?.[1] ?? ''
    expect(row).toContain(`${BROKER_LIMITS.payloadDefault / 1024} KiB`)
    expect(row).toContain(`${BROKER_LIMITS.payloadLarge / MiB} MiB`)
  })

  // Final review minor: the reference's numbers are the ones the code keeps
  it('gives the limits the code keeps', () => {
    const text = prose(doc)
    const phrases = [
      `${PLUGIN_TIMINGS.startMs / 1000} s; past that`,
      `${PLUGIN_TIMINGS.stopGraceMs / 1000} s, then Astera ends the process`,
      `after ${PLUGIN_TIMINGS.backoffMs[0] / 1000}, then ${PLUGIN_TIMINGS.backoffMs[1] / 1000} seconds`,
      `${PLUGIN_TIMINGS.stableMs / 1000} seconds of steady running`,
      `at most ${BROKER_LIMITS.hostMessageBytes / 1024} KiB, ${BROKER_LIMITS.hostMessagesPerSecond} a second`,
      `at most ${SECRET_NAME_MAX}, not starting`,
      `text of at most ${n(SECRET_VALUE_MAX)} characters`,
      `1 to ${SOURCE_ID_MAX} characters`,
      `\`title\` (cut at ${SOURCE_TITLE_MAX})`,
      `\`status\` (cut at ${SOURCE_STATUS_MAX})`,
      `\`summary\` (cut at ${n(SOURCE_SUMMARY_MAX)})`,
      `\`items\` (at most ${SOURCE_ITEMS_MAX} are kept)`,
      `\`nextCursor\` (at most ${n(SOURCE_CURSOR_MAX)} characters)`,
      `\`body\` (cut at ${n(SOURCE_BODY_MAX)})`,
      `(${SOURCE_FIELD_NAME_MAX} characters a name, ${n(SOURCE_FIELD_VALUE_MAX)} a value)`,
      `\`objective\` (at most ${n(SOURCE_OBJECTIVE_MAX)}`,
      `at most ${SOURCE_LABEL_MAX})`,
      `at most ${SOURCE_EVIDENCE_MAX} \`{ label, content }\``,
      `${n(SOURCE_EVIDENCE_TOTAL_MAX)} in all`,
      `Each call has ${JOB_SOURCE_TIMEOUT_MS / 1000} seconds`,
      `up to ${n(CHECK_MESSAGE_MAX)} characters`,
      `\`file\` (up to ${CHECK_FILE_MAX})`,
      `the first ${CHECK_DIAGNOSTICS_MAX} are kept`,
      `at most ${n(CHECK_STATE_MAX)} characters`,
      `kept within ${CHECK_RETRY_AFTER_MIN_S} to ${CHECK_RETRY_AFTER_MAX_S}`,
      `A check has ${CHECK_TIMEOUT_MS / 60_000} minutes in a round`,
      `It answers at most ${BRIDGE_MAX_CALLS_PER_SECOND} calls a second`,
      `within the last ${BROKER_LIMITS.gestureMs / 1000} seconds`,
      `keys of at most ${BROKER_LIMITS.storageKeyMax} characters, at most ${BROKER_LIMITS.storageBytes / MiB} MiB a plugin`,
      `\`timeoutMs\` up to ${n(BROKER_LIMITS.timeoutMaxMs)}`,
      `at most ${BROKER_LIMITS.inFlightPerPlugin} run at once`,
      `at most ${BROKER_LIMITS.redirectsMax} redirects`,
      `\`body\` (text, at most ${BROKER_LIMITS.requestBodyBytes / MiB} MiB)`,
      `${n(BROKER_LIMITS.timeoutMs)} without it`,
      `passed ${BROKER_LIMITS.responseBodyBytes / MiB} MiB`,
      `(\`text\`, at most ${BROKER_LIMITS.fileReadBytes / MiB} MiB)`
    ]
    for (const p of phrases) expect(text, p).toContain(p)
  })

  // Final review I3: the installed copy is replaced on every install, so nothing written there lasts
  it('says nothing a plugin writes into its installed copy lasts', () => {
    const not = prose(section(doc, '## Not in the SDK'))
    expect(not).toContain('`ctx.plugin.dir`')
    expect(not).toMatch(/replaced/)
    expect(not).not.toMatch(/files under its own folder/)
  })

  // Final review minors: the copies Astera and the SDK ship carry this page without the pages it links
  it('says where the linked pages are, and from which SDK the package carries this page', () => {
    expect(doc).toContain('https://github.com/parsingk/Astera/tree/main/docs')
    expect(prose(doc)).toMatch(/dist\/plugin-api\.md` \(from 0\.3\.1\)/)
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

  // Every line, fenced or indented or not, so a command an agent would copy is caught however it is set
  it('shows no command an agent session refuses as one to type', () => {
    expect(REFUSED_TO_AGENTS).toEqual(expect.arrayContaining(['install', 'enable', 'remove', 'configure', 'catalog-install', 'safe-mode', 'dev']))
    for (const raw of doc.split('\n')) {
      const line = raw.trim().replace(/^(?:\$ |`)/, '')
      for (const verb of REFUSED_TO_AGENTS) expect(line.startsWith(`astera plugins ${verb} `) || line === `astera plugins ${verb}`, raw).toBe(false)
    }
  })

  // Final review, declined item: the guide said "2" for every new plugin while init's Host templates write "1"
  it('says which Plugin API each init template writes', () => {
    const byVersion = (v: string): string[] =>
      PLUGIN_TEMPLATES.filter((k) => (JSON.parse(pluginTemplate(k, `t-${k}`, { id: 'Apache-2.0', year: 2026 })['package.json']) as { astera: { apiVersion: string } }).astera.apiVersion === v)
    const list = (kinds: string[]): string => kinds.map((k) => `\`${k}\``).join(kinds.length > 2 ? ', ' : ' and ').replace(/, ([^,]+)$/, ' and $1')
    const writes = (v: string): string => `the ${list(byVersion(v))} ${byVersion(v).length === 1 ? 'template writes' : 'templates write'} \`"${v}"\``
    const text = prose(doc)
    expect(text).toContain(writes('1'))
    expect(text).toContain(writes('2'))
  })

  // Provider plugin SDK §9: an agent sends a plugin that adds an agent to its section of the guide
  it('says how a plugin adds an agent, with its permission, the Astera it needs and the check before an install', () => {
    const agents = prose(section(doc, '## Agents'))
    for (const word of ['`contributes.agents`', '`agents.register`', `>=${AGENTS_MIN_ASTERA}`, '`agent`', '`adapter`', 'astera plugins test', 'docs/plugins.md#agents'])
      expect(agents, word).toContain(word)
  })

  // Final review I1: `init <name>` writes ./<name>, so the commands after it work on that folder, not on where init ran
  it('runs the loop on the folder init made', () => {
    for (const block of ['sh', 'text', 'bash', ''].flatMap((lang) => fenced(doc, lang))) {
      const made = /^astera plugins init (\S+)/m.exec(block)?.[1]
      if (made === undefined) continue
      for (const [, p] of block.matchAll(/--path (\S+)/g)) expect(p, block).toBe(made)
    }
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
    // Final review minor: outside Astera, a folder with the SDK installed still has the reference
    expect(doc).toContain('node_modules/@astera-app/plugin-sdk/dist/plugin-api.md')
  })
})

describe('docs/plugin-authoring-agent.md', () => {
  it('says what parts 1 to 3 changed, and that inside Astera the skill is the source', () => {
    const text = prose(read(TEMPLATE))
    expect(text).not.toMatch(/no network/)
    for (const word of ['window.astera.net', 'publish --registry', '](https://github.com/parsingk/Astera/blob/main/docs/plugin-api.md)', 'astera-plugin-authoring', 'astera plugins guide'])
      expect(text, word).toContain(word)
    // Final review, declined item: it is copied into another repository as AGENTS.md, where a relative link lands nowhere
    for (const [, l] of read(TEMPLATE).matchAll(/\]\(([^)\s]+)\)/g)) expect(l).toMatch(/^https:\/\//)
    expect(text).toMatch(/dev[^.]*asks[^.]*terminal/)
    // Final review minor: publish is not refused in an agent session; installing and enabling are
    expect(text).not.toMatch(/publish[^.]*refused/)
  })
})

describe('every checked page', () => {
  it.each(CHECKED)('%s invents no name', (file) => {
    expect(invented(read(file), ALLOW)).toEqual([])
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
      expect(invented(name, new Set()), name).toEqual([name])
    }
  })
})
