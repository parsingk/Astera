// 검토를 누구에게 맡기는가. 순수 함수이고 배선이 계정 목록과 로그인 여부를 모아 부른다 —
// 그 둘은 main 의 것이라(core.accounts) 이 층이 직접 읽지 않는다.
import { defaultAccountIdOf } from '../accounts/defaultAccount'
import { catalogIdOf } from '../agents/catalog'
import type { AgentInstance } from '../agents/resolve'
import { PROVIDERS, providerOf } from '../providers/meta'
import type { Account, Provider } from '../types'
import type { ModelBinding } from '../modelProfiles/types'
import type { ModelIndependence, ReviewIndependence, Task } from './types'

export type { ModelIndependence } from './types'

/** 구현자와 **다른** provider 의 계정 하나. 없으면 null(그것이 Gate 가 된다).
 *
 *  자기 코드를 자기가 읽으면 같은 맹점을 두 번 지나므로 provider 를 갈라야 한다.
 *
 *  **계정 선택 규칙을 새로 만들지 않는다.** defaultAccountIdOf 가 "그 provider 의 가장 먼저 등록된
 *  로그인 계정"을 이미 정의하고, UI 가 default 배지를 붙이는 계정도 그것이다 — 여기에 두 번째 규칙을
 *  두면 화면이 가리키는 계정과 검토가 쓰는 계정이 갈라진다.
 *
 *  provider 를 PROVIDERS 순서로 훑는다. 지금 둘뿐이라 순서가 곧 우선순위이고, 그 우선순위를
 *  정교하게 만드는 것은 4단계(Account Pool)의 일이다 — quota 와 성공률로 고르게 된다. */
export function pickReviewer(a: {
  /** The implementer's provider, avoided; null when there is none of ours to avoid (an external agent's work) */
  implProvider: Provider | null
  accounts: readonly Account[]
  loggedInIds: ReadonlySet<string>
}): { provider: Provider; accountId: string } | null {
  for (const provider of PROVIDERS) {
    if (provider === a.implProvider) continue
    const accountId = defaultAccountIdOf(provider, a.accounts, a.loggedInIds)
    if (accountId) return { provider, accountId }
  }
  return null
}

/** The reviewer a Task chose by account (Task.reviewer `{ accountIds }`, universal agents Task 13): the first of those
 *  accounts, in their order, that Astera holds and that is signed in, on whatever provider it is. **Never another
 *  account**: a chosen reviewer that cannot run is a question for a person, and `error` names it. */
export function chosenAccountReviewer(a: {
  accountIds: readonly string[]
  accounts: readonly Account[]
  loggedInIds: ReadonlySet<string>
}): { provider: Provider; accountId: string } | { error: string } {
  const held = a.accountIds.map((id) => a.accounts.find((x) => x.id === id)).filter((x): x is Account => x !== undefined)
  const named = a.accountIds.join(', ')
  if (held.length === 0) return { error: `the chosen reviewer ${named} is not an account Astera holds any more` }
  const signedIn = held.find((x) => a.loggedInIds.has(x.id))
  if (!signedIn) return { error: `the chosen reviewer ${named} is not signed in` }
  return { provider: providerOf(signedIn), accountId: signedIn.id }
}

/** Whether two `Task.reviewer` values choose the same reviewer: both unset, the same external agent on the same model
 *  profile (or none), or the same accounts in the same order. The review start asks it of the Task as it is just before
 *  it opens the review, against the one it started for (universal agents Task 13, fix round 1): a reviewer changed in
 *  between is started over with, never passed over. */
export function sameTaskReviewer(a: Task['reviewer'], b: Task['reviewer']): boolean {
  if (a === undefined || b === undefined) return a === b
  if ('agentId' in a) return 'agentId' in b && a.agentId === b.agentId && a.modelProfileId === b.modelProfileId
  return 'accountIds' in b && a.accountIds.length === b.accountIds.length && a.accountIds.every((id, i) => b.accountIds[i] === id)
}

export interface Independence {
  /** The same external registration, or accounts of one provider that share an account (or are the same set). */
  sameAgent: boolean
  /** The same catalog agent: `claude`, `codex`, or the same catalog or custom id. */
  sameProvider: boolean
  label: ReviewIndependence
  /** Whether the reviewer runs another model than the work (model profiles design 3.11, modelIndependenceOf). */
  model: ModelIndependence
}

/** The model an agent runs, as far as Astera knows it (model profiles design 3.11): a model provider, and the model when a
 *  model profile names it. */
export interface ModelIdentity {
  modelProviderId: string
  modelId: string | null
}

/** The model provider each account provider's agent runs (the catalog's modelProviderHints for `claude` and `codex`).
 *  Which model of it an account runs is not recorded, so its model id is unknown. */
const ACCOUNT_MODEL_PROVIDER: Record<Provider, string> = { claude: 'anthropic', codex: 'openai' }

/** The model an instance runs: an account's provider with no model id; an external agent's model profile binding, or
 *  null with none (OpenCode's own settings, or an agent no profile can drive). A binding beside an account is ignored:
 *  an account Dispatch never runs on one. */
export function modelIdentityOf(i: AgentInstance, binding: Pick<ModelBinding, 'modelProviderId' | 'modelId'> | undefined): ModelIdentity | null {
  if (i.kind === 'account') return { modelProviderId: ACCOUNT_MODEL_PROVIDER[i.provider], modelId: null }
  return binding ? { modelProviderId: binding.modelProviderId, modelId: binding.modelId } : null
}

/** Whether two models differ (model profiles design 3.11), by model provider and model id only, never the profile or
 *  its address: either side unknown is unknown; other providers are other models; the same provider is the same model
 *  only when both name the same model id, unknown when either names none. */
export function modelIndependenceOf(a: ModelIdentity | null, b: ModelIdentity | null): ModelIndependence {
  if (a === null || b === null) return 'model-unknown'
  if (a.modelProviderId !== b.modelProviderId) return 'different-model'
  if (a.modelId === null || b.modelId === null) return 'model-unknown'
  return a.modelId === b.modelId ? 'same-model' : 'different-model'
}

/** Why a review that requires a different model refuses its reviewer (model profiles design 3.11). */
export const DIFFERENT_MODEL_REFUSAL = 'the reviewer runs the same model as the work, or its model is unknown'

/** What the question of a reviewer refused for its model advises: the Task's own reviewer is chosen again with `tasks
 *  review` (its Gate is marked for that), Settings' reviewer in Settings. When the work's own model is unknown (it ran on
 *  no model profile) no reviewer would do, so the advice is about the work and the ask instead (fix round 1). */
export const DIFFERENT_MODEL_ADVICE = {
  chosen: 'Ask again with `tasks review` choosing a reviewer on another model, or complete the task by hand.',
  settings: 'Choose a reviewer on another model in Settings, or complete the task by hand.',
  workUnknown:
    "The work's own model is unknown (it ran on no model profile), so no reviewer can be shown to run another: run the work on a model profile, turn off Require a different model in Settings or make the task again without --require-different-model, or complete the task by hand."
} as const

/** The advice for a reviewer refused for its model: about the work when its model is unknown, else about the reviewer. */
export function differentModelAdvice(worker: ModelIdentity | null, chosenForTask: boolean): string {
  if (worker === null) return DIFFERENT_MODEL_ADVICE.workUnknown
  return chosenForTask ? DIFFERENT_MODEL_ADVICE.chosen : DIFFERENT_MODEL_ADVICE.settings
}

/** The refusal of a reviewer when a different model is required (by the Task's requireDifferentModel or Settings ›
 *  검토자's reviewRequireDifferentModel) and its model is the same or unknown; null when it may review. */
export function modelRefusal(required: boolean, m: ModelIndependence): string | null {
  if (!required || m === 'different-model') return null
  return `${DIFFERENT_MODEL_REFUSAL} (${m}), and this review requires a different model.`
}

/** The catalog agent an instance is: an account instance's provider (the catalog's `claude` and `codex`), an external
 *  one's preset entry or `custom.<ext id>` (catalogIdOf). */
const catalogAgentOf = (i: AgentInstance): string => (i.kind === 'account' ? i.provider : catalogIdOf(i))

/** How far a reviewer stands from the agent that did the work (universal agents Task 13). Any pair of agents is taken, and
 *  none is named here. **The label never claims model independence**: two agents may run one model. Which model each
 *  runs is `model` (model profiles design 3.11): from an account's provider, or an external agent's model profile
 *  binding (`models`), and unknown without one. */
export function independenceOf(
  implementer: AgentInstance,
  reviewer: AgentInstance,
  models: { implementer?: Pick<ModelBinding, 'modelProviderId' | 'modelId'>; reviewer?: Pick<ModelBinding, 'modelProviderId' | 'modelId'> } = {}
): Independence {
  let sameAgent = false
  if (implementer.kind === 'external' && reviewer.kind === 'external') sameAgent = implementer.id === reviewer.id
  else if (implementer.kind === 'account' && reviewer.kind === 'account' && implementer.provider === reviewer.provider) {
    // A shared account, or the same set: two that name no account are the provider's own default, one agent. Not knowing
    // is taken as the same agent, never as independence
    const theirs = new Set(reviewer.accountIds)
    const sameSet = implementer.accountIds.length === reviewer.accountIds.length && implementer.accountIds.every((id) => theirs.has(id))
    sameAgent = sameSet || implementer.accountIds.some((id) => theirs.has(id))
  }
  const sameProvider = catalogAgentOf(implementer) === catalogAgentOf(reviewer)
  const model = modelIndependenceOf(modelIdentityOf(implementer, models.implementer), modelIdentityOf(reviewer, models.reviewer))
  return { sameAgent, sameProvider, label: sameAgent ? 'same-agent-separate-session' : 'cross-agent', model }
}
