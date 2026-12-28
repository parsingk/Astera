// Which registered accounts are not signed in (remote logs and diagnosis design §5.9), by the one login rule the app and
// the Host use (accounts/loginCheck.ts). An account that signs in another way than its CLI's own login is left out: it
// would be called signed out for ever. Of the settings read here only the names count, never a value's text.
import path from 'node:path'

export interface SignInAccount {
  id: string
  label?: string
  provider: 'claude' | 'codex'
  configDir: string
}
interface Readers {
  /** The environment the agents get. */
  env: NodeJS.ProcessEnv
  readText(p: string): Promise<string | null>
}

/** Names that send Claude Code to another address or provider, and names that sign it in without its own login. */
const CLAUDE_ADDRESS = ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
const CLAUDE_SIGN_IN = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']
const CODEX_ADDRESS = ['OPENAI_BASE_URL']
const CODEX_SIGN_IN = ['OPENAI_API_KEY', 'CODEX_API_KEY']

const objectIn = (text: string | null): Record<string, unknown> => {
  try {
    const v = JSON.parse(text ?? '') as unknown
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Whether this account talks to another address than its provider's own, and whether it signs in another way than by its
 *  CLI's login. Another address is another sign-in too. */
export async function elsewhere(a: Pick<SignInAccount, 'provider' | 'configDir'>, d: Readers): Promise<{ address: boolean; signIn: boolean }> {
  const set = (env: unknown, names: readonly string[]): boolean =>
    typeof env === 'object' && env !== null && names.some((n) => typeof (env as Record<string, unknown>)[n] === 'string' && (env as Record<string, unknown>)[n] !== '')
  if (a.provider === 'claude') {
    const settings = objectIn(await d.readText(path.join(a.configDir, 'settings.json')).catch(() => null))
    const address = set(d.env, CLAUDE_ADDRESS) || set(settings.env, CLAUDE_ADDRESS)
    return { address, signIn: address || set(d.env, CLAUDE_SIGN_IN) || set(settings.env, CLAUDE_SIGN_IN) || typeof settings.apiKeyHelper === 'string' }
  }
  const toml = (await d.readText(path.join(a.configDir, 'config.toml')).catch(() => null)) ?? ''
  // The file's own keys stand ahead of its first table
  const own = toml.split(/^[ \t]*\[/m)[0]
  const provider = /^[ \t]*model_provider[ \t]*=[ \t]*["']([^"'\n]+)["']/m.exec(own)?.[1]
  const address = (provider !== undefined && provider !== 'openai') || set(d.env, CODEX_ADDRESS)
  return { address, signIn: address || set(d.env, CODEX_SIGN_IN) }
}

export interface SignedIn {
  /** How many accounts were asked. */
  checked: number
  /** The ones that are signed out. */
  out: Array<{ id: string; label?: string }>
}
/** Who is signed in. An account whose folder
 *  is gone is the accounts check's to name; one that could not be asked is not called signed out. */
export async function signIns(
  accounts: readonly SignInAccount[],
  d: Readers & { exists(dir: string): Promise<boolean>; isLoggedIn(a: SignInAccount): Promise<boolean> }
): Promise<SignedIn> {
  const asked = await Promise.all(
    accounts.map(async (a) => {
      if (!(await d.exists(a.configDir)) || (await elsewhere(a, d)).signIn) return null
      return d.isLoggedIn(a).catch(() => null)
    })
  )
  return {
    checked: asked.filter((x) => x !== null).length,
    out: accounts.filter((_, i) => asked[i] === false).map((a) => ({ id: a.id, ...(a.label !== undefined ? { label: a.label } : {}) }))
  }
}
