// The app's side of registered agents (custom agents design): saving the registrations with their secret values, a
// person's confirmation of each, signing what the agent search registers itself, and the launch gate everything main
// starts passes. main is the only writer of confirmations besides the Host's one-time marking (trust.ts createKey). Secret
// values go into the agent store and never come back: what this answers carries names only.
import { withAgentColors } from '../core/accounts/colors'
import type { ReviewerProbe } from '../core/acp/probeTypes'
import type { AgentRow } from '../core/agents/view'
import { contentHashOf } from '../core/agents/agentChecks'
import { agentSecrets } from '../core/agents/agentSecrets'
import { agentSecretStore } from '../core/agents/agentStore'
import { createLaunchGate, type LaunchGate } from '../core/agents/launchGate'
import { applyRegistrationEnv, secretNamesOf, secretValueProblem } from '../core/agents/registrationEnv'
import { AgentTrustUnavailable, agentTrust } from '../core/agents/trust'
import { canonicalOf, type AgentConfirmAnswer, type AgentSecretWrite, type AgentStates } from '../core/agents/trustView'
import { accountDirOf, isAccountPreset, type AccountPreset } from '../core/agents/agentAccount'
import type { CredentialUse } from '../core/audit/types'
import { redactSecrets } from '../core/remote/redact'
import type { SecretStore } from '../core/secrets/secretStore'
import {
  EXTERNAL_AGENT_ID, MAX_EXTERNAL_REVIEWERS, narrowedReviewerSettings, newExternalReviewerId, presetOf, type ExternalReviewer, type ReviewerSettings
} from '../core/settings/externalReviewers'
import { DECLARED_AGENT_KEY, declaredAgentOf, declaredAgents, type DeclaredAgent } from '../core/agents/declared'
import type { Message } from '../core/i18n'

export type AgentUse = Omit<CredentialUse, 'id' | 'at' | 'requestId'>
/** A command to the Host, as registerIpc's orch-call sends it (the same one appPullRequests.ts is given). */
export type HostCall = (m: { cmd: string; args: Record<string, unknown>; sessionId: string }) => Promise<{ status: number; body: unknown }>

export interface AgentRegistrations {
  gate: LaunchGate
  /** Which registrations are confirmed and which secret names are held, or the store's problem. Never a value. */
  states(): Promise<AgentStates>
  /** Saves the settings (the old Settings save), then tidies what a removed registration left. It never confirms. When
   *  the confirmations cannot be read first, it refuses an added id or a changed content (ruling R13). */
  setSettings(next: ReviewerSettings): Promise<ReviewerSettings>
  save(next: ReviewerSettings, o: { confirm: string[]; secrets: AgentSecretWrite[] }): Promise<{ settings: ReviewerSettings; states: AgentStates }>
  /** One change of the saved list as it stands at its turn in the queue, saved as setSettings saves, or as save does when
   *  `confirm` names registrations a person added (accounts of their agents, agentAccounts.ts). */
  change(fn: (s: ReviewerSettings) => { next: ReviewerSettings; confirm?: string[] }): Promise<ReviewerSettings>
  /** Signs the saved registration `id` only when it is the content the person's confirm showed (`shown`, its canonicalOf):
   *  otherwise nothing is signed and the answer says it changed (ruling R11). */
  confirm(id: string, shown: string): Promise<AgentConfirmAnswer>
  /** One change the agent search makes of the saved list as it stands at its turn in the queue. Each registration it added
   *  is confirmed and a confirmed one it moved stays so, before the file holds them. `fn` answering the list it was given
   *  saves nothing. */
  detected(fn: (s: ReviewerSettings) => ReviewerSettings): Promise<void>
  /** Gives a colour to each saved registration that has none, one an older version saved. Writes nothing when all do. */
  colour(): Promise<void>
  /** Settings › Agents' Register of an agent a plugin declares (provider plugin SDK design §6): a registration of its key,
   *  saved confirmed, as an account a person adds is (the program line was consented to at the plugin's install). Refused,
   *  saving nothing, when main's list of declared agents has it asleep or does not have it. */
  registerDeclared(key: string): Promise<{ ok: true; id: string } | { ok: false; message: Message }>
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Why the declared agent `key` cannot be registered now, in the words Settings › Agents shows; null when it can. */
export function declaredRefusal(key: string): Message | null {
  const list = declaredAgents()
  if (!list.read) return { key: 'agentList.declared.notRead' }
  const pluginId = key.includes(':') ? key.slice(0, key.indexOf(':')) : key
  const plugin = DECLARED_AGENT_KEY.test(key) ? list.plugins.find((p) => p.id === pluginId) : undefined
  if (plugin === undefined) return { key: 'agentList.orphan.not-installed', params: { plugin: pluginId } }
  const agent = declaredAgentOf(key)
  if (agent === undefined) return { key: 'agentList.orphan.dropped', params: { plugin: plugin.displayName } }
  return agent.dormant === null ? null : { key: `agentList.dormant.${agent.dormant.code}`, params: { plugin: plugin.displayName } }
}
const sameArgs = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

export function createAgentRegistrations(d: {
  profileDir: string
  appSettings: { getReviewerSettings(): ReviewerSettings; setReviewerSettings(v: ReviewerSettings): Promise<ReviewerSettings> }
  /** The colours the accounts have, which no registration takes. */
  accountColors?: () => string[]
  recordUse?: (u: AgentUse) => void
  log(m: string): void
  /** Called after a save that wrote secret values succeeded, with the distinct ids they were for: a Test answer recorded for
   *  them no longer says anything about the new values. The save answers after what it returns settles, so a list read
   *  after the answer no longer shows that record; a failure there is logged and the save still answers. */
  onSecretsSaved?: (ids: string[]) => void | Promise<void>
  /** Whether the Host attached now is too old for an agent (hostCannotRunAccount): a person's save that adds one is refused. */
  hostCannot?: (preset: AccountPreset | null, ownFolder: boolean, before: number) => boolean
  /** Test injection: the agent store, else the profile's (agentSecretStore). */
  store?: SecretStore
}): AgentRegistrations {
  const store = d.store ?? agentSecretStore(d.profileDir)
  const trust = agentTrust(store)
  const secrets = agentSecrets(store)
  const saved = (): ExternalReviewer[] => d.appSettings.getReviewerSettings().reviewers
  /** Every save goes through here, so no registration is kept without a colour. */
  const write = (next: ReviewerSettings): Promise<ReviewerSettings> =>
    d.appSettings.setReviewerSettings(withAgentColors(narrowedReviewerSettings(next), saved(), d.accountColors?.() ?? []))
  const gate = createLaunchGate({ actor: 'app', registrations: async () => saved(), trust, secrets, ...(d.recordUse ? { recordUse: d.recordUse } : {}) })

  // One change at a time: a save's tidy reads the list it saved, so a second save running beside it could have its new
  // secret values and confirmation tidied away
  let chain: Promise<unknown> = Promise.resolve()
  const queued = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => undefined)
    return run
  }

  const states = async (): Promise<AgentStates> => {
    const all = saved()
    try {
      const trusted = await trust.trusted(all)
      return { trusted: all.filter((r) => trusted.has(r.id)).map((r) => r.id), stored: await secrets.stored(all) }
    } catch (e) {
      if (e instanceof AgentTrustUnavailable) return { trusted: [], stored: {}, problem: e.problem }
      throw e
    }
  }

  /** The secret values and fingerprints of registrations no longer saved go. The settings are saved already, so a store
   *  that fails here is logged and the leftovers wait for the next save: a fingerprint whose id is gone matches nothing. */
  const tidy = async (kept: readonly ExternalReviewer[]): Promise<void> => {
    try {
      await secrets.tidy(kept)
      await trust.tidy(kept.map((r) => r.id))
    } catch (e) {
      d.log(`agent registrations: what removed agents left could not be tidied (${messageOf(e)})`)
    }
  }

  /** Each write first reads the trust of the list in the settings file before the change (ruling R3), so the one-time
   *  marking (design 5.3) runs with that list and never with one a change added to. */
  const markBefore = async (before: readonly ExternalReviewer[]): Promise<void> => {
    await trust.trusted(before)
  }

  const setSettings = async (next: ReviewerSettings): Promise<ReviewerSettings> => {
    // A store that fails does not stop the plain save, so Settings stays usable: nothing is confirmed here. Except
    // (ruling R13) a save that adds an id or changes what a confirmation covers (canonicalOf): unmarked, the next first
    // marking (trust.ts createKey) would confirm it with no person. A removal and a name-only edit go through
    const before = saved()
    try {
      await markBefore(before)
    } catch (e) {
      const was = new Map(before.map((r) => [r.id, canonicalOf(r)]))
      if (narrowedReviewerSettings(next).reviewers.some((r) => was.get(r.id) !== canonicalOf(r))) throw e
      d.log(`agent registrations: the confirmations are not available before a save (${messageOf(e)})`)
    }
    const settings = await write(next)
    await tidy(settings.reviewers)
    return settings
  }

  const save = async (next: ReviewerSettings, o: { confirm: string[]; secrets: AgentSecretWrite[] }): Promise<{ settings: ReviewerSettings; states: AgentStates }> => {
    const narrowed = narrowedReviewerSettings(next)
    const byId = new Map(narrowed.reviewers.map((r) => [r.id, r]))
    // Every secret write is checked before anything is written. The refusal names the variable, never its value
    for (const w of o.secrets) {
      const r = byId.get(w.id)
      if (r === undefined) throw new Error(`a secret value is for ${w.id}, which is not among the saved agents`)
      if (!secretNamesOf(r).includes(w.name)) throw new Error(`${w.name} is not a secret variable of ${r.name}`)
      const bad = secretValueProblem(w.value)
      if (bad !== null) throw new Error(`the secret value of ${w.name} is refused (${bad})`)
    }
    await markBefore(saved())
    await secrets.put(o.secrets)
    // The fingerprint before the file, so no start ever reads the new file without it
    const confirmed = narrowed.reviewers.filter((r) => o.confirm.includes(r.id))
    if (confirmed.length > 0) await trust.confirm(confirmed)
    const settings = await write(next)
    await tidy(settings.reviewers)
    if (o.secrets.length > 0 && d.onSecretsSaved) {
      try {
        await d.onSecretsSaved([...new Set(o.secrets.map((w) => w.id))])
      } catch (e) {
        d.log(`agent registrations: onSecretsSaved failed (${messageOf(e)})`)
      }
    }
    return { settings, states: await states() }
  }

  /** Refuses a list holding an agent that is new in it, or was another agent, and that the Host attached now cannot start.
   *  The renderer knows the refusal by its first word. */
  const hostTakes = (next: ReviewerSettings): void => {
    const was = new Map(saved().map((r) => [r.id, presetOf(r)]))
    narrowedReviewerSettings(next).reviewers.forEach((r, before) => {
      const preset = presetOf(r)
      if (was.has(r.id) && was.get(r.id) === preset) return
      if (d.hostCannot?.(isAccountPreset(preset) ? preset : null, accountDirOf(r) !== null, before)) throw new Error(`AGENT_HOST_OLD: ${r.name}`)
    })
  }

  return {
    gate,
    states,
    setSettings: (next) => queued(async () => {
      hostTakes(next)
      return setSettings(next)
    }),
    save: (next, o) => queued(async () => {
      hostTakes(next)
      return save(next, o)
    }),
    change: (fn) => queued(async () => {
      const { next, confirm } = fn(d.appSettings.getReviewerSettings())
      return confirm === undefined || confirm.length === 0 ? setSettings(next) : (await save(next, { confirm, secrets: [] })).settings
    }),

    confirm: (id, shown) => queued(async (): Promise<AgentConfirmAnswer> => {
      const all = saved()
      const r = all.find((x) => x.id === id)
      if (r === undefined) throw new Error(`no saved agent has the id ${id}`)
      await markBefore(all)
      // What the person saw, or nothing: the screen's copy can be older than the file (the agent search moved it)
      if (canonicalOf(r) !== shown) return { ok: false, changed: true, states: await states() }
      await trust.confirm([r])
      return { ok: true, states: await states() }
    }),

    detected: (fn) => queued(async () => {
      const before = d.appSettings.getReviewerSettings()
      const next = fn(before)
      if (next === before) return
      await markBefore(before.reviewers)
      const was = new Map(before.reviewers.map((r) => [r.id, r]))
      const added: ExternalReviewer[] = []
      // Signed as it will be saved: the narrowed value, the same one AppSettingsStore keeps
      for (const r of narrowedReviewerSettings(next).reviewers) {
        if (r.source !== 'detected') continue
        const old = was.get(r.id)
        if (old === undefined) added.push(r)
        else if (old.command !== r.command || !sameArgs(old.args, r.args)) {
          if (!(await trust.carry(old, r))) d.log(`agent search: ${r.name} (${r.id}) moved and was not confirmed before, so it still needs a confirm`)
        }
      }
      if (added.length > 0) await trust.confirm(added)
      await setSettings(next)
    }),

    colour: () => queued(async () => {
      if (saved().some((r) => r.color === undefined)) await write(d.appSettings.getReviewerSettings())
    }),

    registerDeclared: (key) => queued(async (): Promise<{ ok: true; id: string } | { ok: false; message: Message }> => {
      const refused = declaredRefusal(key)
      if (refused !== null) return { ok: false, message: refused }
      const agent = declaredAgentOf(key) as DeclaredAgent
      const s = d.appSettings.getReviewerSettings()
      if (s.reviewers.length >= MAX_EXTERNAL_REVIEWERS) return { ok: false, message: { key: 'settings.reviewer.limit', params: { max: MAX_EXTERNAL_REVIEWERS } } }
      let id = newExternalReviewerId()
      while (s.reviewers.some((r) => r.id === id)) id = newExternalReviewerId()
      const r: ExternalReviewer = { id, name: agent.name, command: '', args: [], plugin: key, source: 'manual' }
      await save({ ...s, reviewers: [...s.reviewers, r] }, { confirm: [id], secrets: [] })
      return { ok: true, id }
    })
  }
}

/** The options of settings.saveAgentRegistrations, as the renderer sends them: at most MAX_EXTERNAL_REVIEWERS ids to
 *  confirm, and at most 200 secret writes of three strings. Anything else is refused, without quoting a value. */
export const MAX_SECRET_WRITES = 200

export function saveOptionsOf(raw: unknown): { confirm: string[]; secrets: AgentSecretWrite[] } {
  const o = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (o === null) throw new Error('INVALID_AGENT_SAVE: the options are { confirm, secrets }')
  const { confirm, secrets } = o
  if (!Array.isArray(confirm) || confirm.length > MAX_EXTERNAL_REVIEWERS || !confirm.every((id) => typeof id === 'string' && EXTERNAL_AGENT_ID.test(id)))
    throw new Error(`INVALID_AGENT_SAVE: confirm is a list of at most ${MAX_EXTERNAL_REVIEWERS} agent ids`)
  const isWrite = (w: unknown): w is AgentSecretWrite => {
    if (w === null || typeof w !== 'object' || Array.isArray(w)) return false
    const x = w as Record<string, unknown>
    return typeof x.id === 'string' && typeof x.name === 'string' && typeof x.value === 'string'
  }
  if (!Array.isArray(secrets) || secrets.length > MAX_SECRET_WRITES || !secrets.every(isWrite))
    throw new Error(`INVALID_AGENT_SAVE: secrets is a list of at most ${MAX_SECRET_WRITES} { id, name, value } strings`)
  return { confirm: [...confirm], secrets: secrets.map((w) => ({ id: w.id, name: w.name, value: w.value })) }
}

/** The content settings.confirmAgent says the person's confirm showed (canonicalOf of it, ruling R11), as the renderer
 *  sends it: a string of at most 1,048,576 characters. The largest registration the rules keep (MAX_ENV_VARS plain values
 *  of MAX_PLAIN_VALUE characters, each escaped by JSON) is well over 65,536, and under this (ruling R15). */
export const MAX_CONFIRM_SHOWN = 1048576

export function confirmShownOf(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > MAX_CONFIRM_SHOWN) throw new Error(`INVALID_AGENT_CONFIRM: what the confirm showed is a string of at most ${MAX_CONFIRM_SHOWN} characters`)
  return raw
}

/** The id settings.confirmAgent names, as the renderer sends it. */
export function agentIdOf(raw: unknown): string {
  if (typeof raw !== 'string' || !EXTERNAL_AGENT_ID.test(raw)) throw new Error('INVALID_AGENT_ID: an agent id is ext_ and 8 hex')
  return raw
}

/** main's recordUse for the launch gate: each use goes to the Host (credentials-record), the one writer of credential uses,
 *  as the worktree panel's Create PR's do (appPullRequests.ts). Never waits and never rejects (the gate calls it
 *  synchronously): a use the Host does not take is logged by what it was. `call`: the Host call registerIpc attaches,
 *  null before it does. */
export function hostAgentUseRecorder(d: { call: () => HostCall | null; log(m: string): void }): (u: AgentUse) => void {
  return (u) => {
    const what = `${u.action} ${u.entryId ?? '-'} ${u.outcome}`
    const failed = (why: string): void => d.log(`credential uses could not be recorded (${why}): ${what}`)
    const use = {
      action: u.action, ...(u.entryId !== undefined ? { entryId: u.entryId } : {}), resource: u.resource, outcome: u.outcome,
      ...(u.taskId !== undefined ? { taskId: u.taskId } : {}),
      ...(u.runId !== undefined ? { runId: u.runId } : {}),
      ...(u.jobId !== undefined ? { jobId: u.jobId } : {})
    }
    const call = d.call()
    if (call === null) return failed('the Host is not connected yet')
    try {
      void call({ cmd: 'credentials-record', args: { uses: [use] }, sessionId: '' }).then(
        (r) => {
          if (r.status !== 200) failed(`the Host answered ${r.status}`)
        },
        (e: unknown) => failed(messageOf(e))
      )
    } catch (e) {
      failed(messageOf(e))
    }
  }
}

/** main's side of the Host's Test records (agents-check-record, app only): every Test answer goes there with the hash of the
 *  registration it tested, and a changed secret clears the record. Never rejects; a failure is logged. `record` and `clear`
 *  settle once the Host answered or the call failed, so the Test's answer and the secret save can wait for them and a list
 *  read after that answer shows the change (ruling R13). A failed answer's message is redacted here as well: this process remembered
 *  the secret values the gate handed the probe, the Host cannot know them. A refusal records nothing (the Host refuses it
 *  too). */
export function hostAgentCheckRecorder(d: { call: () => HostCall | null; log(m: string): void }): {
  record(r: ExternalReviewer, p: ReviewerProbe): Promise<void>
  clear(id: string): Promise<void>
} {
  const send = (id: string, args: Record<string, unknown>): Promise<void> => {
    const failed = (why: string): void => d.log(`a Test record for ${id} could not be sent (${why})`)
    const call = d.call()
    if (call === null) return Promise.resolve(failed('the Host is not connected yet'))
    try {
      return call({ cmd: 'agents-check-record', args: { id, ...args }, sessionId: '' }).then(
        (r) => {
          if (r.status !== 200) failed(`the Host answered ${r.status}`)
        },
        (e: unknown) => failed(messageOf(e))
      )
    } catch (e) {
      return Promise.resolve(failed(messageOf(e)))
    }
  }
  return {
    record: (r, p) => {
      if (!p.ok && p.kind === 'refused') return Promise.resolve()
      return send(r.id, { contentHash: contentHashOf(r), probe: p.ok ? p : { ...p, message: redactSecrets(p.message) } })
    },
    clear: (id) => send(id, { clear: true })
  }
}

/** agentList.read: the Host's agents-list answers the rows as a bare array (the `{ agents }` wrapper is the CLI output
 *  layer's, which a call from main does not go through). Never rejects. */
export async function readAgentList(call: HostCall): Promise<{ ok: true; rows: AgentRow[] } | { ok: false; error: string }> {
  try {
    const r = await call({ cmd: 'agents-list', args: {}, sessionId: '' })
    if (r.status !== 200) return { ok: false, error: `the Host answered ${r.status}` }
    if (!Array.isArray(r.body)) return { ok: false, error: 'the Host answered no list of agents' }
    return { ok: true, rows: r.body as AgentRow[] }
  } catch (e) {
    return { ok: false, error: messageOf(e) }
  }
}

/** settings.testExternalReviewer: the saved registration `{ id }` names, through the launch gate first. A malformed
 *  argument, an id not saved and a refusal answer without anything started; otherwise `probe` runs with the registration's
 *  values over `baseEnv`, as a review's start has them. */
export async function testAgentRegistration(a: {
  input: unknown
  registrations: () => readonly ExternalReviewer[]
  gate: Pick<LaunchGate, 'check'>
  baseEnv: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  probe: (r: ExternalReviewer, env: NodeJS.ProcessEnv) => Promise<ReviewerProbe>
  /** Every probe answer (never a refusal), for the Host's Test record. Waited for, so the answer comes once the record is in
   *  (ruling R13). */
  onAnswer?: (r: ExternalReviewer, p: ReviewerProbe) => void | Promise<void>
}): Promise<ReviewerProbe> {
  const id = a.input !== null && typeof a.input === 'object' ? (a.input as Record<string, unknown>).id : undefined
  if (typeof id !== 'string' || !EXTERNAL_AGENT_ID.test(id)) return { ok: false, kind: 'protocol', message: 'invalid reviewer' }
  const r = a.registrations().find((x) => x.id === id)
  if (r === undefined) return { ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: `No saved agent has the id ${id}: save it in Settings › Agents › Reviewers first.` }
  const check = await a.gate.check(r)
  if (!check.ok) {
    const { code, message, details } = check.refusal
    // The names of the secrets missing (never a value), for the screen to name them (ruling R6)
    return { ok: false, kind: 'refused', code, message, ...(details.missing !== undefined ? { missing: [...details.missing] } : {}) }
  }
  const answer = await a.probe(r, applyRegistrationEnv({ ...a.baseEnv }, check.env, a.platform))
  try {
    await a.onAnswer?.(r, answer)
  } catch {
    // a record that cannot be kept never changes what the Test answers
  }
  return answer
}
