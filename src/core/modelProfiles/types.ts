// Model profiles: a named model an OpenCode session can run on (an Ollama model for now). Not the Agent Profile, which
// bundles accounts. The Host owns and writes the store; the renderer and plugins never read the file.
export const MODEL_PROFILE_ID = /^mp_[0-9a-f]{12}$/
export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434'

export type ModelAuthKind = 'provider-native' | 'api-key' | 'local-no-auth' | 'unknown'
export type ModelBillingKind = 'subscription' | 'metered-api' | 'local' | 'unknown'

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
