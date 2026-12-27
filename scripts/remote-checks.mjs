// What docs/remote-checks.md says, and whether it is still so (remote verification design §8). A row of its first table:
//
//   | RW-07 | what must hold | held | W7<br>`src/cli/a.test.ts` "a part of the test's name" |
//
// The last cell names, one a line: scenarios of the checks that run in CI; a test file and a part of a test's name; a file
// that runs as a whole; a job of linux-package.yml; `By hand, <date>: what was seen`; and `Not seen: …` or
// `Not built: …`, which a row that is not simply held must have.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

const STATES = ['held', 'held in part', 'not seen', 'not built']

function itemsOf(id, line) {
  const scenarios = /^[A-Z]\d+[a-z]?(, [A-Z]\d+[a-z]?)*$/.exec(line)
  if (scenarios) return line.split(', ').map((scenario) => ({ scenario }))
  const job = /^job `([\w-]+)`$/.exec(line)
  if (job) return [{ job: job[1] }]
  const test = /^`([^`]+)`(?: "(.+)")?$/.exec(line)
  if (test) return [{ test: test[1], ...(test[2] !== undefined ? { name: test[2] } : {}) }]
  const hand = /^By hand, (\d{4}-\d{2}-\d{2}): (.+)$/.exec(line)
  if (hand) return [{ byHand: hand[1], what: hand[2] }]
  throw new Error(`${id}: "${line}" is not a scenario, a test, a file, a job, a look by hand or what is missing`)
}

export function readChecks(markdown) {
  return markdown
    .split('\n')
    .filter((l) => /^\| RW-\d+ \|/.test(l))
    .map((l) => {
      const [id, want, state, held] = l.split(' | ').map((c) => c.replace(/^\| | \|$/g, '').trim())
      const lines = held.split('<br>').map((x) => x.trim())
      const missing = lines.map((x) => /^Not (?:seen|built): (.+)$/.exec(x)?.[1]).find(Boolean)
      return {
        id,
        want,
        state,
        heldBy: lines.filter((x) => x !== '' && !/^Not (seen|built): /.test(x)).flatMap((x) => itemsOf(id, x)),
        ...(missing !== undefined ? { missing } : {})
      }
    })
}

/** What the rows are read against: this repository's files, and what its checks declare. */
export async function thisRepository(root) {
  const scenarios = new Set()
  for (const f of ['service', 'windows']) for (const id of (await import(`./release-check/${f}.mjs`)).declared) scenarios.add(id)
  for (const id of (await import('./app-check/flow.mjs')).declared('linux')) scenarios.add(id)
  const jobs = new Set(Object.keys(parse(readFileSync(join(root, '.github', 'workflows', 'linux-package.yml'), 'utf8')).jobs))
  return { read: (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null), scenarios, jobs }
}

export function problemsWith(rows, { read, scenarios, jobs }) {
  const out = []
  const ids = Array.from({ length: 48 }, (_, i) => `RW-${String(i + 1).padStart(2, '0')}`)
  if (rows.map((r) => r.id).join() !== ids.join()) out.push('the rows are not RW-01 to RW-48, once each and in order')
  for (const r of rows) {
    if (!STATES.includes(r.state)) out.push(`${r.id}: "${r.state}" is no state`)
    else if (r.state !== 'held' && r.missing === undefined) out.push(`${r.id}: "${r.state}" does not say what is missing`)
    else if (r.state.startsWith('held') && r.heldBy.length === 0) out.push(`${r.id}: it is said to be ${r.state}, and by nothing`)
    for (const h of r.heldBy) {
      if (h.scenario && !scenarios.has(h.scenario)) out.push(`${r.id}: no check declares a scenario ${h.scenario}`)
      if (h.job && !jobs.has(h.job)) out.push(`${r.id}: linux-package.yml has no job ${h.job}`)
      if (h.test) {
        const text = read(h.test)
        if (text === null) out.push(`${r.id}: there is no ${h.test}`)
        else if (h.name !== undefined && !text.includes(h.name)) out.push(`${r.id}: ${h.test} has no test "${h.name}"`)
      }
    }
  }
  return out
}
