// The agents that keep all that is theirs in one folder, which one variable names: their sign-in, settings and
// conversations. An account of one is that agent started on a folder of its own (agentAccount.ts). What each is made of is
// one row here; what differs beyond it (its launch, its ACP dialect, how its conversations are read) is in its own file.
// Copilot's was measured on 2026-12-16, the others' on 2026-12-17: Grok Build 1.0.112 and 2.0.21, Kimi Code 2.10.1, Qwen
// Code 0.30.5, Pi 1.10.0; DeepSeek Harness's on 0.3.0-rc.2 and rc.3 on 2026-12-18; Hermes Agent's on 1.0.7 on 2026-12-19.
// Node-free: the renderer reads it too.
import type { ExternalReviewer } from '../settings/externalReviewers'
import { COPILOT_SIGN_IN_FILE, COPILOT_TOKENS } from './copilotAccount'

export type HomePreset = 'copilot' | 'grok' | 'kimi' | 'qwen' | 'pi' | 'deepseek-harness' | 'hermes'

interface HomeAgent {
  /** The variable that names its folder. */
  env: string
  /** Where its accounts' folders are, beside `.claude-accounts` in the home folder. */
  root: string
  /** The PC's own folder, from the home folder. */
  pcDir: string
  /** What in its folder holds a sign-in, a token or an API key, which a sandboxed session may not read. */
  secretFiles: readonly string[]
  secretDirs: readonly string[]
  /** The variables it goes by before its folder, for a sign-in, a model or where its conversations are kept, so an account of
   *  its own starts without the PC's. */
  before?(name: string): boolean
  /** Its folders are where Hermes puts them (hermesHome.ts), not in the home folder: `root` and `pcDir` are only what they
   *  are on macOS and Linux with nothing set, and each place that finds one asks hermesHome.ts instead. */
  inHermesRoot?: true
}

const DSH_BEFORE: readonly string[] = ['DEEPSEEK_API_KEY', 'DSH_PERMISSION_MODE', 'DSH_TUI_BACKEND', 'DSH_TUI_RESUME_SESSION', 'DSH_TUI_SESSION_ROOT']

export const HOME_AGENTS: Record<HomePreset, HomeAgent> = {
  copilot: {
    env: 'COPILOT_HOME',
    root: '.copilot-accounts',
    pcDir: '.copilot',
    // config.json holds its token where the operating system has no store for it; providers.json, the keys of the person's own models
    secretFiles: [COPILOT_SIGN_IN_FILE, 'providers.json'],
    secretDirs: ['mcp-oauth-config', 'mcp-secrets'],
    before: (name) => COPILOT_TOKENS.includes(name.toUpperCase())
  },
  grok: {
    env: 'GROK_HOME',
    root: '.grok-accounts',
    pcDir: '.grok',
    secretFiles: ['auth.json', 'auth-xai-subscription-token.json', 'mcp_credentials.json', 'config.toml'],
    secretDirs: []
  },
  kimi: {
    env: 'KIMI_CODE_HOME',
    root: '.kimi-accounts',
    pcDir: '.kimi-code',
    secretFiles: ['config.toml'],
    secretDirs: ['credentials'],
    before: (name) => name.toUpperCase().startsWith('KIMI_MODEL_')
  },
  qwen: {
    env: 'QWEN_HOME',
    root: '.qwen-accounts',
    pcDir: '.qwen',
    secretFiles: ['settings.json', 'oauth_creds.json', '.env'],
    secretDirs: [],
    before: (name) => name.toUpperCase() === 'QWEN_RUNTIME_DIR'
  },
  pi: {
    env: 'PI_CODING_AGENT_DIR',
    root: '.pi-accounts',
    pcDir: '.pi/agent',
    secretFiles: ['auth.json', 'mcp-auth.json', 'models.json'],
    secretDirs: [],
    before: (name) => name.toUpperCase() === 'PI_CODING_AGENT_SESSION_DIR'
  },
  'deepseek-harness': {
    env: 'DSH_HOME',
    root: '.dsh-accounts',
    pcDir: '.dsh',
    // .credentials.yaml holds what `dsh web` stores, its API keys among it; .env, what a person put there by hand
    secretFiles: ['.credentials.yaml', '.env'],
    secretDirs: [],
    // A stored key outranks the environment, and without one it runs on DEEPSEEK_API_KEY (dsh-credentials README); dsh-tui
    // takes its backend, conversation and folder for conversations from the others before anything of the account's
    before: (name) => DSH_BEFORE.includes(name.toUpperCase())
  },
  hermes: {
    env: 'HERMES_HOME',
    // An account is a profile of the person's own Hermes, <root>/profiles/astera-<name> (hermesHome.ts)
    root: '.hermes/profiles',
    pcDir: '.hermes',
    // .env holds its providers' keys, auth.json and .anthropic_oauth.json its sign-ins; config.yaml may carry a key too
    secretFiles: ['.env', 'auth.json', '.anthropic_oauth.json', 'config.yaml'],
    secretDirs: [],
    inHermesRoot: true
  }
}

/** The mode a DeepSeek session runs in (`read-only`, `workspace-write`, `danger-full-access`), read when it starts: whether a
 *  session asks is Astera's to say. */
export const DSH_PERMISSION = 'DSH_PERMISSION_MODE'

export const HOME_PRESETS = Object.keys(HOME_AGENTS) as readonly HomePreset[]
export const isHomePreset = (preset: string | null | undefined): preset is HomePreset => typeof preset === 'string' && Object.hasOwn(HOME_AGENTS, preset)

/** Grok skips its question before a shell command inside its own sandbox when this says so; whether a session asks is
 *  Astera's to say (its settings reference). */
export const GROK_APPROVES = 'GROK_SANDBOX_AUTO_ALLOW_BASH'

/** The folder a registration's agent runs on; null for one on the PC's own. Windows takes the name in any case. */
export function homeDirOf(preset: HomePreset, r: Pick<ExternalReviewer, 'env'>): string | null {
  const v = r.env?.find((x) => x.name.toUpperCase() === HOME_AGENTS[preset].env)
  return v !== undefined && !v.secret && v.value !== '' ? v.value : null
}
