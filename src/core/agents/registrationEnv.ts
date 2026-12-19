// The environment variables a registered agent (ExternalReviewer) carries, and the rules for them. Pure (imports nothing that
// reaches node:), so the Settings screen, saving and starting read the same list of reserved names.
import type { AgentEnvVar, ExternalReviewer } from '../settings/externalReviewers'
import { HOST_ONLY_ENV } from '../host/hostOnlyEnv'
import { INHERITED_AGENT_ENV_KEYS, MANAGED_ENV_KEYS } from '../sessions/cliEnvKeys'
import { COPILOT_APPROVES } from './copilotAccount'
import { DSH_PERMISSION, GROK_APPROVES, HOME_AGENTS } from './homeAgents'
import { declaredAgents } from './declared'

export const ENV_NAME: RegExp = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
export const MAX_ENV_VARS = 20
export const MAX_PLAIN_VALUE = 4096
export const MAX_SECRET_BYTES = 8192

export type EnvProblem = 'name' | 'reserved' | 'duplicate' | 'too-many' | 'value'

/** Names Astera sets or clears itself, compared in lower case: a registration may not set any of them. */
const RESERVED: ReadonlySet<string> = new Set(
  [...MANAGED_ENV_KEYS, ...INHERITED_AGENT_ENV_KEYS, ...COPILOT_APPROVES, GROK_APPROVES, DSH_PERMISSION, 'NO_BROWSER', 'NoDefaultCurrentDirectoryInExePath', 'OPENCODE_CONFIG_CONTENT'].map((n) => n.toLowerCase())
)

const LINE_BREAK = /[\r\n]/
const NUL = /\u0000/

export function envNameProblem(name: string): 'name' | 'reserved' | null {
  if (!ENV_NAME.test(name)) return 'name'
  if (name.toLowerCase().startsWith('astera_') || RESERVED.has(name.toLowerCase()) || HOST_ONLY_ENV.test(name)) return 'reserved'
  return null
}

const plainValueOk = (v: string): boolean => !LINE_BREAK.test(v) && !NUL.test(v) && v.length <= MAX_PLAIN_VALUE

/** The first problem of a list as the person typed it, with the index of the item that has it. */
export function envListProblem(env: readonly AgentEnvVar[]): { index: number; problem: EnvProblem } | null {
  const seen = new Set<string>()
  for (let index = 0; index < env.length; index++) {
    if (index >= MAX_ENV_VARS) return { index, problem: 'too-many' }
    const item = env[index]
    const name = envNameProblem(item.name)
    if (name !== null) return { index, problem: name }
    const key = item.name.toLowerCase()
    if (seen.has(key)) return { index, problem: 'duplicate' }
    seen.add(key)
    if (!item.secret && !plainValueOk(item.value)) return { index, problem: 'value' }
  }
  return null
}

/** What reviewerOf keeps of a hand-edited `env`: each bad item is dropped on its own and the rest stay; a secret never keeps
 *  a value. */
export function cleanEnv(raw: unknown): AgentEnvVar[] {
  if (!Array.isArray(raw)) return []
  const kept: AgentEnvVar[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (kept.length >= MAX_ENV_VARS) break
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    if (typeof o.name !== 'string' || typeof o.secret !== 'boolean' || envNameProblem(o.name) !== null) continue
    const key = o.name.toLowerCase()
    if (seen.has(key)) continue
    if (o.secret) kept.push({ name: o.name, secret: true })
    else if (typeof o.value === 'string' && plainValueOk(o.value)) kept.push({ name: o.name, secret: false, value: o.value })
    else continue
    seen.add(key)
  }
  return kept
}

export function secretValueProblem(value: string): 'empty' | 'invalid' | 'too-long' | null {
  if (value === '') return 'empty'
  if (NUL.test(value)) return 'invalid'
  return new TextEncoder().encode(value).length > MAX_SECRET_BYTES ? 'too-long' : null
}

export function plainEnvOf(r: Pick<ExternalReviewer, 'env'>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const v of r.env ?? []) if (!v.secret) out[v.name] = v.value
  return out
}

export function secretNamesOf(r: Pick<ExternalReviewer, 'env'>): string[] {
  return (r.env ?? []).filter((v) => v.secret).map((v) => v.name)
}

/** Sets the registration's values on `env` (mutating and returning it). A Windows environment block ignores case, so there a
 *  same name of any case is removed first and the registration's value is the one the child sees. An account of its own
 *  starts without what the PC's environment has its agent run on instead (homeAgents.ts `before`). */
export function applyRegistrationEnv(
  env: Record<string, string | undefined>,
  add: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string | undefined> {
  const drop = (name: string): void => {
    if (platform === 'win32') for (const k of Object.keys(env)) if (k.toLowerCase() === name.toLowerCase()) delete env[k]
    delete env[name]
  }
  for (const agent of Object.values(HOME_AGENTS))
    if (agent.before !== undefined && Object.keys(add).some((k) => k.toUpperCase() === agent.env)) Object.keys(env).filter(agent.before).forEach(drop)
  // A declared agent's account the same, by what its plugin declares (provider plugin SDK §4 `clearEnv`)
  for (const { account } of declaredAgents().agents)
    if (account !== undefined && Object.keys(add).some((k) => k.toUpperCase() === account.homeEnv)) account.clearEnv.forEach(drop)
  for (const [name, value] of Object.entries(add)) {
    drop(name)
    env[name] = value
  }
  return env
}
