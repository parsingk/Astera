// Plays the release checks' scenarios (release checks design §5.3). A scenario that did not run counts as failed: the
// list a script declares is held against what ran, so nothing passes by being left out.
import { appendFileSync } from 'node:fs'

const seconds = (ms) => `${Math.round(ms / 1000)} s`

/** How long each part may take. A scenario's own waits end sooner and say more; this is for one that hangs, which would
 *  otherwise hold the runner until GitHub ends the job, with no word of what hung. */
const LIMITS = { open: 15 * 60_000, scenario: 10 * 60_000, after: 3 * 60_000 }
const within = (ms, work) => {
  let timer
  const late = new Promise((_, reject) => void (timer = setTimeout(() => reject(new Error(`it did not end within ${ms / 1000} s`)), ms)))
  return Promise.race([Promise.resolve().then(work), late]).finally(() => clearTimeout(timer))
}

/** `groups` are machines: `open` makes one, its scenarios run in order on it, `dump` is called once when one failed, and
 *  `close` always. Answers the exit code. */
export async function runScenarios({ title, declared, groups, log = console.log, summary, limits = LIMITS }) {
  const rows = []
  const say = (id, name, result, detail = '') => {
    rows.push({ id, name, result, detail })
    log(`${name ? `${id} ${name}` : id}: ${result}${detail && (result === 'ok' ? ` (${detail})` : `: ${detail}`)}`)
  }
  for (const g of groups) {
    let ctx
    let stopped = null
    log(`--- ${title}: ${g.name}`)
    try {
      ctx = await within(limits.open, () => g.open())
    } catch (e) {
      stopped = `the machine did not come up: ${e.message}`
    }
    for (const s of g.scenarios) {
      if (stopped !== null) {
        say(s.id, s.name, 'NOT RUN', stopped)
        continue
      }
      const at = Date.now()
      try {
        await within(limits.scenario, () => s.run(ctx))
        say(s.id, s.name, 'ok', seconds(Date.now() - at))
      } catch (e) {
        say(s.id, s.name, 'FAILED', e.message)
        stopped = `${s.id} failed`
        await within(limits.after, () => g.dump?.(ctx)).catch((d) => log(`the logs could not be read: ${d.message}`))
      }
    }
    await within(limits.after, () => g.close?.(ctx)).catch((e) => log(`${g.name} was not cleaned up: ${e.message}`))
  }
  const ran = new Set(rows.map((r) => r.id))
  for (const id of declared) if (!ran.has(id)) say(id, '', 'NOT RUN', 'no machine has it')
  for (const r of [...rows]) if (!declared.includes(r.id)) say(r.id, r.name, 'not declared')
  const good = rows.filter((r) => r.result === 'ok').length
  const code = rows.every((r) => r.result === 'ok') && good === declared.length ? 0 : 1
  log(`--- ${title}: ${good} of ${declared.length} ok`)
  if (summary)
    appendFileSync(
      summary,
      `### ${title}\n\n| | Scenario | Result |\n|---|---|---|\n${rows.map((r) => `| ${r.id} | ${r.name} | ${r.result} ${r.detail.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 300)} |`).join('\n')}\n\n`
    )
  return code
}
