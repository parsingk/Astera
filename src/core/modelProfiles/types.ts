// Model profiles: a named model an OpenCode session can run on (an Ollama model for now). Not the Agent Profile, which
// bundles accounts. The Host owns and writes the store; the renderer and plugins never read the file.
export const MODEL_PROFILE_ID = /^mp_[0-9a-f]{12}$/
export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434'

export type ModelAuthKind = 'provider-native' | 'api-key' | 'local-no-auth' | 'unknown'
export type ModelBillingKind = 'subscription' | 'metered-api' | 'local' | 'unknown'
const MODEL_BILLING_KINDS: readonly ModelBillingKind[] = ['subscription', 'metered-api', 'local', 'unknown']
/** Whether a value read off the wire is one of the billing kinds. */
export const isModelBillingKind = (v: unknown): v is ModelBillingKind => MODEL_BILLING_KINDS.includes(v as ModelBillingKind)

export interface ModelProfile {
  id: string
  /** Bumps when the model or the endpoint changes, so a started session can tell its profile moved. */
  revision: number
  name: string
  agentProviderId: string
  modelProviderId: string
  modelId: string
  runtimeId: string
  authKind: ModelAuthKind
  /** Reserved; unused while Ollama needs no key. */
  credentialRef?: string
  endpoint: { baseUrl: string }
  billingKind: ModelBillingKind
  allowInCollaboration: boolean
  status: 'active' | 'archived'
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface ModelProfileStore {
  version: 1
  profiles: ModelProfile[]
  /** Endpoints the person allowed beyond the local default. */
  allowedEndpoints: string[]
}

/** What a started session remembers of its profile. */
export interface ModelBinding {
  profileId: string
  revision: number
  name: string
  modelProviderId: string
  modelId: string
  baseUrl: string
  runtimeId: string
  billingKind: ModelBillingKind
  authKind: ModelAuthKind
}

export interface ModelProfileInput {
  name: string
  modelId: string
  baseUrl: string
  allowInCollaboration?: boolean
}

export type ModelProfileRejection = 'name-empty' | 'name-too-long' | 'name-taken' | 'model-empty' | 'model-invalid' | 'url-invalid'

export type ModelBindingChange =
  | { kind: 'changed'; name: string; from: { modelId: string; baseUrl: string }; to: { modelId: string; baseUrl: string } }
  | { kind: 'gone'; name: string; from: { modelId: string; baseUrl: string } }

/** Why the endpoint policy refuses a base URL (endpoint.ts checkEndpoint). Here, with no code, so the renderer's project
 *  reads the port's types without the Host's network modules. */
export type EndpointRefusal =
  | 'bad-url' | 'scheme' | 'userinfo' | 'unspecified' | 'link-local' | 'metadata' | 'multicast' | 'broadcast'
  | 'private' | 'not-allowed' | 'unresolved'

/** Why an Ollama check or model list fails (ollama.ts): the endpoint policy's refusal, or what the Ollama answered
 *  (`too-large`: an answer over the most the Host reads). */
export type OllamaFailure = EndpointRefusal | 'unreachable' | 'redirect' | 'bad-answer' | 'too-large' | 'model-missing' | 'no-tools'

/** The store and the Ollama check as a session start reaches them (the Host wires readModelProfiles and
 *  checkOllamaProfile): read at each start, and the profile checked against the endpoints of that same read. */
export interface ModelProfilesPort {
  read(): Promise<ModelProfileStore>
  check(p: ModelProfile, allowed: readonly string[]): Promise<{ ok: true } | { ok: false; reason: OllamaFailure }>
}

/** A model provider as the screens name it: Ollama's id is lower case, its name is not; any other id reads as it is. */
export function providerName(id: string): string {
  return id === 'ollama' ? 'Ollama' : id
}

/** The model a session or an attempt runs on, as the status bar and a Run's timeline say it: 'Ollama · gpt-oss:20b'. */
export function modelLineOf(m: { modelProviderId: string; modelId: string }): string {
  return `${providerName(m.modelProviderId)} · ${m.modelId}`
}
