// The decisions of the Settings "Reviewer" group (external reviewers), apart from the component so they can be tested:
// the renderer has no DOM test environment. Every value produced here survives the store's narrowing unchanged
// (reviewerSettingsOf in core/settings/externalReviewers.ts): name trimmed, 1 to 40 characters, one line; command
// trimmed, non-empty, one line, not a relative path; at most 20 args.
import type { ReviewerProbe } from '../../../core/acp/probeTypes'
import type { LaunchRefusalCode } from '../../../core/agents/trustView'
import {
  MAX_EXTERNAL_REVIEWERS,
  REVIEWER_PRESETS,
  canReview,
  canWork,
  isRelativeCommandPath,
  newExternalReviewerId,
  presetOf,
  type AgentEnvVar,
  type ExternalReviewer,
  type ReviewerSettings
} from '../../../core/settings/externalReviewers'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { declaredAgentOf, declaredRefusal } from '../../../core/agents/declared'
import { declaredCommandLines } from './agentListView'

const MAX_NAME_LENGTH = 40
const MAX_ARGS = 20
const LINE_BREAK = /[\r\n]/
/** The one command line the person edits (`gemini --acp`) as the store keeps it: the first part is the command, the rest
 *  its args. `name` is passed through for the caller to validate. */
export function fieldsOfLine(name: string, line: string): Fields {
  const [command = '', ...args] = argsOfLine(line)
  return { name, command, args }
}

/** A registered reviewer as its command line reads */
export const lineOfReviewer = (r: Pick<ExternalReviewer, 'command' | 'args'>): string => lineOfArgs([r.command, ...r.args])

/** A reviewer's name in a chip is cut here; the element's title holds the whole name */
const CHIP_NAME_MAX = 20

type Fields = Omit<ExternalReviewer, 'id'>
type FieldError = { error: 'name' | 'command' }

/** The fields as the store keeps them, or the field that does not fit. Too many args reads as a bad command line. The
 *  preset an agent was added from is kept (acp/version.ts reads it), and so are its environment variables (none kept as
 *  absent, as the store keeps them). */
function cleaned(r: Fields): Fields | FieldError {
  const name = r.name.trim()
  const command = r.command.trim()
  if (!name || name.length > MAX_NAME_LENGTH || LINE_BREAK.test(name)) return { error: 'name' }
  if (!command || LINE_BREAK.test(command) || isRelativeCommandPath(command) || r.args.length > MAX_ARGS) return { error: 'command' }
  return { name, command, args: [...r.args], ...(r.preset ? { preset: r.preset } : {}), ...envOf(r.env) }
}

/** `env` as a registration keeps it: a copy, absent when there are none. */
const envOf = (env: ExternalReviewer['env']): { env?: AgentEnvVar[] } => (env !== undefined && env.length > 0 ? { env: env.map((v) => ({ ...v })) } : {})

/** An add over a hidden registration of the same agent (taken out in Settings > 계정) shows that one again instead (G3, fix
 *  round 2): no second row of the same name, and no room taken. It takes the form's name. Its command line stays its own
 *  when the form says the preset's own line (what picking the preset fills: the person typed none); a line the person
 *  typed replaces it, as an edit would, so one the start-up search found becomes the person's. */
function revivedHidden(s: ReviewerSettings, c: Fields): ReviewerSettings | null {
  const key = presetOf(c)
  if (key === null) return null
  const x = s.reviewers.find((r) => r.hidden === true && presetOf(r) === key)
  if (x === undefined) return null
  const p = REVIEWER_PRESETS.find((q) => q.key === key)
  const presetLine = p !== undefined && c.command === p.command && c.args.length === p.args.length && c.args.every((a, i) => a === p.args[i])
  const line = presetLine ? { command: x.command, args: [...x.args] } : { command: c.command, args: [...c.args] }
  const source = x.source === 'detected' && line.command !== x.command ? 'manual' : x.source
  const preset = x.preset ?? c.preset
  // Its variables are the registration's own, so it keeps them (and main the secret values they name)
  const back: ExternalReviewer = { id: x.id, name: c.name, ...line, ...(preset ? { preset } : {}), ...(source ? { source } : {}), ...envOf(x.env) }
  return { ...s, reviewers: s.reviewers.map((r) => (r.id === x.id ? back : r)) }
}

/** Whether a registration can start as far as this screen knows: a plugin's agent only while its plugin runs it now. */
const startsNow = (r: Pick<ExternalReviewer, 'plugin'>): boolean => r.plugin === undefined || declaredRefusal(r.plugin) === null

/** The registrations Settings' 검토자 select offers: all but those that may not review (Hermes, canReview) and a plugin's
 *  agent that cannot start now; the one chosen stays offered whatever it is, so the select shows what is set. */
export const reviewerChoicesOf = (s: ReviewerSettings | null): ExternalReviewer[] =>
  (s?.reviewers ?? []).filter((r) => r.id === s?.reviewBy || (canReview(r) && startsNow(r)))

/** The registrations New Task offers as its external worker: all but a plugin's agent its plugin does not let work, or that
 *  cannot start now. */
export const workerChoicesOf = (regs: readonly ExternalReviewer[]): ExternalReviewer[] => regs.filter((r) => canWork(r) && startsNow(r))

/** What a plugin's agent's row shows in place of a command line: the lines its plugin declares, or that the plugin is gone. */
export function declaredLineOf(key: string, t: (key: MessageKey, params?: MessageParams) => string): string {
  const a = declaredAgentOf(key)
  return a !== undefined ? declaredCommandLines(a).join(' · ') : t('account.agent.pluginGone')
}

export function withReviewerAdded(s: ReviewerSettings, r: Fields): ReviewerSettings | { error: 'limit' | 'name' | 'command' } {
  const c = cleaned(r)
  const back = 'error' in c ? null : revivedHidden(s, c)
  if (back !== null) return back
  if (s.reviewers.length >= MAX_EXTERNAL_REVIEWERS) return { error: 'limit' }
  if ('error' in c) return c
  let id = newExternalReviewerId()
  while (s.reviewers.some((x) => x.id === id)) id = newExternalReviewerId()
  return { ...s, reviewers: [...s.reviewers, { id, ...c }] }
}

/** The registration an add (`next`, from withReviewerAdded over `prev`) made: one with a new id, or a hidden one shown
 *  again. Undefined when none. Its confirm is asked before the add is saved. */
export function addedReviewerOf(prev: ReviewerSettings, next: ReviewerSettings): ExternalReviewer | undefined {
  const was = new Map(prev.reviewers.map((r) => [r.id, r]))
  return next.reviewers.find((r) => {
    const old = was.get(r.id)
    return old === undefined || (old.hidden === true && r.hidden !== true)
  })
}

/** `r` without the entry of `id`: a reviewer's Test result once it no longer describes the reviewer (a saved edit). */
export function withoutKey<T>(r: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...rest } = r
  return rest
}

/** A removed choice returns to automatic (null), and its model profile goes with it */
export function withReviewerRemoved(s: ReviewerSettings, id: string): ReviewerSettings {
  const reviewBy = s.reviewBy === id ? null : s.reviewBy
  return { reviewers: s.reviewers.filter((r) => r.id !== id), reviewBy, ...withChoiceModel(s, reviewBy), ...requiresDifferent(s.reviewRequireDifferentModel === true) }
}

/** 다른 모델 요구 (reviewRequireDifferentModel, model profiles design 3.11) as kept: true when on, absent when off. It is for
 *  every reviewer, so no change of the choice drops it. */
const requiresDifferent = (on: boolean): { reviewRequireDifferentModel?: true } => (on ? { reviewRequireDifferentModel: true } : {})

/** The settings with 다른 모델 요구 ticked (`on`) or not. */
export function withRequireDifferentModel(s: ReviewerSettings, on: boolean): ReviewerSettings {
  const { reviewRequireDifferentModel: _was, ...rest } = s
  return { ...rest, ...requiresDifferent(on) }
}

/** The reviewer's model profile (reviewByModelProfile) as kept beside `reviewBy`: the one `s` holds while the choice is
 *  still `s`'s, none once it changes. */
const withChoiceModel = (s: ReviewerSettings, reviewBy: string | null): { reviewByModelProfile?: string } =>
  reviewBy !== null && reviewBy === s.reviewBy && s.reviewByModelProfile !== undefined ? { reviewByModelProfile: s.reviewByModelProfile } : {}

/** `next` as saved after `prev`: a reviewer chosen again (or automatic) drops the model profile picked for the one before,
 *  as the store does (appSettingsStore setReviewerSettings), so the screen never shows it beside the new choice. */
export function withChoiceKept(prev: ReviewerSettings | null, next: ReviewerSettings): ReviewerSettings {
  if (prev !== null && next.reviewBy === prev.reviewBy) return next
  const { reviewByModelProfile: _model, ...rest } = next
  return rest
}

/** The settings with the reviewer's model profile `id` picked ('' for OpenCode's own settings). */
export function withReviewByModel(s: ReviewerSettings, id: string): ReviewerSettings {
  const { reviewByModelProfile: _model, ...rest } = s
  return { ...rest, ...(id !== '' && s.reviewBy !== null ? { reviewByModelProfile: id } : {}) }
}

/** The list as read once the start-up agent search under way ended (`after`) joined into the one on screen (`current`, which
 *  the person may have changed since the first read, `before`): the registrations the search made, those `after` has and
 *  `before` had not, are added after its rows unless already there. Nothing else of `after` is taken, so the screen's edits
 *  stand. A first read that failed (`before` null) knew nothing: every row of `after` not on screen is added, and its
 *  choice when the screen made none. `current` itself when nothing joins. */
export function withSearchJoined(current: ReviewerSettings, before: ReviewerSettings | null, after: ReviewerSettings): ReviewerSettings {
  const known = new Set([...(before?.reviewers ?? []), ...current.reviewers].map((r) => r.id))
  const joined = after.reviewers.filter((r) => !known.has(r.id))
  const reviewBy = before === null && current.reviewBy === null ? after.reviewBy : current.reviewBy
  // 다른 모델 요구 as the screen has it, or as `after` has it when the first read failed and the screen showed it off
  const different = current.reviewRequireDifferentModel === true || (before === null && after.reviewRequireDifferentModel === true)
  if (joined.length === 0 && reviewBy === current.reviewBy && different === (current.reviewRequireDifferentModel === true)) return current
  return { reviewers: [...current.reviewers, ...joined], reviewBy, ...withChoiceModel(current, reviewBy), ...requiresDifferent(different) }
}

/** An edit of the name and the line keeps the preset the agent was added from: presetOf drops it once the command is
 *  another program. A program typed here over one the start-up search found makes it the person's (`manual`), which that
 *  search never repoints; a name or arguments edited leave it where it came from. An edit without `env` (the row's name
 *  and line) keeps the registration's variables; one with `env` (the 자세히 dialog) sets them, `[]` removing them all. */
export function withReviewerEdited(s: ReviewerSettings, r: ExternalReviewer): ReviewerSettings | FieldError {
  const env = r.env ?? s.reviewers.find((x) => x.id === r.id)?.env
  const c = cleaned({ ...r, env })
  if ('error' in c) return c
  const sourceOf = (x: ExternalReviewer): ExternalReviewer['source'] => (x.source === 'detected' && c.command !== x.command ? 'manual' : x.source)
  return {
    ...s,
    reviewers: s.reviewers.map((x) => {
      if (x.id !== r.id) return x
      const source = sourceOf(x)
      return { id: r.id, ...c, ...(x.preset ? { preset: x.preset } : {}), ...(source ? { source } : {}), ...(x.hidden === true ? { hidden: true } : {}) }
    })
  }
}

/** The args line the person edits. Whitespace separates args. A double-quoted section groups (its quotes are removed)
 *  and may sit anywhere in an arg, as in --root="C:\a b\". Inside a quoted section two double quotes in a row are
 *  one literal double quote. A backslash is always itself and escapes nothing, so a Windows path may end in one before
 *  its closing quote. A quoted section alone is an empty arg; an unterminated quote runs to the end of the line. */
export function argsOfLine(line: string): string[] {
  const args: string[] = []
  let cur = ''
  let has = false
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"'
        i++
      } else {
        quoted = !quoted
      }
      has = true
    } else if (!quoted && /\s/.test(ch)) {
      if (has) args.push(cur)
      cur = ''
      has = false
    } else {
      cur += ch
      has = true
    }
  }
  if (has) args.push(cur)
  return args
}

/** The inverse of argsOfLine: an arg that is empty or holds whitespace or a double quote is wrapped in double quotes, each
 *  inner double quote doubled; any other arg is written as it is. Every string without a line break round trips. */
export function lineOfArgs(args: string[]): string {
  return args
    .map((a) => (a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a))
    .join(' ')
}

/** Whether the OpenCode hint shows (its minimum version, what it reads and where it sends work with no provider set):
 *  while an OpenCode is registered or picked in the add form. */
export function showsOpencodeHint(s: ReviewerSettings | null, picked: string): boolean {
  return picked === 'opencode' || (s?.reviewers.some((r) => presetOf(r) === 'opencode') ?? false)
}

/** The name a row or a chip shows in place of the provider: an external reviewer's, or an external agent's working the
 *  Task (Phase 5 A1), whose id stands until the run reads its name. Undefined for a Claude or Codex worker. */
export function externalNameOf(x: { externalReviewer?: { id?: string; name: string }; externalAgent?: { id: string; name: string } }): string | undefined {
  if (x.externalReviewer) return x.externalReviewer.name
  if (x.externalAgent) return x.externalAgent.name || x.externalAgent.id
  return undefined
}

/** A reviewer's name as a chip shows it */
export function reviewerChipName(name: string): string {
  const chars = Array.from(name)
  return chars.length > CHIP_NAME_MAX ? `${chars.slice(0, CHIP_NAME_MAX).join('')}…` : name
}

type Translate = (key: MessageKey, params?: MessageParams) => string

const REFUSAL_KEY: Readonly<Record<LaunchRefusalCode, MessageKey>> = {
  AGENT_UNTRUSTED: 'agents.refusal.untrusted',
  AGENT_SECRET_MISSING: 'agents.refusal.secretMissing',
  AGENT_TRUST_UNAVAILABLE: 'agents.refusal.unavailable'
}

/** What the Test button's answer says, in the person's language by `kind`. `agentName`: the registration's name, which a
 *  launch gate refusal names (empty when not known); `{names}`: the secrets the refusal says are missing (ruling R6). */
export function probeText(p: ReviewerProbe, t: Translate, agentName = ''): string {
  if (p.ok) {
    const { title, name, version } = p.agent
    const agent = [title ?? name, version ?? p.cliVersion].filter((x): x is string => !!x).join(' ')
    return t('settings.reviewer.test.ok', { agent })
  }
  switch (p.kind) {
    case 'refused':
      return t(REFUSAL_KEY[p.code], p.code === 'AGENT_SECRET_MISSING' ? { agent: agentName, names: (p.missing ?? []).join(', ') } : { agent: agentName })
    case 'too-old':
      return t('settings.reviewer.test.too-old', { version: p.version, min: p.min })
    case 'not-found':
      return t('settings.reviewer.test.not-found')
    case 'timeout':
      return t('settings.reviewer.test.timeout')
    case 'unsupported-version':
      return t('settings.reviewer.test.unsupported-version')
    case 'sign-in':
      return t('settings.reviewer.test.sign-in', { message: p.message })
    default:
      return t('settings.reviewer.test.failed', { message: p.message })
  }
}
