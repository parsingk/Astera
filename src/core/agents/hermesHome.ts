// Where Hermes Agent keeps its folders, as Hermes 1.0.7 reckons them (hermes_constants.py, hermes_cli/profiles.py). Its
// accounts are not beside `.claude-accounts` as the others' are: an Astera account is a profile of the person's own Hermes,
// `<root>/profiles/astera-<name>`, so the person's `hermes -p astera-<name>` opens the same one.
import fs from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'

type Env = Record<string, string | undefined>

/** What a profile of Hermes may be called (hermes_constants.PROFILE_ID_RE). */
const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** What starts the name of each profile Astera makes, and of no other. */
export const HERMES_PROFILE_PREFIX = 'astera-'

/** The longest name made here, leaving room for the `-NN` uniqueDir adds within Hermes's 64 letters. */
const NAME_MAX = 57

const pathOf = (platform: NodeJS.Platform): typeof path.posix => (platform === 'win32' ? path.win32 : path.posix)

/** The folder Hermes uses when nothing names another: `%LOCALAPPDATA%\hermes` on Windows, `~/.hermes` elsewhere. */
function nativeHome(env: Env, homedir: string, platform: NodeJS.Platform): string {
  const p = pathOf(platform)
  const suffix = env.HERMES_DATA_DIR_SUFFIX ?? ''
  if (platform === 'win32') {
    const local = (env.LOCALAPPDATA ?? '').trim()
    return p.join(local !== '' ? local : p.join(homedir, 'AppData', 'Local'), `hermes${suffix}`)
  }
  return p.join(homedir, `.hermes${suffix}`)
}

/** HERMES_HOME as Hermes reads it, `expanduser(expandvars(value))` (hermes_constants._expand_hermes_home): `$name` and
 *  `${name}`, and on Windows `%name%` too, from the environment, a name it does not hold left as it is; then `~` at the start
 *  as the home folder. Empty when unset. */
function namedHome(env: Env, homedir: string, platform: NodeJS.Platform): string {
  const named = (env.HERMES_HOME ?? '').trim()
  if (named === '') return ''
  const win = platform === 'win32'
  const valueOf = (name: string): string | undefined =>
    win ? Object.entries(env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1] : env[name]
  const vars = win ? /%%|%([^%]+)%|\$\{([^}]+)\}|\$([\w-]+)/g : /\$\{([^}]*)\}|\$(\w+)/g
  const expanded = named.replace(vars, (whole: string, ...names: (string | undefined)[]) => {
    if (whole === '%%') return '%'
    const name = names.slice(0, win ? 3 : 2).find((n) => n !== undefined)
    return name === undefined ? whole : (valueOf(name) ?? whole)
  })
  const tilde = win ? /^~(?:$|[\\/])/ : /^~(?:$|\/)/
  return tilde.test(expanded) ? homedir + expanded.slice(1) : expanded
}

/** The root that holds every profile of the Hermes the environment runs: its own folder when HERMES_HOME is unset or under
 *  it, the folder above `profiles/<name>` when HERMES_HOME is a profile elsewhere, else HERMES_HOME itself. */
export function hermesRootOf(env: Env, homedir: string, platform: NodeJS.Platform): string {
  const p = pathOf(platform)
  const native = nativeHome(env, homedir, platform)
  const named = namedHome(env, homedir, platform)
  if (named === '') return native
  const home = p.resolve(named)
  const rel = p.relative(platform === 'win32' ? native.toLowerCase() : native, platform === 'win32' ? home.toLowerCase() : home)
  if (rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel))) return native
  return p.basename(p.dirname(home)) === 'profiles' ? p.dirname(p.dirname(home)) : home
}

const readText = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** The folder the PC's own Hermes runs on: HERMES_HOME when set, else the profile its root's `active_profile` names (a bare
 *  `hermes` follows it), else the root. */
export function hermesPcHomeOf(env: Env, homedir: string, platform: NodeJS.Platform, read: (file: string) => string | null = readText): string {
  const named = namedHome(env, homedir, platform)
  if (named !== '') return named
  const p = pathOf(platform)
  const root = hermesRootOf(env, homedir, platform)
  const active = (read(p.join(root, 'active_profile')) ?? '').trim()
  return active !== 'default' && PROFILE_ID.test(active) ? p.join(root, 'profiles', active) : root
}

/** The profile an account of this nickname is made as: `astera-` and the nickname in the letters a profile takes. */
export function hermesProfileName(label: string): string {
  const letters = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, NAME_MAX - HERMES_PROFILE_PREFIX.length)
    .replace(/[-_]+$/, '')
  return HERMES_PROFILE_PREFIX + (letters === '' ? 'account' : letters)
}

/** A profile of an Astera account; any other in the root is the person's own. */
export function isAsteraProfile(name: string): boolean {
  return name.startsWith(HERMES_PROFILE_PREFIX) && name.length > HERMES_PROFILE_PREFIX.length && PROFILE_ID.test(name)
}

/** Whether the profile at `home` never asks before a dangerous command: its config.yaml says `approvals.mode: off` (YAML
 *  reads a bare off as a word, an older writer as false). A profile that says nothing, or cannot be read, asks. */
export async function hermesAsksNever(home: string): Promise<boolean> {
  try {
    const config: unknown = parseYaml(await fs.promises.readFile(path.join(home, 'config.yaml'), 'utf8'))
    const approvals = typeof config === 'object' && config !== null ? (config as { approvals?: unknown }).approvals : undefined
    const mode = typeof approvals === 'object' && approvals !== null ? (approvals as { mode?: unknown }).mode : undefined
    return mode === false || (typeof mode === 'string' && mode.trim().toLowerCase() === 'off')
  } catch {
    return false
  }
}
