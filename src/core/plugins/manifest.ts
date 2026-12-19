// A plugin's manifest: the `astera` field of its package.json (SDK + Plugin spec §10, plugin runtime design P3). Pure,
// so the Host, the CLI and the app read a plugin by the same rules. What it may ask Astera for is design §2's table;
// whether this Astera runs it is `incompatibility` (spec §29).

import { parseSettingsSchema, type SettingField } from './settings'
import { pluginThemeProblem, type PluginThemeDecl } from './pluginThemes'
import type { ThemeColors, ThemeId } from '../theme/themes'
import { BROKER_LIMITS, originOf, type OriginAccess } from './broker'
import { isSidebarIcon, type SidebarIconName } from './sidebarIcons'
import { agentDeclarationsOf, agentsEnginesProblem, type AgentDeclaration } from './agentDeclarations'

/** The Plugin API versions this Astera speaks (spec §28): versioned apart from the Host protocol. API 2 (Workspace &
 *  Plugin Platform V2, spec E2) adds a UI page, contributed commands and panels, and an engines range, and makes the host
 *  entry optional; a v1 manifest reads exactly as before. */
export const PLUGIN_API_VERSIONS = ['1', '2'] as const

/** Spec §10's P0 capability types, and `agent-tool` (plugin agent tools design §1). Which of them this Astera serves is
 *  the Host's to say (design P8). */
export const PLUGIN_CAPABILITIES = ['event', 'job-source', 'completion-check', 'notification', 'agent-tool'] as const
export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number]
/** The plugin capabilities this Astera serves (design P8): `event` and `notification` from plugin Phase 3, `job-source`
 *  from Phase 4, `completion-check` from Phase 5, `agent-tool` from the plugin agent tools design. A plugin that names
 *  another one installs and does not run; docs/plugins.md names each of those as not yet (pluginsDoc.test.ts). */
export const PLUGIN_SERVED_CAPABILITIES: readonly PluginCapability[] = ['event', 'notification', 'job-source', 'completion-check', 'agent-tool']

/** A property of an agent tool's input: the subset of JSON Schema the Host checks a call against (plugin agent tools
 *  design §1). */
export type AgentToolProp =
  | { type: 'string'; description?: string; maxLength?: number; enum?: string[] }
  | { type: 'integer' | 'number'; description?: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description?: string }
  | { type: 'array'; description?: string; items: { type: 'string' }; maxItems?: number }
export type AgentToolSchema = { type: 'object'; properties: Record<string, AgentToolProp>; required?: string[] }
/** A tool a plugin offers agents (`astera.agentTools`), answered by its entry's `callTool`. */
export interface AgentToolDecl {
  name: string
  title: string
  description: string
  /** `change` waits for the person's approval in the plugin's panel. */
  effect: 'read' | 'change'
  input: AgentToolSchema
}
export const AGENT_TOOLS_MAX = 20
export const AGENT_TOOL_TITLE_MAX = 80
export const AGENT_TOOL_DESCRIPTION_MAX = 1000
const AGENT_TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/
/** An input property's name: what every agent's tool schema accepts (final review M10). */
const AGENT_TOOL_PROP_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const AGENT_TOOL_PROPS_MAX = 30
const AGENT_TOOL_PROP_DESCRIPTION_MAX = 500
/** A description may run over lines; no other control character reaches an agent or a terminal (final review M10). */
const DESCRIPTION_CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/

/** Spec §11's permissions, completed so that every SDK command has exactly one (design §2). */
export const PLUGIN_PERMISSIONS = [
  'projects.read',
  'jobs.read',
  'jobs.create',
  'jobs.run',
  'runs.read',
  'runs.control',
  'tasks.read',
  'tasks.write',
  'questions.read',
  'questions.answer',
  'completion.read',
  'events.subscribe',
  'github.read',
  'github.write',
  'how-it-works.read'
] as const
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number]

/** What a plugin's UI may do (API 2 only), kept apart from the Host command permissions above, which each open SDK methods
 *  (core/host/pluginGate.ts): contribute commands, contribute panels, read which project is open, and, through the panel
 *  broker (PE-B part 1), make the network requests the person allows and read and save the files the person picks. */
export const PLUGIN_UI_PERMISSIONS = [
  'commands.register',
  'panels.register',
  'workspace.read',
  'themes.register',
  'network.request',
  'files.read',
  'files.write',
  'agents.register'
] as const
/** The UI permissions that need no page: a theme is colours, which the app applies itself (Phase 2 remaining); a declared
 *  agent is a program Astera starts itself (provider plugin SDK design §6). */
const PAGELESS_UI_PERMISSIONS: readonly string[] = ['themes.register', 'agents.register']
export type PluginUiPermission = (typeof PLUGIN_UI_PERMISSIONS)[number]

/** The permission a capability cannot work without (plugin Phase 3 N4): `event` and `notification` hand the plugin
 *  event content, which `events.subscribe` is the grant for. */
const CAPABILITY_NEEDS: Partial<Record<PluginCapability, PluginPermission>> = { event: 'events.subscribe', notification: 'events.subscribe' }

/** Why `capabilities` cannot work with `permissions` (those a manifest asks for, or those a person granted), or null. */
export function capabilityPermissionProblem(capabilities: readonly PluginCapability[], permissions: readonly string[]): string | null {
  for (const c of capabilities) {
    const need = CAPABILITY_NEEDS[c]
    if (need !== undefined && !permissions.includes(need)) return `the ${c} capability needs the ${need} permission`
  }
  return null
}

/** The key a contributed command or panel is registered under: the plugin id, a colon, its own id. No npm name, no
 *  contribution id and no core action id (`area.verb`) holds a colon, so a plugin's `run` command can never read as the
 *  core `run.run` action (final review M6). */
export type ContributionKey = `${string}:${string}`
export const contributionKey = (pluginId: string, id: string): ContributionKey => `${pluginId}:${id}`

/** The host of a plugin's pages on the plugin scheme (ADR-008): its id, a scoped one written `scope+name`, which no npm
 *  name can be, so `@acme/x` and a plugin named `acme` never share a host (final review M5). */
export const pluginSchemeHost = (id: string): string => id.replace(/^@/, '').replace('/', '+')

/** The permission each kind of contribution cannot work without (API 2), or null. */
export function contributionPermissionProblem(c: PluginContributions, permissions: readonly string[]): string | null {
  if (c.commands.length > 0 && !permissions.includes('commands.register')) return 'contributing commands needs the commands.register permission'
  if (c.panels.length > 0 && !permissions.includes('panels.register')) return 'contributing panels needs the panels.register permission'
  if ((c.statusBar?.length ?? 0) > 0 && !permissions.includes('commands.register')) return 'contributing status bar items needs the commands.register permission'
  if ((c.themes?.length ?? 0) > 0 && !permissions.includes('themes.register')) return 'contributing themes needs the themes.register permission'
  if (c.panels.some((p) => (p.fileTypes?.length ?? 0) > 0) && !permissions.includes('files.read')) return 'a panel’s fileTypes needs the files.read permission'
  if ((c.agents?.length ?? 0) > 0 && !permissions.includes('agents.register')) return 'contributing agents needs the agents.register permission'
  return null
}

/** Shown wherever a person approves a plugin (spec §31, design P1): permissions are not a sandbox. */
export const PLUGIN_TRUST_WARNING =
  'Plugins run trusted code on this machine: a plugin can do anything you can, and its permissions limit only what it asks Astera for.'

/** Shown instead, before a person approves a plugin with a UI and no host entry (ADR-008: restricted UI). */
export const PLUGIN_RESTRICTED_UI_NOTICE =
  'This plugin only shows pages in Astera panels: it starts no program on this machine, and it reaches Astera only through the permissions it asks for.'

/** Shown instead, before a person approves a plugin with neither a host entry nor a UI (Phase 2 remaining): themes only. */
export const PLUGIN_DECLARATIVE_NOTICE =
  'This plugin only adds themes: it runs no code and shows no page, and Astera applies its colours itself.'

/** A trust level in the CLI's and the Host's words (final review M3): an unknown one as trusted code. */
export const trustWords = (trust: unknown): string => (trust === 'restricted-ui' ? 'restricted UI' : trust === 'declarative' ? 'themes only' : 'trusted code')

/** Derived, never declared (ADR-008): a host entry is native code with the person's rights; a UI alone is restricted;
 *  neither is declarative, colours the app applies itself (Phase 2 remaining). */
export type PluginTrust = 'trusted' | 'restricted-ui' | 'declarative'

export interface PluginContributions {
  /** Phase 2: a command opens its panel. */
  commands: { id: string; title: string; panel: string }[]
  /** `fileTypes` (PE-B part 1): the extensions, lower case and without a dot, whose files "Open in <panel>" offers. */
  panels: { id: string; title: string; fileTypes?: string[] }[]
  /** Phase 2 remaining, each present only when declared: a panel shown in the sidebar from a rail button. */
  sidebar?: { id: string; title: string; panel: string; icon?: SidebarIconName }[]
  /** A short text in the status bar that runs one of the plugin's commands. */
  statusBar?: { id: string; text: string; command: string }[]
  /** Colour themes over a built-in base (pluginThemes.ts). */
  themes?: PluginThemeDecl[]
  /** Agents Astera starts itself, over ACP or in a terminal (agentDeclarations.ts). */
  agents?: AgentDeclaration[]
}

export interface PluginManifest {
  /** The package name: unique on npm, and what every command names the plugin by (design P3). */
  id: string
  name: string
  displayName: string
  version: string
  description?: string
  apiVersion: string
  /** The Node file the Host starts, relative to the plugin's folder and never leaving it. Always there in API 1; an API 2
   *  plugin without one runs no code outside its panels. */
  entry?: string
  /** API 2: the .html page the plugin's panels show, relative to its folder. */
  ui?: string
  capabilities: PluginCapability[]
  permissions: (PluginPermission | PluginUiPermission)[]
  minAsteraVersion?: string
  /** `engines.astera` at the top of package.json: comparators all of which this Astera must satisfy. */
  engines?: string
  /** API 2's `astera.contributes`; empty for API 1. */
  contributes: PluginContributions
  trust: PluginTrust
  /** `astera.settingsSchema`, read (settings.ts); none when the plugin has no settings. */
  settings: SettingField[]
  /** `astera.network.origins` (API 2, PE-B part 1): the origins the plugin always needs, granted with the install. */
  network?: { origins: { origin: string; access: OriginAccess }[] }
  /** `astera.agentTools` (plugin agent tools design §1): present only when the plugin declares tools. */
  agentTools?: AgentToolDecl[]
}

/** npm's rule for new names, which also leaves out `~`: on Windows `astera~1` can be another folder's short name. */
const NAME = /^(?:@[a-z0-9-][a-z0-9-._]*\/)?[a-z0-9-][a-z0-9-._]*$/
/** A part of a name Windows will not keep as a folder of its own: a device name (with or without an extension), or one
 *  ending in a dot, which it drops. */
const NOT_A_FOLDER = /^(?:(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?|.*\.)$/
const NAME_MAX = 214
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
/** A semver version, as a manifest's `version` must be; an npm install's `expect.version` too (2e final review I3). */
export const isSemver = (v: unknown): v is string => typeof v === 'string' && SEMVER.test(v)
const DISPLAY_NAME_MAX = 64
const DESCRIPTION_MAX = 500
/** Control characters other than a tab (final review m5): the approval message prints the displayName and the
 *  description, where a line feed could fake lines ahead of the permissions and an escape could repaint the terminal. */
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f-\x9f]/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Why `name` cannot be a plugin's package name, or null: npm's rule for new names, as one folder on every platform. A
 *  manifest's name and an npm spec's (npmSpec.ts) are read by the same rule. */
export function npmNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > NAME_MAX || !NAME.test(name)) return `name ${JSON.stringify(name ?? null)} is not an npm package name`
  if (name.replace(/^@/, '').split('/').some((part) => NOT_A_FOLDER.test(part))) return `name ${JSON.stringify(name)} cannot be a folder of its own on Windows`
  return null
}

/** A relative path that cannot leave the folder it is read in, on any platform, and is not a URL (spec E2 refuses a
 *  remote entrypoint). */
export const pathProblem = (field: string, v: string): string | null => {
  if (/^[\\/]/.test(v) || /^[A-Za-z]:/.test(v)) return `${field} ${v} is not relative to the plugin`
  if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(v)) return `${field} ${v} is a URL; it must be a file in the plugin`
  if (v.split(/[\\/]/).includes('..')) return `${field} ${v} leaves the plugin`
  return null
}

const entryProblem = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return 'astera.entry is missing: the file Astera starts, relative to the plugin'
  return pathProblem('astera.entry', v)
}

/** The UI page: a relative .html file, with no query or fragment the scheme would read as something else. */
const uiProblem = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return 'astera.ui must be the .html page the plugin’s panels show, relative to the plugin'
  const where = pathProblem('astera.ui', v)
  if (where !== null) return where
  if (/[?#]/.test(v)) return `astera.ui ${v} holds a ? or #; it must be a plain file name`
  // The scheme decodes a URL path and Windows drops a trailing dot or space: what the install checks must be exactly the
  // file the panel is later served (final review M2)
  if (/[%\\]/.test(v) || CONTROL.test(v) || /\t/.test(v)) return `astera.ui ${v} holds %, a backslash or a control character: use / between folders`
  // A leading ./ is how many packages write a path; any other . part, empty part or part ending in a dot or space is not
  if (v.replace(/^\.\//, '').split('/').some((part) => part === '' || /[. ]$/.test(part)))
    return `astera.ui ${v} has an empty part, or one ending in a dot or a space`
  if (!/\.html$/i.test(v)) return `astera.ui ${v} is not an .html file`
  return null
}

/** Characters that hide or reorder text: a title sits beside core actions in the palette (final review M10). */
/** Characters a person cannot see, or that turn the text around them: a title or name holding one can read as another. */
export const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/

const CONTRIBUTION_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
const TITLE_MAX = 64
const MAX_COMMANDS = 50
const MAX_PANELS = 20
/** The Phase 2 remaining contributions' limits, as docs/plugins.md states them. */
export const PLUGIN_CONTRIBUTION_LIMITS = { sidebar: 2, statusBar: 2, statusText: 24, themes: 4 } as const
const MAX_SIDEBAR = PLUGIN_CONTRIBUTION_LIMITS.sidebar
const MAX_STATUS_ITEMS = PLUGIN_CONTRIBUTION_LIMITS.statusBar
const STATUS_TEXT_MAX = PLUGIN_CONTRIBUTION_LIMITS.statusText

/** Why a status bar text a plugin's Host code sets cannot be shown, or null (batch C design §1a): the rules of an item's
 *  manifest text, at most STATUS_TEXT_MAX characters with no control, invisible or direction-changing character. */
export function statusTextProblem(text: string): string | null {
  if (text.length > STATUS_TEXT_MAX) return `a status bar text is at most ${STATUS_TEXT_MAX} characters`
  if (text !== '' && text.trim() === '') return "a status bar text needs a visible character; an empty text shows the manifest's"
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text) || INVISIBLE.test(text)) return 'a status bar text is one line of plain text'
  return null
}

const MAX_THEMES = PLUGIN_CONTRIBUTION_LIMITS.themes

/** `astera.contributes` (API 2), with each problem named by its field. */
function contributionsOf(v: unknown, problems: string[]): PluginContributions {
  const out: PluginContributions = { commands: [], panels: [] }
  if (v === undefined) return out
  if (!isObject(v)) {
    problems.push('astera.contributes is not an object')
    return out
  }
  const items = (
    kind: 'commands' | 'panels' | 'sidebar' | 'statusBar' | 'themes',
    max: number,
    textField: 'title' | 'text' = 'title',
    textMax = TITLE_MAX
  ): Record<string, unknown>[] => {
    const field = `astera.contributes.${kind}`
    const list = v[kind]
    if (list === undefined) return []
    if (!Array.isArray(list)) {
      problems.push(`${field} is not a list`)
      return []
    }
    if (list.length > max) {
      problems.push(`${field} lists ${list.length}; at most ${max}`)
      return []
    }
    const seen = new Set<string>()
    const kept: Record<string, unknown>[] = []
    for (const item of list) {
      if (!isObject(item)) {
        problems.push(`${field}: an entry is not an object`)
        continue
      }
      const id = item.id
      if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
        problems.push(`${field}: ${String(id)} is not an id of lower-case letters, digits and . _ - (at most ${TITLE_MAX})`)
        continue
      }
      if (seen.has(id)) {
        problems.push(`${field} names ${id} twice`)
        continue
      }
      seen.add(id)
      const raw = item[textField]
      const title = typeof raw === 'string' ? raw.trim() : ''
      if (title === '' || title.length > textMax) {
        problems.push(`${field}: ${id} needs a ${textField} of 1 to ${textMax} characters`)
        continue
      }
      if (CONTROL.test(title)) {
        problems.push(`${field}: ${id}’s ${textField} holds a control character`)
        continue
      }
      if (INVISIBLE.test(title)) {
        problems.push(`${field}: ${id}’s ${textField} holds an invisible or direction-changing character`)
        continue
      }
      kept.push({ ...item, id, [textField]: title })
    }
    return kept
  }
  out.panels = items('panels', MAX_PANELS).map((p) => {
    const fileTypes = fileTypesOf(p.id as string, p.fileTypes, problems)
    return { id: p.id as string, title: p.title as string, ...(fileTypes !== undefined ? { fileTypes } : {}) }
  })
  const panelIds = new Set(out.panels.map((p) => p.id))
  for (const c of items('commands', MAX_COMMANDS)) {
    const panel = c.panel
    if (typeof panel !== 'string' || panel === '') {
      problems.push(`astera.contributes.commands: ${String(c.id)} names no panel to open`)
      continue
    }
    if (!panelIds.has(panel)) {
      problems.push(`astera.contributes.commands: ${String(c.id)} opens ${panel}, which is not a contributed panel`)
      continue
    }
    out.commands.push({ id: c.id as string, title: c.title as string, panel })
  }
  const sidebar: NonNullable<PluginContributions['sidebar']> = []
  for (const sv of items('sidebar', MAX_SIDEBAR)) {
    const panel = sv.panel
    if (typeof panel !== 'string' || !panelIds.has(panel)) {
      problems.push(`astera.contributes.sidebar: ${String(sv.id)} shows ${String(panel)}, which is not a contributed panel`)
      continue
    }
    // Plugin rail icons: one of Astera's own icons by name; any other value is left out and the rail draws the puzzle
    sidebar.push({ id: sv.id as string, title: sv.title as string, panel, ...(isSidebarIcon(sv.icon) ? { icon: sv.icon } : {}) })
  }
  if (sidebar.length > 0) out.sidebar = sidebar
  const commandIds = new Set(out.commands.map((c) => c.id))
  const statusBar: NonNullable<PluginContributions['statusBar']> = []
  for (const si of items('statusBar', MAX_STATUS_ITEMS, 'text', STATUS_TEXT_MAX)) {
    const command = si.command
    if (typeof command !== 'string' || !commandIds.has(command)) {
      problems.push(`astera.contributes.statusBar: ${String(si.id)} runs ${String(command)}, which is not a contributed command`)
      continue
    }
    statusBar.push({ id: si.id as string, text: si.text as string, command })
  }
  if (statusBar.length > 0) out.statusBar = statusBar
  const themes: PluginThemeDecl[] = []
  for (const th of items('themes', MAX_THEMES)) {
    const problem = pluginThemeProblem(th)
    if (problem !== null) {
      problems.push(`astera.contributes.themes: ${String(th.id)}: ${problem}`)
      continue
    }
    themes.push({ id: th.id as string, title: th.title as string, base: th.base as ThemeId, colors: { ...(th.colors as Partial<ThemeColors>) } })
  }
  if (themes.length > 0) out.themes = themes
  const agents = agentDeclarationsOf(v.agents, problems)
  if (agents.length > 0) out.agents = agents
  return out
}

const EXTENSION = /^[a-z0-9][a-z0-9+_-]{0,15}$/

/** The limits and patterns above that the SDK's manifest JSON Schema repeats (packages/plugin-sdk/manifest.schema.json),
 *  for the test that holds the two together (manifestSchema.test.ts). */
export const MANIFEST_MAX = { name: NAME_MAX, displayName: DISPLAY_NAME_MAX, title: TITLE_MAX, commands: MAX_COMMANDS, panels: MAX_PANELS } as const
export const MANIFEST_PATTERNS = { name: NAME, version: SEMVER, contributionId: CONTRIBUTION_ID, extension: EXTENSION } as const

/** A panel's `fileTypes`, or undefined when it declares none. */
function fileTypesOf(id: string, v: unknown, problems: string[]): string[] | undefined {
  if (v === undefined) return undefined
  const field = `astera.contributes.panels: ${id}’s fileTypes`
  if (!Array.isArray(v)) {
    problems.push(`${field} is not a list`)
    return undefined
  }
  if (v.length > BROKER_LIMITS.fileTypesMax) {
    problems.push(`${field} lists ${v.length}; at most ${BROKER_LIMITS.fileTypesMax}`)
    return undefined
  }
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string' || !EXTENSION.test(x)) {
      problems.push(`${field}: ${String(x)} is not an extension (lower-case letters, digits, + _ -, no dot, at most 16)`)
      continue
    }
    if (!out.includes(x)) out.push(x)
  }
  return out
}

/** `astera.network` (API 2): the origins the plugin always needs, each canonical and named once. */
function networkOf(v: unknown, problems: string[]): PluginManifest['network'] {
  if (v === undefined) return undefined
  if (!isObject(v)) {
    problems.push('astera.network is not an object')
    return undefined
  }
  const list = v.origins
  if (list === undefined) return undefined
  if (!Array.isArray(list)) {
    problems.push('astera.network.origins is not a list')
    return undefined
  }
  if (list.length > BROKER_LIMITS.declaredOriginsMax) {
    problems.push(`astera.network.origins lists ${list.length}; at most ${BROKER_LIMITS.declaredOriginsMax}`)
    return undefined
  }
  const origins: { origin: string; access: OriginAccess }[] = []
  for (const item of list) {
    if (!isObject(item)) {
      problems.push('astera.network.origins: an entry is not an object')
      continue
    }
    const origin = originOf(item.origin)
    if (origin === null) {
      problems.push(`astera.network.origins: ${String(item.origin)} is not an origin (https:// or http://, a host and an optional port, no path)`)
      continue
    }
    if (item.access !== 'read' && item.access !== 'send') {
      problems.push(`astera.network.origins: ${origin} needs access read or send`)
      continue
    }
    if (origins.some((o) => o.origin === origin)) {
      problems.push(`astera.network.origins names ${origin} twice`)
      continue
    }
    origins.push({ origin, access: item.access })
  }
  return { origins }
}

/** One property of an agent tool's input, kept to the subset the Host checks, or null. */
function agentToolPropOf(v: unknown): AgentToolProp | null {
  if (!isObject(v)) return null
  const description = typeof v.description === 'string' ? { description: v.description } : {}
  const nat = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0
  if (v.type === 'string') {
    if (v.maxLength !== undefined && !nat(v.maxLength)) return null
    if (v.enum !== undefined && !(Array.isArray(v.enum) && v.enum.length > 0 && v.enum.every((e) => typeof e === 'string'))) return null
    return { type: 'string', ...description, ...(v.maxLength !== undefined ? { maxLength: v.maxLength as number } : {}), ...(v.enum !== undefined ? { enum: v.enum as string[] } : {}) }
  }
  if (v.type === 'integer' || v.type === 'number') {
    const num = (x: unknown): boolean => x === undefined || (typeof x === 'number' && Number.isFinite(x))
    if (!num(v.minimum) || !num(v.maximum)) return null
    return { type: v.type, ...description, ...(v.minimum !== undefined ? { minimum: v.minimum as number } : {}), ...(v.maximum !== undefined ? { maximum: v.maximum as number } : {}) }
  }
  if (v.type === 'boolean') return { type: 'boolean', ...description }
  if (v.type === 'array') {
    if (!isObject(v.items) || v.items.type !== 'string') return null
    if (v.maxItems !== undefined && !nat(v.maxItems)) return null
    return { type: 'array', ...description, items: { type: 'string' }, ...(v.maxItems !== undefined ? { maxItems: v.maxItems as number } : {}) }
  }
  return null
}

/** `astera.agentTools` (plugin agent tools design §1): each tool checked, named once, at most AGENT_TOOLS_MAX. */
function agentToolsOf(v: unknown, problems: string[]): AgentToolDecl[] {
  const field = 'astera.agentTools'
  if (!Array.isArray(v)) {
    problems.push(`${field} is not a list`)
    return []
  }
  if (v.length > AGENT_TOOLS_MAX) {
    problems.push(`${field} lists ${v.length}; at most ${AGENT_TOOLS_MAX}`)
    return []
  }
  const out: AgentToolDecl[] = []
  for (const t of v) {
    if (!isObject(t)) {
      problems.push(`${field}: an entry is not an object`)
      continue
    }
    const name = t.name
    if (typeof name !== 'string' || !AGENT_TOOL_NAME.test(name)) {
      problems.push(`${field}: ${String(name)} is not a tool name (a lowercase letter, then up to 39 lowercase letters, digits or _)`)
      continue
    }
    if (out.some((x) => x.name === name)) {
      problems.push(`${field} names ${name} twice`)
      continue
    }
    const before = problems.length
    if (t.effect !== 'read' && t.effect !== 'change') problems.push(`${field}: ${name} needs effect read or change`)
    if (typeof t.title !== 'string' || t.title.trim() === '' || t.title.length > AGENT_TOOL_TITLE_MAX || CONTROL.test(t.title))
      problems.push(`${field}: ${name} needs a title of 1 to ${AGENT_TOOL_TITLE_MAX} characters`)
    if (
      typeof t.description !== 'string' ||
      t.description.trim() === '' ||
      t.description.length > AGENT_TOOL_DESCRIPTION_MAX ||
      DESCRIPTION_CONTROL.test(t.description)
    )
      problems.push(`${field}: ${name} needs a description of 1 to ${AGENT_TOOL_DESCRIPTION_MAX} characters`)
    const input = t.input
    const props: Array<[string, AgentToolProp]> = []
    let required: string[] | undefined
    if (!isObject(input) || input.type !== 'object' || !isObject(input.properties)) problems.push(`${field}: ${name} needs input as { type: "object", properties }`)
    else {
      const entries = Object.entries(input.properties)
      if (entries.length > AGENT_TOOL_PROPS_MAX) problems.push(`${field}: ${name} input has ${entries.length} properties; at most ${AGENT_TOOL_PROPS_MAX}`)
      else
        for (const [key, prop] of entries) {
          if (!AGENT_TOOL_PROP_NAME.test(key)) {
            problems.push(`${field}: ${name} input ${key} is not a property name (a letter, then up to 63 letters, digits or _)`)
            continue
          }
          const p = agentToolPropOf(prop)
          if (p === null) problems.push(`${field}: ${name} input ${key} is not string, integer, number, boolean or an array of strings`)
          else if (p.description !== undefined && (p.description.length > AGENT_TOOL_PROP_DESCRIPTION_MAX || DESCRIPTION_CONTROL.test(p.description)))
            problems.push(`${field}: ${name} input ${key} has a description over ${AGENT_TOOL_PROP_DESCRIPTION_MAX} characters`)
          else props.push([key, p])
        }
      if (input.required !== undefined) {
        if (!Array.isArray(input.required) || !input.required.every((r) => typeof r === 'string')) problems.push(`${field}: ${name} input required is not a list of names`)
        else {
          for (const r of input.required as string[]) if (!Object.hasOwn(input.properties, r)) problems.push(`${field}: ${name} requires ${r}, which is not one of its properties`)
          required = input.required as string[]
        }
      }
    }
    if (problems.length > before) continue
    out.push({
      name,
      title: t.title as string,
      description: t.description as string,
      effect: t.effect as 'read' | 'change',
      // Built from entries, so no name can reach the object's prototype
      input: { type: 'object', properties: Object.fromEntries(props), ...(required !== undefined ? { required } : {}) }
    })
  }
  return out
}

type Comparator = { op: '>=' | '>' | '<=' | '<' | '='; at: [number, number, number] }

/** The comparators of an engines range, or null when it is not one Astera reads. */
export function comparatorsOf(range: string): Comparator[] | null {
  const parts = range.trim().split(/\s+/).filter((p) => p !== '')
  if (parts.length === 0) return null
  const out: Comparator[] = []
  for (const p of parts) {
    const m = /^(>=|<=|>|<|=)?(\d+)\.(\d+)\.(\d+)$/.exec(p)
    if (!m) return null
    out.push({ op: (m[1] ?? '=') as Comparator['op'], at: [Number(m[2]), Number(m[3]), Number(m[4])] })
  }
  return out
}

const ENGINES_FORM =
  'use comparators such as ">=1.7.0 <2.0.0" (>=, >, <=, <, = or a bare version, all of them must hold)'

/** A list of known names without repeats; the problems use the field's own name. */
function namesOf<T extends string>(field: string, v: unknown, known: readonly T[], kind: string, problems: string[]): T[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) {
    problems.push(`${field} is not a list`)
    return []
  }
  const out: T[] = []
  for (const name of v) {
    if (typeof name !== 'string' || !(known as readonly string[]).includes(name)) {
      problems.push(`${field}: ${String(name)} is not a ${kind}; they are ${known.join(', ')}`)
      continue
    }
    if (out.includes(name as T)) {
      problems.push(`${field} names ${name} twice`)
      continue
    }
    out.push(name as T)
  }
  return out
}

/** Every problem with the package, or the manifest it holds. */
export function parseManifest(pkg: unknown): { ok: true; manifest: PluginManifest } | { ok: false; problems: string[] } {
  if (!isObject(pkg)) return { ok: false, problems: ['package.json is not a JSON object'] }
  const problems: string[] = []
  const { name, version, displayName, description, astera, engines } = pkg
  const named = npmNameProblem(name)
  if (named !== null) problems.push(named)
  if (typeof version !== 'string' || !SEMVER.test(version)) problems.push(`version ${JSON.stringify(version ?? null)} is not a semver version`)
  if (displayName !== undefined && (typeof displayName !== 'string' || displayName.trim() === '' || displayName.trim().length > DISPLAY_NAME_MAX))
    problems.push(`displayName must be text of 1 to ${DISPLAY_NAME_MAX} characters`)
  else if (typeof displayName === 'string' && CONTROL.test(displayName)) problems.push('displayName holds a control character')
  if (description !== undefined && typeof description !== 'string') problems.push('description must be text')
  else if (typeof description === 'string' && CONTROL.test(description)) problems.push('description holds a control character')
  if (astera === undefined) {
    problems.push('astera is missing: a plugin names its entry and Plugin API there')
    return { ok: false, problems }
  }
  if (!isObject(astera)) {
    problems.push('astera is not an object')
    return { ok: false, problems }
  }
  if (typeof astera.apiVersion !== 'string' || astera.apiVersion === '')
    problems.push(`astera.apiVersion is missing: the Plugin API the plugin is written for (${PLUGIN_API_VERSIONS.join(', ')})`)
  const v2 = astera.apiVersion === '2'
  // API 1 needs its entry, as it always did; API 2 takes an entry, a UI page or both
  const hasEntry = v2 ? astera.entry !== undefined : true
  const hasUi = v2 && astera.ui !== undefined
  if (hasEntry) {
    const entry = entryProblem(astera.entry)
    if (entry !== null) problems.push(entry)
  }
  if (hasUi) {
    const ui = uiProblem(astera.ui)
    if (ui !== null) problems.push(ui)
  }
  // A themes-only plugin is declarative: colours the app applies itself (Phase 2 remaining)
  const declaresThemes = v2 && isObject(astera.contributes) && Array.isArray(astera.contributes.themes) && astera.contributes.themes.length > 0
  // A plugin that declares agents needs nothing else: Astera starts them itself (provider plugin SDK design §6)
  const declaresAgents = isObject(astera.contributes) && Array.isArray(astera.contributes.agents) && astera.contributes.agents.length > 0
  if (!v2 && declaresAgents) problems.push('astera.contributes.agents needs Plugin API 2')
  if (v2 && !hasEntry && !hasUi && !declaresThemes && !declaresAgents)
    problems.push('astera needs an entry, a ui, themes, agents or a mix: the Node file Astera starts, the page its panels show, the themes or agents it adds')
  const capabilities = namesOf('astera.capabilities', astera.capabilities, PLUGIN_CAPABILITIES, 'capability', problems)
  let asked: unknown = astera.permissions
  if (!v2 && Array.isArray(asked)) {
    // The UI permissions mean nothing to an API 1 plugin, which has no UI: said as such rather than as unknown names
    for (const p of asked) if ((PLUGIN_UI_PERMISSIONS as readonly unknown[]).includes(p)) problems.push(`astera.permissions: ${String(p)} needs Plugin API 2`)
    asked = asked.filter((p) => !(PLUGIN_UI_PERMISSIONS as readonly unknown[]).includes(p))
  }
  const permissions = namesOf<PluginPermission | PluginUiPermission>(
    'astera.permissions',
    asked,
    v2 ? [...PLUGIN_PERMISSIONS, ...PLUGIN_UI_PERMISSIONS] : PLUGIN_PERMISSIONS,
    'permission',
    problems
  )
  const needs = capabilityPermissionProblem(capabilities, permissions)
  if (needs !== null) problems.push(needs)
  const declaresTools = astera.agentTools !== undefined && !(Array.isArray(astera.agentTools) && astera.agentTools.length === 0)
  if (declaresTools && !capabilities.includes('agent-tool')) problems.push('astera.agentTools needs the agent-tool capability')
  else if (!declaresTools && capabilities.includes('agent-tool')) problems.push('the agent-tool capability needs astera.agentTools')
  const agentTools = declaresTools && capabilities.includes('agent-tool') ? agentToolsOf(astera.agentTools, problems) : []
  if (v2 && !hasEntry) {
    // A restricted UI plugin runs no program (ADR-008): a capability is served by a host program, settings are handed to
    // one, and a Host command permission is what a host program calls with (final review I1, I2)
    if (capabilities.length > 0) problems.push('astera.capabilities needs astera.entry: only a plugin’s host program serves them')
    if (astera.settingsSchema !== undefined) problems.push('astera.settingsSchema needs astera.entry: settings reach a plugin’s host program')
    for (const p of permissions)
      if ((PLUGIN_PERMISSIONS as readonly string[]).includes(p))
        problems.push(`astera.permissions: ${p} needs astera.entry; a plugin with no host entry asks only for ${PLUGIN_UI_PERMISSIONS.join(', ')}`)
  }
  if (v2 && !hasUi) {
    // A UI permission means nothing to a plugin with no page (final review M8)
    for (const p of permissions)
      if ((PLUGIN_UI_PERMISSIONS as readonly string[]).includes(p) && !PAGELESS_UI_PERMISSIONS.includes(p)) problems.push(`astera.permissions: ${p} needs astera.ui`)
  }
  const contributes = v2 ? contributionsOf(astera.contributes, problems) : { commands: [], panels: [] }
  // A change waits for the person's approval in the plugin's own panel (plugin agent tools design §3, final review M3)
  if (contributes.panels.length === 0)
    for (const t of agentTools)
      if (t.effect === 'change') problems.push(`astera.agentTools: ${t.name} changes things and needs a contributed panel for the person to approve it in`)
  if (!v2 && astera.network !== undefined) problems.push('astera.network needs Plugin API 2')
  const network = v2 ? networkOf(astera.network, problems) : undefined
  if (network !== undefined && network.origins.length > 0 && !permissions.includes('network.request'))
    problems.push('astera.network.origins needs the network.request permission')
  const contributed =
    contributes.commands.length > 0 || contributes.panels.length > 0 || (contributes.sidebar?.length ?? 0) > 0 || (contributes.statusBar?.length ?? 0) > 0
  if (contributed && !hasUi) problems.push('astera.contributes needs astera.ui: a panel is a page of the plugin’s UI')
  const contributionNeeds = contributionPermissionProblem(contributes, permissions)
  if (contributionNeeds !== null) problems.push(contributionNeeds)
  // npm's own field, as VS Code reads engines.vscode; API 2 only, so an API 1 manifest with an npm-style range reads as
  // it always did (final review M1)
  const range = v2 && isObject(engines) ? engines.astera : undefined
  if (range !== undefined && (typeof range !== 'string' || comparatorsOf(range) === null))
    problems.push(`engines.astera ${JSON.stringify(range)} is not a range Astera reads: ${ENGINES_FORM}`)
  else if ((contributes.agents?.length ?? 0) > 0) {
    const floor = agentsEnginesProblem(typeof range === 'string' ? range : undefined)
    if (floor !== null) problems.push(floor)
  }
  const min = astera.minAsteraVersion
  if (min !== undefined && (typeof min !== 'string' || !SEMVER.test(min)))
    problems.push(`astera.minAsteraVersion ${JSON.stringify(min)} is not a semver version`)
  const schema = parseSettingsSchema(astera.settingsSchema)
  if (!schema.ok) problems.push(...schema.problems)
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    manifest: {
      id: name as string,
      name: name as string,
      displayName: typeof displayName === 'string' ? displayName.trim() : (name as string),
      version: version as string,
      ...(typeof description === 'string' ? { description: description.slice(0, DESCRIPTION_MAX) } : {}),
      apiVersion: astera.apiVersion as string,
      ...(hasEntry ? { entry: astera.entry as string } : {}),
      ...(hasUi ? { ui: astera.ui as string } : {}),
      capabilities,
      permissions,
      ...(typeof min === 'string' ? { minAsteraVersion: min } : {}),
      ...(typeof range === 'string' ? { engines: range.trim() } : {}),
      settings: schema.ok ? schema.fields : [],
      contributes,
      ...(network !== undefined && network.origins.length > 0 ? { network } : {}),
      ...(agentTools.length > 0 ? { agentTools } : {}),
      // A declared agent is a program that runs with the person's rights, whatever else the plugin has
      trust: hasEntry || (contributes.agents?.length ?? 0) > 0 ? 'trusted' : hasUi ? 'restricted-ui' : 'declarative'
    }
  }
}

/** The plugin's folder under `<profile>/plugins`: the id with its scope slash written as `+`, which no npm name holds,
 *  so two ids never share a folder (design P3). */
export const pluginFolderName = (id: string): string => id.replace('/', '+')

/** major, minor, patch; a prerelease or build tag is read as its release. Null when it is not a version. */
const release = (v: string): [number, number, number] | null => {
  const m = SEMVER.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Whether `version` satisfies every comparator of `range`, compared by release (a prerelease reads as its release); null
 *  when either is not something Astera reads. */
export function satisfiesRange(version: string, range: string): boolean | null {
  const have = release(version)
  const comparators = comparatorsOf(range)
  if (have === null || comparators === null) return null
  return comparators.every(({ op, at }) => {
    const d = have[0] - at[0] || have[1] - at[1] || have[2] - at[2]
    return op === '>=' ? d >= 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : op === '<' ? d < 0 : d === 0
  })
}

/** Why this Astera will not run the plugin (spec §29, design P8), or null when it will. */
export function incompatibility(m: PluginManifest, host: { version: string; capabilities: readonly string[] }): string | null {
  if (!(PLUGIN_API_VERSIONS as readonly string[]).includes(m.apiVersion))
    return `this Astera speaks Plugin API ${PLUGIN_API_VERSIONS.join(', ')}; the plugin needs ${m.apiVersion}`
  if (m.engines !== undefined && satisfiesRange(host.version, m.engines) === false)
    return `the plugin needs Astera ${m.engines}; this is ${host.version}`
  if (m.minAsteraVersion !== undefined) {
    const need = release(m.minAsteraVersion)
    const have = release(host.version)
    const older = need !== null && have !== null && (have[0] - need[0] || have[1] - need[1] || have[2] - need[2]) < 0
    if (older) return `the plugin needs Astera ${m.minAsteraVersion} or newer; this is ${host.version}`
  }
  const missing = m.capabilities.find((c) => !host.capabilities.includes(c))
  if (missing !== undefined) return `this Astera does not run ${missing} plugins yet`
  return null
}
