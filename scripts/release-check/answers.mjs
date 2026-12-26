// Reading what `astera` answers, for the release checks: each reader throws a sentence that says what was asked and what
// came, since that sentence is all a failed CI run leaves.

const envelope = (ran, what) => {
  const line = ran.stdout.trim().split('\n').at(-1) ?? ''
  try {
    const e = JSON.parse(line)
    if (typeof e?.ok === 'boolean') return e
  } catch {
    // said below
  }
  throw new Error(`${what}: no answer (exit ${ran.code}): ${ran.stdout.slice(-600)}${ran.stderr.slice(-600)}`)
}

/** The data of an answer that went well. */
export function dataOf(ran, what) {
  const e = envelope(ran, what)
  if (!e.ok) throw new Error(`${what}: ${e.error?.code}: ${e.error?.message}`)
  return e.data
}

/** The error of an answer that had to be a refusal, with the exit code it came with. */
export function errorOf(ran, what) {
  const e = envelope(ran, what)
  if (e.ok) throw new Error(`${what} was let through`)
  return { ...e.error, exit: ran.code }
}

/** Looks until a look has a value. `look` answers `{ value }` or `{ seen }`, what there was instead. */
export async function until(look, { what, ms, every = 500, sleep = (t) => new Promise((r) => setTimeout(r, t)), now = Date.now }) {
  const end = now() + ms
  let seen = 'nothing'
  for (;;) {
    try {
      const l = await look()
      if ('value' in l) return l.value
      seen = typeof l.seen === 'string' ? l.seen : JSON.stringify(l.seen)
    } catch (e) {
      seen = e.message
    }
    if (now() >= end) throw new Error(`${what} did not come within ${ms / 1000} s; last seen: ${seen}`)
    await sleep(every)
  }
}

const brief = (v) => {
  const s = JSON.stringify(v) ?? 'undefined'
  return s.length > 120 ? `${s.slice(0, 120)}…` : s
}

/** What `after` no longer says as `before` did, one line a place. Keys that are new are let through: a newer version may
 *  say more. A longer or shorter list is not: that is a record more or less. */
export function differences(before, after, { ignore }, at = '') {
  if (Array.isArray(before) && Array.isArray(after)) {
    if (after.length > before.length) return [`${at || 'the list'}: ${before.length} became ${after.length} long`]
    return before.flatMap((v, i) => (i < after.length ? differences(v, after[i], { ignore }, `${at}${at && '.'}${i}`) : [`${at}${at && '.'}${i}: ${brief(v)} is gone`]))
  }
  if (before !== null && typeof before === 'object' && after !== null && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after))
    return Object.keys(before)
      .filter((k) => !ignore.test(k))
      .flatMap((k) => (k in after ? differences(before[k], after[k], { ignore }, `${at}${at && '.'}${k}`) : [`${at}${at && '.'}${k}: ${brief(before[k])} is gone`]))
  return Object.is(before, after) ? [] : [`${at || 'the value'}: ${brief(before)} became ${brief(after)}`]
}
