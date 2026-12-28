// Where an agent of homeAgents.ts keeps its data, and whether that folder is signed in. Copilot says as whom too
// (copilotSignIn.ts); Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness and Hermes keep no name, so theirs is a yes or a no. Only whether a file
// is there and has anything in it is looked at; no token is read out of one, and nothing is written.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { parseJsonc } from '../jsonc'
import { readTomlObject } from '../providers/configWrite'
import { hermesPcHomeOf } from './hermesHome'
import { HOME_AGENTS, type HomePreset } from './homeAgents'

/** The folder an agent keeps its data in: an account's own, else the one the environment names, else the PC's. Hermes's PC
 *  folder is the profile its root says is in use (hermesHome.ts). */
export function homeOf(preset: HomePreset, env: Record<string, string | undefined>, homedir: string, own?: string | null, platform: NodeJS.Platform = process.platform): string {
  if (own) return own
  if (HOME_AGENTS[preset].inHermesRoot) return hermesPcHomeOf(env, homedir, platform)
  return env[HOME_AGENTS[preset].env] || path.join(homedir, HOME_AGENTS[preset].pcDir)
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A settings file's content; empty when it is not there or cannot be read. */
async function readObject(file: string, parse: (text: string) => unknown): Promise<Obj> {
  try {
    const v = parse(await fs.readFile(file, 'utf8'))
    return isObj(v) ? v : {}
  } catch {
    return {}
  }
}
const some = (v: unknown): boolean => isObj(v) && Object.keys(v).length > 0

interface Signs {
  signedIn(dir: string): Promise<boolean>
  /** Whether the folder names models of the person's own, with a key or none: it may then need no sign-in. */
  ownModels(dir: string): Promise<boolean>
}

const authJson = async (dir: string): Promise<boolean> => some(await readObject(path.join(dir, 'auth.json'), JSON.parse))
const tomlHas = async (dir: string, key: string): Promise<boolean> => some((await readObject(path.join(dir, 'config.toml'), readTomlObject))[key])

const DSH_OWN_PROVIDER = /^\s*-\s*id:\s*['"]?llm-pi-ai['"]?\s*$/m

/** The provider Hermes's config.yaml names, `hermes model` writing it; '' for none. */
const hermesProvider = async (dir: string): Promise<string> => {
  const { model } = await readObject(path.join(dir, 'config.yaml'), parseYaml)
  return isObj(model) && typeof model.provider === 'string' ? model.provider.trim().toLowerCase() : ''
}

const SIGNS: Record<Exclude<HomePreset, 'copilot'>, Signs> = {
  grok: { signedIn: authJson, ownModels: (dir) => tomlHas(dir, 'model') },
  kimi: {
    // One file a sign-in; those of its MCP servers are in a folder beside them
    signedIn: async (dir) => (await fs.readdir(path.join(dir, 'credentials'), { withFileTypes: true }).catch(() => [])).some((e) => e.isFile() && e.name.endsWith('.json')),
    ownModels: (dir) => tomlHas(dir, 'providers')
  },
  qwen: {
    signedIn: async (dir) => {
      const { security } = await readObject(path.join(dir, 'settings.json'), parseJsonc)
      const auth = isObj(security) ? security.auth : undefined
      return isObj(auth) && typeof auth.selectedType === 'string' && auth.selectedType !== ''
    },
    ownModels: async (dir) => some((await readObject(path.join(dir, 'settings.json'), parseJsonc)).modelProviders)
  },
  pi: { signedIn: authJson, ownModels: async (dir) => some((await readObject(path.join(dir, 'models.json'), parseJsonc)).providers) },
  // What dsh web is given, it stores in .credentials.yaml (dsh-credentials README); a provider of the person's own is an
  // llm-pi-ai entry in a profile's cordis.patch.yml, its key maybe in the environment
  'deepseek-harness': {
    signedIn: async (dir) => ((await fs.stat(path.join(dir, '.credentials.yaml')).catch(() => null))?.size ?? 0) > 0,
    ownModels: async (dir) => {
      const profiles = await fs.readdir(path.join(dir, 'profiles'), { withFileTypes: true }).catch(() => [])
      for (const p of profiles.filter((e) => e.isDirectory())) {
        const text = await fs.readFile(path.join(dir, 'profiles', p.name, 'cordis.patch.yml'), 'utf8').catch(() => '')
        if (DSH_OWN_PROVIDER.test(text)) return true
      }
      return false
    }
  },
  // `auto` has Hermes pick from the keys it finds, which are not read here, so nobody can say (hermes_cli/runtime_provider.py)
  hermes: {
    signedIn: async (dir) => !['', 'auto'].includes(await hermesProvider(dir)),
    ownModels: async (dir) => (await hermesProvider(dir)) === 'auto'
  }
}

/** Whether a folder is signed in; null where its own models mean nobody can say. */
export async function homeSignInOf(preset: Exclude<HomePreset, 'copilot'>, dir: string): Promise<boolean | null> {
  if (await SIGNS[preset].signedIn(dir)) return true
  return (await SIGNS[preset].ownModels(dir)) ? null : false
}
