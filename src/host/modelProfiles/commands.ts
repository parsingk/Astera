// The Host's `model-profiles-*` commands: the Host owns model-profiles.json (a named model an OpenCode session can run
// on), so the app changes it through here and nothing else writes it. The reads (`list`, `get`) answer every caller; the
// changes and the two commands that reach an Ollama (`models`, `check`) are the app's alone. Saving or listing profiles
// makes no network call: only `models` and `check` do, each through the endpoint policy first (core/modelProfiles/ollama.ts).
import { RepairNeeded } from '../../core/settings/repairNeeded'
import { findModelProfile, normalizeBaseUrl, readModelProfiles, validateModelProfile, writeModelProfiles } from '../../core/modelProfiles/store'
import { checkOllamaProfile, listOllamaModels, type OllamaDeps, type OllamaFailure } from '../../core/modelProfiles/ollama'
import type { ModelProfile, ModelProfileInput } from '../../core/modelProfiles/types'
import type { OrchCaller } from '../../core/host/orchProtocol'

export const MODEL_PROFILE_COMMANDS: ReadonlySet<string> = new Set([
  'model-profiles-list',
  'model-profiles-get',
  'model-profiles-create',
  'model-profiles-update',
  'model-profiles-archive',
  'model-profiles-restore',
  'model-profiles-models',
  'model-profiles-check',
  'model-profiles-endpoints-set'
])

/** The ones that change the store. */
export const MODEL_PROFILE_CHANGES: ReadonlySet<string> = new Set([
  'model-profiles-create',
  'model-profiles-update',
  'model-profiles-archive',
  'model-profiles-restore',
  'model-profiles-endpoints-set'
])

/** What only the app may send: every change, and the two commands that reach out to an Ollama. */
const APP_ONLY: ReadonlySet<string> = new Set([...MODEL_PROFILE_CHANGES, 'model-profiles-models', 'model-profiles-check'])

export interface ModelProfilesAnswer {
  status: number
  body: unknown
}

export interface HostModelProfiles {
  command(a: {
    cmd: string
    args: Record<string, unknown>
    role: OrchCaller['role'] | undefined
    /** The sentence an agent's shell is refused with, present exactly when the caller is one. */
    agentRefusal?: string
    marks: { effects: number }
  }): Promise<ModelProfilesAnswer>
}

const bad = (error: string): ModelProfilesAnswer => ({ status: 400, body: { error } })
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const rejected = (reason: string): ModelProfilesAnswer => ({ status: 400, body: { error: `the model profile was refused (${reason})`, reason } })
const unknownProfile = (id: string): ModelProfilesAnswer => ({ status: 404, body: { error: `no model profile ${id}` } })

const FAILURE_SENTENCE: Partial<Record<OllamaFailure, string>> = {
  unreachable: 'the Ollama did not answer',
  redirect: 'the Ollama answered with a redirect, which is not followed',
  'bad-answer': 'the Ollama gave an answer that was not understood',
  'model-missing': 'the Ollama does not have that model',
  'no-tools': 'the model does not support tools',
  'not-allowed': 'that endpoint is not allowed',
  unresolved: 'the endpoint address could not be resolved',
  private: 'that endpoint is on a private network and is not allowed',
  metadata: 'that endpoint is not allowed',
  'link-local': 'that endpoint is not allowed',
  unspecified: 'that endpoint is not allowed',
  multicast: 'that endpoint is not allowed',
  broadcast: 'that endpoint is not allowed',
  scheme: 'the endpoint address is not valid',
  userinfo: 'the endpoint address is not valid',
  'bad-url': 'the endpoint address is not valid'
}

const failed = (reason: OllamaFailure): ModelProfilesAnswer => ({
  status: 424,
  body: { error: FAILURE_SENTENCE[reason] ?? `the endpoint was refused (${reason})`, code: 'MODEL_PROFILE_CHECK_FAILED', reason }
})

export function createHostModelProfiles(d: {
  profileDir: string
  now?: () => string
  ollama: OllamaDeps
  log: (line: string) => void
}): HostModelProfiles {
  const now = d.now ?? (() => new Date().toISOString())
  // One change at a time: two changes must each read what the other wrote
  let chain: Promise<unknown> = Promise.resolve()
  const queued = <T>(f: () => Promise<T>): Promise<T> => {
    const run = chain.then(f, f)
    chain = run.catch(() => {})
    return run
  }

  const fieldsOf = (args: Record<string, unknown>): { ok: true; fields: Partial<ModelProfileInput> } | { ok: false; reply: ModelProfilesAnswer } => {
    for (const k of ['name', 'modelId', 'baseUrl'] as const) if (args[k] !== undefined && typeof args[k] !== 'string') return { ok: false, reply: bad(`${k} must be text`) }
    if (args.allowInCollaboration !== undefined && typeof args.allowInCollaboration !== 'boolean') return { ok: false, reply: bad('allowInCollaboration must be true or false') }
    return {
      ok: true,
      fields: {
        ...(args.name !== undefined ? { name: args.name as string } : {}),
        ...(args.modelId !== undefined ? { modelId: args.modelId as string } : {}),
        ...(args.baseUrl !== undefined ? { baseUrl: args.baseUrl as string } : {}),
        ...(args.allowInCollaboration !== undefined ? { allowInCollaboration: args.allowInCollaboration as boolean } : {})
      }
    }
  }

  const answer = async (cmd: string, args: Record<string, unknown>): Promise<ModelProfilesAnswer> => {
    switch (cmd) {
      case 'model-profiles-list': {
        const s = await readModelProfiles(d.profileDir)
        return { status: 200, body: { profiles: s.profiles, allowedEndpoints: s.allowedEndpoints } }
      }
      case 'model-profiles-get': {
        if (typeof args.id !== 'string' || args.id === '') return bad('model-profiles-get needs id')
        const p = findModelProfile(await readModelProfiles(d.profileDir), args.id)
        return p ? { status: 200, body: { profile: p } } : unknownProfile(args.id)
      }
      case 'model-profiles-create': {
        if (typeof args.name !== 'string' || typeof args.modelId !== 'string' || typeof args.baseUrl !== 'string') return bad('model-profiles-create needs name, modelId and baseUrl')
        const f = fieldsOf(args)
        if (!f.ok) return f.reply
        const input = f.fields as ModelProfileInput
        return queued(async () => {
          const s = await readModelProfiles(d.profileDir)
          const v = validateModelProfile(input, s.profiles, null, now())
          if (!v.ok) return rejected(v.reason)
          await writeModelProfiles(d.profileDir, { ...s, profiles: [...s.profiles, v.profile] })
          return { status: 200, body: { profile: v.profile } }
        })
      }
      case 'model-profiles-update': {
        if (typeof args.id !== 'string' || args.id === '') return bad('model-profiles-update needs id')
        const f = fieldsOf(args)
        if (!f.ok) return f.reply
        const { id } = args
        return queued(async () => {
          const s = await readModelProfiles(d.profileDir)
          const old = findModelProfile(s, id)
          if (!old) return unknownProfile(id)
          const merged: ModelProfileInput = {
            name: old.name,
            modelId: old.modelId,
            baseUrl: old.endpoint.baseUrl,
            allowInCollaboration: old.allowInCollaboration,
            ...f.fields
          }
          const v = validateModelProfile(merged, s.profiles.filter((p) => p.id !== old.id), old, now())
          if (!v.ok) return rejected(v.reason)
          await writeModelProfiles(d.profileDir, { ...s, profiles: s.profiles.map((p) => (p.id === old.id ? v.profile : p)) })
          return { status: 200, body: { profile: v.profile } }
        })
      }
      case 'model-profiles-archive':
      case 'model-profiles-restore': {
        if (typeof args.id !== 'string' || args.id === '') return bad(`${cmd} needs id`)
        const { id } = args
        const archiving = cmd === 'model-profiles-archive'
        return queued(async () => {
          const s = await readModelProfiles(d.profileDir)
          const old = findModelProfile(s, id)
          if (!old) return unknownProfile(id)
          if (archiving ? old.status === 'archived' : old.status === 'active') return { status: 200, body: { profile: old } }
          const at = now()
          const { archivedAt: _gone, ...kept } = old
          const next: ModelProfile = archiving ? { ...kept, status: 'archived', archivedAt: at, updatedAt: at } : { ...kept, status: 'active', updatedAt: at }
          await writeModelProfiles(d.profileDir, { ...s, profiles: s.profiles.map((p) => (p.id === old.id ? next : p)) })
          return { status: 200, body: { profile: next } }
        })
      }
      case 'model-profiles-models': {
        if (typeof args.baseUrl !== 'string') return bad('model-profiles-models needs baseUrl')
        const baseUrl = normalizeBaseUrl(args.baseUrl)
        if (baseUrl === null) return { status: 400, body: { error: 'the endpoint address is not valid', reason: 'url-invalid' } }
        const s = await readModelProfiles(d.profileDir)
        const r = await listOllamaModels(baseUrl, s.allowedEndpoints, d.ollama)
        return r.ok ? { status: 200, body: { models: r.models } } : failed(r.reason)
      }
      case 'model-profiles-check': {
        const s = await readModelProfiles(d.profileDir)
        if (typeof args.id === 'string' && args.id !== '') {
          const p = findModelProfile(s, args.id)
          if (!p) return unknownProfile(args.id)
          const r = await checkOllamaProfile(p, s.allowedEndpoints, d.ollama)
          return r.ok ? { status: 200, body: { ok: true } } : failed(r.reason)
        }
        if (typeof args.baseUrl !== 'string' || typeof args.modelId !== 'string' || args.modelId === '') return bad('model-profiles-check needs id, or baseUrl and modelId')
        const baseUrl = normalizeBaseUrl(args.baseUrl)
        if (baseUrl === null) return { status: 400, body: { error: 'the endpoint address is not valid', reason: 'url-invalid' } }
        const r = await checkOllamaProfile({ modelId: args.modelId, endpoint: { baseUrl }, modelProviderId: 'ollama' }, s.allowedEndpoints, d.ollama)
        return r.ok ? { status: 200, body: { ok: true } } : failed(r.reason)
      }
      case 'model-profiles-endpoints-set': {
        if (!Array.isArray(args.endpoints) || !args.endpoints.every((e) => typeof e === 'string')) return bad('endpoints must be a list of addresses')
        const endpoints: string[] = []
        for (const e of args.endpoints as string[]) {
          const n = normalizeBaseUrl(e)
          if (n === null) return { status: 400, body: { error: `the endpoint address ${e} is not valid`, reason: 'url-invalid' } }
          if (!endpoints.includes(n)) endpoints.push(n)
        }
        return queued(async () => {
          const s = await readModelProfiles(d.profileDir)
          await writeModelProfiles(d.profileDir, { ...s, allowedEndpoints: endpoints })
          return { status: 200, body: { allowedEndpoints: endpoints } }
        })
      }
      default:
        return { status: 501, body: { error: `${cmd} is not answered by this Host` } }
    }
  }

  return {
    command: async (a) => {
      if (APP_ONLY.has(a.cmd) && a.role !== 'app') return { status: 403, body: { error: a.agentRefusal ?? `${a.cmd} is for this machine's app only` } }
      let r: ModelProfilesAnswer
      try {
        r = await answer(a.cmd, a.args)
      } catch (e) {
        // A damaged store is the person's to repair in the app (RepairNeeded), anything else failed
        if (!(e instanceof RepairNeeded)) d.log(`model profiles: ${a.cmd} failed (${message(e)})`)
        r = { status: e instanceof RepairNeeded ? 409 : 500, body: { error: message(e) } }
      }
      if (r.status === 200 && MODEL_PROFILE_CHANGES.has(a.cmd)) a.marks.effects += 1
      return r
    }
  }
}
