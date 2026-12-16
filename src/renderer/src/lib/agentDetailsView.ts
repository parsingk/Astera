// The decisions of the 자세히 dialog (custom agents design 4.2), apart from it so they can be tested: the rows a
// registration's environment variables show, and what a save of them writes. A secret's value goes only into the secret
// writes, never into the registration, and is never shown again once saved (the row says it is stored). The rules are
// core's (registrationEnv.ts), the same ones saving and starting apply.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { MAX_ENV_VARS, MAX_PLAIN_VALUE, envListProblem, secretValueProblem, type EnvProblem } from '../../../core/agents/registrationEnv'
import { canonicalOf, type AgentSecretWrite } from '../../../core/agents/trustView'
import type { AgentEnvVar, ExternalReviewer } from '../../../core/settings/externalReviewers'

type Translate = (key: MessageKey, params?: MessageParams) => string

/** One variable as the dialog edits it. `value`: a plain value, or a secret value typed now ('' keeps the stored one).
 *  `stored`: a secret whose value the store holds under this name. */
export type EnvRow = { name: string; secret: boolean; value: string; stored: boolean }
/** A row the save refuses: one of core's list rules, or a secret value with none stored, too long, or with a NUL (R2). */
export type DetailsProblem = EnvProblem | 'secret-empty' | 'secret-too-long' | 'secret-invalid'

/** The rows of `r`'s variables, in its order. `stored`: the secret names the store holds for it (AgentStates.stored). */
export function envRowsOf(r: ExternalReviewer, stored: readonly string[]): EnvRow[] {
  return (r.env ?? []).map((v) =>
    v.secret ? { name: v.name, secret: true, value: '', stored: stored.includes(v.name) } : { name: v.name, secret: false, value: v.value, stored: false }
  )
}

/** `row` with its name typed: a secret is stored only when the store holds the new name. */
export function renamedRow(row: EnvRow, name: string, stored: readonly string[]): EnvRow {
  return { ...row, name, stored: row.secret && stored.includes(name.trim()) }
}

/** `row` made secret or plain. Made secret, it keeps the value: a person types the value and then ticks the box, and what
 *  they typed, in plain sight a moment ago, is the secret (the field hides it, and the save writes it to the store, never
 *  to the settings file). Made plain, it empties, so a secret typed never turns into a plain value the settings file would
 *  keep. */
export function secretToggled(row: EnvRow, secret: boolean, stored: readonly string[]): EnvRow {
  return { name: row.name, secret, value: secret ? row.value : '', stored: secret && stored.includes(row.name.trim()) }
}

const SECRET_PROBLEM = { empty: 'secret-empty', 'too-long': 'secret-too-long', invalid: 'secret-invalid' } as const

/** A save of `rows` for `r`: the next registration (every other field kept, `env` always set so an edit with none left
 *  removes them), the secret values typed as writes, and whether what a confirm covers changed (canonicalOf: a new secret
 *  value alone does not). Or the first row with a problem. Names are taken without their surrounding spaces. */
export function detailsChange(
  r: ExternalReviewer,
  rows: readonly EnvRow[]
): { ok: true; next: ExternalReviewer; secrets: AgentSecretWrite[]; needsConfirm: boolean } | { ok: false; index: number; problem: DetailsProblem } {
  const env: AgentEnvVar[] = rows.map((x) => (x.secret ? { name: x.name.trim(), secret: true } : { name: x.name.trim(), secret: false, value: x.value }))
  const secrets: AgentSecretWrite[] = []
  let secretProblem: { index: number; problem: DetailsProblem } | null = null
  for (let index = 0; index < rows.length && secretProblem === null; index++) {
    const x = rows[index]
    if (!x.secret) continue
    // Empty: the stored value stays, so only a secret with none stored needs one
    const bad = x.value === '' ? (x.stored ? null : 'empty') : secretValueProblem(x.value)
    if (bad !== null) secretProblem = { index, problem: SECRET_PROBLEM[bad] }
    else if (x.value !== '') secrets.push({ id: r.id, name: x.name.trim(), value: x.value })
  }
  const listProblem = envListProblem(env)
  // The first row with a problem, whichever kind; a list problem first in the same row
  const first = listProblem !== null && (secretProblem === null || listProblem.index <= secretProblem.index) ? listProblem : secretProblem
  if (first !== null) return { ok: false, index: first.index, problem: first.problem }
  const next: ExternalReviewer = { ...r, env }
  return { ok: true, next, secrets, needsConfirm: canonicalOf(r) !== canonicalOf(next) }
}

const PROBLEM_KEY: Readonly<Record<DetailsProblem, MessageKey>> = {
  name: 'agents.details.problem.name',
  reserved: 'agents.details.problem.reserved',
  duplicate: 'agents.details.problem.duplicate',
  'too-many': 'agents.details.problem.tooMany',
  value: 'agents.details.problem.value',
  'secret-empty': 'agents.details.problem.secretEmpty',
  'secret-too-long': 'agents.details.problem.secretTooLong',
  'secret-invalid': 'agents.details.problem.secretInvalid'
}

/** What the dialog says under the row with `problem`. */
export function detailsProblemText(problem: DetailsProblem, t: Translate): string {
  if (problem === 'too-many') return t(PROBLEM_KEY[problem], { max: MAX_ENV_VARS })
  if (problem === 'value') return t(PROBLEM_KEY[problem], { max: MAX_PLAIN_VALUE })
  return t(PROBLEM_KEY[problem])
}
