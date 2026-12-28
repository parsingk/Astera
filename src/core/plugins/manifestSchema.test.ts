// packages/plugin-sdk/manifest.schema.json (PE-B part 4): a JSON Schema of a plugin's package.json for an editor, held to
// the manifest parser. Its lists and limits are the parser's, and every manifest Astera ships or teaches passes both. The
// parser stays the authority (`astera plugins validate`); the schema covers the structure only. No JSON Schema library:
// the small check below knows exactly the keywords the schema may use, and a schema using another one fails here.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MANIFEST_MAX,
  MANIFEST_PATTERNS,
  PLUGIN_API_VERSIONS,
  PLUGIN_CAPABILITIES,
  PLUGIN_CONTRIBUTION_LIMITS,
  PLUGIN_PERMISSIONS,
  PLUGIN_UI_PERMISSIONS,
  parseManifest
} from './manifest'
import { BROKER_LIMITS } from './broker'
import { AGENT_DECLARATION_LIMITS, HOME_ENV } from './agentDeclarations'
import { ROLES } from '../agents/types'
import { SIDEBAR_ICONS } from './sidebarIcons'
import { SETTING_KEYWORDS, SETTING_LIMITS, SETTING_TYPES, SETTINGS_MAX } from './settings'
import { DEFAULT_THEME_ID, THEMES, themeById } from '../theme/themes'
import { PLUGIN_TEMPLATES, pluginTemplate } from '../../cli/pluginTemplates'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8')
const schemaFile = 'packages/plugin-sdk/manifest.schema.json'

type Schema = Record<string, unknown>
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Every keyword the check below reads, and the annotations it skips. */
const KEYWORDS: ReadonlySet<string> = new Set([
  '$schema',
  '$id',
  '$defs',
  '$ref',
  'title',
  'description',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'pattern',
  'minLength',
  'maxLength',
  'maxItems',
  'maxProperties',
  'uniqueItems',
  'if',
  'then',
  'else'
])

/** Each keyword of `schema` and its subschemas that `check` does not know, with where it is. */
function unknownKeywords(schema: Schema, at = '#'): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(schema)) {
    if (!KEYWORDS.has(k)) out.push(`${at}/${k}`)
    if ((k === 'properties' || k === '$defs') && isObject(v))
      for (const [name, sub] of Object.entries(v)) if (isObject(sub)) out.push(...unknownKeywords(sub, `${at}/${k}/${name}`))
    if (['items', 'additionalProperties', 'if', 'then', 'else'].includes(k) && isObject(v)) out.push(...unknownKeywords(v, `${at}/${k}`))
  }
  return out
}

const typeOf = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' && Number.isInteger(v) ? 'integer' : typeof v
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The problems of `value` against `root`, each with its JSON path; [] when it passes. Throws on a keyword it does not
 *  know or a $ref that is not a local definition. */
function check(root: Schema, value: unknown): string[] {
  const problems: string[] = []
  const walk = (s: Schema, v: unknown, at: string, out: string[] = problems): void => {
    for (const k of Object.keys(s)) if (!KEYWORDS.has(k)) throw new Error(`the schema uses ${k} at ${at}, which this check does not know`)
    if (s.$ref !== undefined) {
      const m = typeof s.$ref === 'string' ? /^#\/\$defs\/([\w-]+)$/.exec(s.$ref) : null
      const target = m && isObject(root.$defs) ? root.$defs[m[1]] : undefined
      if (!isObject(target)) throw new Error(`${String(s.$ref)} at ${at} is not a local definition`)
      walk(target, v, at, out)
    }
    // `if` decides, and only `then` or `else` can fail: what `if` finds is not a problem of the value
    if (isObject(s.if)) {
      const probe: string[] = []
      walk(s.if, v, at, probe)
      const branch = probe.length === 0 ? s.then : s.else
      if (isObject(branch)) walk(branch, v, at, out)
    }
    if (s.type !== undefined) {
      const types = [s.type].flat() as string[]
      const t = typeOf(v)
      if (!types.some((x) => x === t || (x === 'number' && t === 'integer'))) {
        out.push(`${at}: not ${types.join(' or ')}`)
        return
      }
    }
    if (Array.isArray(s.enum) && !s.enum.some((e) => same(e, v))) out.push(`${at}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`)
    if ('const' in s && !same(s.const, v)) out.push(`${at}: not ${JSON.stringify(s.const)}`)
    if (typeof v === 'string') {
      const length = [...v].length
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push(`${at}: ${JSON.stringify(v)} does not match ${s.pattern}`)
      if (typeof s.minLength === 'number' && length < s.minLength) out.push(`${at}: shorter than ${s.minLength}`)
      if (typeof s.maxLength === 'number' && length > s.maxLength) out.push(`${at}: longer than ${s.maxLength}`)
    }
    if (Array.isArray(v)) {
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${at}: more than ${s.maxItems} items`)
      if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) out.push(`${at}: an item twice`)
      if (isObject(s.items)) v.forEach((x, i) => walk(s.items as Schema, x, `${at}[${i}]`, out))
    }
    if (isObject(v)) {
      if (Array.isArray(s.required)) for (const r of s.required) if (!Object.hasOwn(v, r)) out.push(`${at}: ${String(r)} is missing`)
      if (typeof s.maxProperties === 'number' && Object.keys(v).length > s.maxProperties) out.push(`${at}: more than ${s.maxProperties} keys`)
      const props = isObject(s.properties) ? s.properties : {}
      for (const [k, x] of Object.entries(v)) {
        if (isObject(props[k])) walk(props[k] as Schema, x, `${at}.${k}`, out)
        else if (s.additionalProperties === false) out.push(`${at}: ${k} is not allowed`)
        else if (isObject(s.additionalProperties)) walk(s.additionalProperties, x, `${at}.${k}`, out)
      }
    }
  }
  walk(root, value, '$')
  return problems
}

const schema = (): Schema => JSON.parse(read(schemaFile)) as Schema
/** The schema at a path of keys. */
const at = (s: Schema, ...keys: string[]): Schema => keys.reduce<Schema>((o, k) => o[k] as Schema, s)
const astera = (s: Schema, ...keys: string[]): Schema => at(s, 'properties', 'astera', 'properties', ...keys)
/** What the schema holds only for Plugin API 2, whose ui and contributions the parser reads (API 1 ignores both). */
const apiTwo = (s: Schema, ...keys: string[]): Schema => at(s, 'properties', 'astera', 'then', 'properties', ...keys)
const contributes = (s: Schema, kind: string): Schema => apiTwo(s, 'contributes', 'properties', kind)

/** Every manifest Astera ships or teaches: the init templates, the sample plugins, and the guide's package.json blocks
 *  the parser accepts. */
function corpus(): { where: string; manifest: unknown }[] {
  const out: { where: string; manifest: unknown }[] = []
  for (const kind of PLUGIN_TEMPLATES)
    out.push({ where: `template ${kind}`, manifest: JSON.parse(pluginTemplate(kind, `corpus-${kind}`, { id: 'Apache-2.0', year: 2026 })['package.json']) })
  const examples = path.join(root, 'examples', 'plugins')
  for (const name of readdirSync(examples)) {
    const file = path.join(examples, name, 'package.json')
    if (existsSync(file)) out.push({ where: `examples/plugins/${name}`, manifest: JSON.parse(readFileSync(file, 'utf8')) })
  }
  const blocks = [...read('docs/plugins.md').matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1])
  for (const [i, b] of blocks.entries()) {
    let m: unknown
    try {
      m = JSON.parse(b)
    } catch {
      continue
    }
    if (isObject(m) && 'astera' in m && parseManifest(m).ok) out.push({ where: `docs/plugins.md json block ${i + 1}`, manifest: m })
  }
  return out
}

describe('the check this test validates with', () => {
  const s: Schema = {
    $defs: { word: { type: 'string', pattern: '^[a-z]+$', minLength: 2, maxLength: 4 } },
    type: 'object',
    required: ['list'],
    properties: { list: { type: 'array', maxItems: 2, uniqueItems: true, items: { enum: ['a', 'b', 'c'] } }, word: { $ref: '#/$defs/word' }, n: { type: 'integer' } },
    additionalProperties: false
  }
  it('passes what the schema allows', () => {
    expect(check(s, { list: ['a', 'b'], word: 'abc', n: 3 })).toEqual([])
  })
  it('takes then or else as if decides', () => {
    const cond: Schema = { if: { properties: { v: { const: '2' } } }, then: { properties: { x: { type: 'string' } } }, else: { properties: { x: { type: 'number' } } } }
    expect(check(cond, { v: '2', x: 'a' })).toEqual([])
    expect(check(cond, { v: '2', x: 1 })).toEqual(['$.x: not string'])
    expect(check(cond, { v: '1', x: 1 })).toEqual([])
    expect(check(cond, { v: '1', x: 'a' })).toEqual(['$.x: not number'])
  })

  it('rejects a wrong type, an enum miss, a pattern miss, too many items, a duplicate, a missing key and an unknown key', () => {
    expect(check(s, { list: ['a'], n: 1.5 })).toEqual(['$.n: not integer'])
    expect(check(s, { list: ['z'] })).toHaveLength(1)
    expect(check(s, { list: ['a'], word: 'AB' })).toHaveLength(1)
    expect(check(s, { list: ['a'], word: 'abcde' })).toEqual(['$.word: longer than 4'])
    expect(check(s, { list: ['a', 'b', 'c'] })).toEqual(['$.list: more than 2 items'])
    expect(check(s, { list: ['a', 'a'] })).toEqual(['$.list: an item twice'])
    expect(check(s, {})).toEqual(['$: list is missing'])
    expect(check(s, { list: [], other: 1 })).toEqual(['$: other is not allowed'])
  })
  it('refuses a schema that uses a keyword it does not know', () => {
    expect(() => check({ type: 'string', format: 'email' }, 'x')).toThrow(/format/)
    expect(unknownKeywords({ properties: { a: { items: { minItems: 1 } } } })).toEqual(['#/properties/a/items/minItems'])
  })
})

describe('packages/plugin-sdk/manifest.schema.json', () => {
  it('uses only keywords the check knows', () => {
    expect(unknownKeywords(schema())).toEqual([])
  })

  it('ships in the plugin SDK where an editor finds it', () => {
    const pkg = JSON.parse(read('packages/plugin-sdk/package.json')) as { files: string[]; exports: Record<string, unknown> }
    expect(pkg.files).toContain('manifest.schema.json')
    expect(pkg.exports['./manifest.schema.json']).toBe('./manifest.schema.json')
  })

  it('says that astera plugins validate is the authority', () => {
    expect(schema().description).toMatch(/astera plugins validate/)
  })

  it("holds the parser's lists", () => {
    const s = schema()
    expect(astera(s, 'apiVersion').enum).toEqual([...PLUGIN_API_VERSIONS])
    expect(at(astera(s, 'capabilities'), 'items').enum).toEqual([...PLUGIN_CAPABILITIES])
    expect(at(astera(s, 'permissions'), 'items').enum).toEqual([...PLUGIN_PERMISSIONS, ...PLUGIN_UI_PERMISSIONS])
    expect(at(s, '$defs', 'theme', 'properties', 'base').enum).toEqual(THEMES.map((t) => t.id))
    expect(Object.keys(at(s, '$defs', 'theme', 'properties', 'colors', 'properties'))).toEqual(Object.keys(themeById(DEFAULT_THEME_ID).colors))
    expect(at(s, '$defs', 'sidebarView', 'properties', 'icon').enum).toEqual([...SIDEBAR_ICONS])
    expect(at(s, '$defs', 'setting', 'properties', 'type').enum).toEqual([...SETTING_TYPES])
    expect(Object.keys(at(s, '$defs', 'setting', 'properties'))).toEqual([...SETTING_KEYWORDS])
  })

  it("holds the parser's limits", () => {
    const s = schema()
    expect(contributes(s, 'commands').maxItems).toBe(MANIFEST_MAX.commands)
    expect(contributes(s, 'panels').maxItems).toBe(MANIFEST_MAX.panels)
    expect(contributes(s, 'sidebar').maxItems).toBe(PLUGIN_CONTRIBUTION_LIMITS.sidebar)
    expect(contributes(s, 'statusBar').maxItems).toBe(PLUGIN_CONTRIBUTION_LIMITS.statusBar)
    expect(contributes(s, 'themes').maxItems).toBe(PLUGIN_CONTRIBUTION_LIMITS.themes)
    expect(at(s, '$defs', 'statusItem', 'properties', 'text').maxLength).toBe(PLUGIN_CONTRIBUTION_LIMITS.statusText)
    expect(at(s, '$defs', 'title').maxLength).toBe(MANIFEST_MAX.title)
    expect(at(s, 'properties', 'name').maxLength).toBe(MANIFEST_MAX.name)
    expect(at(s, 'properties', 'displayName').maxLength).toBe(MANIFEST_MAX.displayName)
    expect(at(s, '$defs', 'panel', 'properties', 'fileTypes').maxItems).toBe(BROKER_LIMITS.fileTypesMax)
    expect(astera(s, 'network', 'properties', 'origins').maxItems).toBe(BROKER_LIMITS.declaredOriginsMax)
    expect(at(s, '$defs', 'settingsSchema', 'properties', 'properties').maxProperties).toBe(SETTINGS_MAX)
  })

  it("holds the limits of a declared agent that a schema can say", () => {
    const s = schema()
    const L = AGENT_DECLARATION_LIMITS
    const agent = (...p: string[]): Record<string, unknown> => at(s, '$defs', 'agent', 'properties', ...p)
    expect(contributes(s, 'agents').maxItems).toBe(L.agents)
    expect(agent('name').maxLength).toBe(L.name)
    expect(agent('publisher').maxLength).toBe(L.publisher)
    expect(agent('icon', 'properties', 'd').maxLength).toBe(L.iconPath)
    expect(at(s, '$defs', 'agentArgs').maxItems).toBe(L.args)
    expect(at(s, '$defs', 'agentArgs', 'items').maxLength).toBe(L.arg)
    expect(agent('version', 'properties', 'args').maxItems).toBe(L.versionArgs)
    expect(agent('version', 'properties', 'min').pattern).toBe(MANIFEST_PATTERNS.version.source)
    expect(agent('install', 'properties', 'command', 'properties', 'win32').maxLength).toBe(L.installCommand)
    expect(agent('roles', 'items').enum).toEqual([...ROLES])
    expect(agent('acp', 'properties', 'signIn').maxItems).toBe(L.signInPhrases)
    expect(agent('acp', 'properties', 'signIn', 'items').maxLength).toBe(L.signInPhrase)
    expect(at(s, '$defs', 'agentText').maxLength).toBe(L.hint)
    expect(at(s, '$defs', 'agentEnv').pattern).toBe(HOME_ENV.source)
    expect(agent('account', 'properties', 'secretFiles').maxItems).toBe(L.secretFiles)
    expect(agent('account', 'properties', 'secretDirs').maxItems).toBe(L.secretDirs)
    expect(agent('account', 'properties', 'clearEnv').maxItems).toBe(L.clearEnv)
    expect(agent('account', 'properties', 'signIn', 'properties', 'args').maxItems).toBe(L.signInArgs)
    expect(agent('account', 'properties', 'signedIn', 'properties', 'files').maxItems).toBe(L.signedInFiles)
  })

  it("holds the parser's patterns", () => {
    const s = schema()
    expect(at(s, 'properties', 'name').pattern).toBe(MANIFEST_PATTERNS.name.source)
    expect(at(s, 'properties', 'version').pattern).toBe(MANIFEST_PATTERNS.version.source)
    expect(astera(s, 'minAsteraVersion').pattern).toBe(MANIFEST_PATTERNS.version.source)
    expect(at(s, '$defs', 'contributionId').pattern).toBe(MANIFEST_PATTERNS.contributionId.source)
    expect(at(s, '$defs', 'panel', 'properties', 'fileTypes', 'items').pattern).toBe(MANIFEST_PATTERNS.extension.source)
  })

  it('accepts every manifest Astera ships or teaches, as the parser does', () => {
    const s = schema()
    const all = corpus()
    expect(all.length).toBeGreaterThanOrEqual(10)
    for (const { where, manifest } of all) {
      expect(parseManifest(manifest).ok, where).toBe(true)
      expect(check(s, manifest), where).toEqual([])
    }
  })

  // Final review minors: what the parser accepts without a word, the schema accepts too; and the npm fields an editor
  // sees in a real package.json raise nothing
  it('accepts what the parser ignores, and the npm fields of a real package.json', () => {
    const s = schema()
    const host = JSON.parse(pluginTemplate('host', 'npm-fields', { id: 'Apache-2.0', year: 2026 })['package.json']) as Record<string, unknown>
    for (const [where, m] of [
      // API 1 reads neither ui nor contributes
      ['API 1 with a ui and contributes it ignores', { name: 'api-one', version: '1.0.0', astera: { apiVersion: '1', entry: 'index.js', ui: 'page.htm', contributes: 'junk' } }],
      // engines that is not an object holds no engines.astera
      ['engines that is not an object', { name: 'engines-text', version: '1.0.0', engines: 'node >= 22', astera: { apiVersion: '2', entry: 'index.js' } }],
      [
        'npm fields',
        { ...host, scripts: { build: 'node build.mjs' }, files: ['index.js', 'README.md'], dependencies: { leftpad: '1.0.0' }, bundleDependencies: ['leftpad'] }
      ]
    ] as const) {
      expect(parseManifest(m).ok, where).toBe(true)
      expect(check(s, m), where).toEqual([])
    }
  })

  it("holds the settings parser's own limits", () => {
    const setting = at(schema(), '$defs', 'setting', 'properties')
    expect(at(setting, 'title').maxLength).toBe(SETTING_LIMITS.title)
    expect(at(setting, 'description').maxLength).toBe(SETTING_LIMITS.description)
    expect(at(setting, 'enum').maxItems).toBe(SETTING_LIMITS.enum)
  })

  it('refuses what the parser refuses for its lists and limits', () => {
    const s = schema()
    const base = JSON.parse(pluginTemplate('ui', 'refused', { id: 'Apache-2.0', year: 2026 })['package.json']) as { astera: Record<string, unknown> }
    const withAstera = (patch: Record<string, unknown>): unknown => ({ ...base, astera: { ...base.astera, ...patch } })
    const panels = (base.astera.contributes as { panels: { id: string }[] }).panels
    const commands = Array.from({ length: MANIFEST_MAX.commands + 1 }, (_, i) => ({ id: `c${i}`, title: `C ${i}`, panel: panels[0].id }))
    for (const m of [
      withAstera({ permissions: [...(base.astera.permissions as string[]), 'files.delete'] }),
      withAstera({ capabilities: ['cron'] }),
      withAstera({ contributes: { ...(base.astera.contributes as object), commands } })
    ]) {
      expect(parseManifest(m).ok).toBe(false)
      expect(check(s, m)).not.toEqual([])
    }
  })

  it('takes a plugin that declares agents, and refuses what it can say of a bad declaration', () => {
    const s = schema()
    const agent = {
      id: 'mock',
      name: 'Mock Agent',
      publisher: 'Acme',
      icon: { viewBox: '0 0 24 24', d: 'M12 2a10 10 0 1 0 0 20Z' },
      command: 'mock-agent',
      version: { args: ['--version'], min: '1.2.0' },
      install: { docs: 'https://example.com/mock', command: { win32: 'npm i -g mock-agent' } },
      roles: ['interactive', 'worker', 'reviewer'],
      acp: { args: ['acp'], openMs: 120000, cancelMs: 10000, closeGraceMs: 2000, signIn: ['not signed in', 'run mock login'] },
      terminal: { args: [], prompt: { args: ['--prompt', '{prompt}'] }, resume: { args: ['--resume', '{id}'] }, skip: { args: ['--yes'] }, status: 'osc7501', ready: 'Type a message' },
      account: { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: ['auth.json'], secretDirs: [], clearEnv: ['MOCK_API_KEY'], signIn: { in: 'terminal', args: ['login'] }, signedIn: { files: ['auth.json'] } }
    }
    const pkg = (agents: unknown[]): Record<string, unknown> => ({
      name: '@acme/mock-agents',
      version: '1.0.0',
      engines: { astera: '>=1.5.12' },
      astera: { apiVersion: '2', permissions: ['agents.register'], contributes: { agents } }
    })
    expect(parseManifest(pkg([agent])).ok).toBe(true)
    expect(check(s, pkg([agent]))).toEqual([])
    for (const bad of [
      [1, 2, 3, 4, 5].map((n) => ({ ...agent, id: `m${n}`, command: `mock-${n}` })),
      [{ ...agent, roles: ['boss'] }],
      [{ ...agent, terminal: { ...agent.terminal, status: 'plugin' } }],
      [{ ...agent, account: { ...agent.account, homeEnv: 'mock_home' } }],
      [{ ...agent, command: undefined, script: 'dist/echo.exe' }]
    ]) {
      expect(parseManifest(pkg(bad)).ok).toBe(false)
      expect(check(s, JSON.parse(JSON.stringify(pkg(bad))))).not.toEqual([])
    }
  })
})
