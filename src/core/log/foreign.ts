// What other programs said into Astera's own log (remote logs and diagnosis design §5.1): an agent's stderr, its last
// words before it ended, a terminal's last screen, the title of what an agent asked for, a shared MCP server's stderr, a
// frame nobody could read. A person reading the log sees them; a diagnostic file leaves them
// out unless it is asked for them, since they can hold code or a conversation. So whoever writes such a line writes it
// here, and what is written here is known again here.

import { UNCHECKED, redactShapes } from '../remote/redact'

/** Read past what is kept, so that no secret is cut in two before it is taken out. Longer than any credential. */
const PAST = 4 * 1024
const hidden = (text: string): string => {
  try {
    return redactShapes(text)
  } catch {
    return UNCHECKED
  }
}
/** The first `max` characters of what somebody wrote, its secrets out before it is cut: the beginning of a secret alone is
 *  known by no rule. */
export const firstWords = (text: string, max: number): string => hidden(text.slice(0, max + PAST)).slice(0, max)
/** The last ones. */
export const lastWords = (text: string, max: number): string => hidden(text.slice(-(max + PAST))).slice(-max)

/** A line for the log that is somebody else's words: `<who> wrote: <text>`, on one line whatever they held. */
export const foreignLine = (who: string, text: string): string => `${who} wrote: ${text.trimEnd().replace(/\r?\n/g, ' ⏎ ')}`

/** The time an entry of a log begins with, as every writer of Astera's logs writes it. A line without one goes on with the
 *  entry before it, and so does one with a time of another form: an agent's own log line, to the second or the microsecond. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /
/** Where the words begin in an entry that is not Astera's own. */
const MARK = ' wrote: '
/** The same in the forms from before `foreignLine`, which a log keeps for as long as it is not rotated away. */
const WORDS_AFTER: readonly RegExp[] = [
  /^proc pid \S+ stderr: /,
  /^acp session \S+: the agent's last words: /,
  /^acp session \S+: permission \S+ /,
  /^gateway: [^:(]{1,80}: /,
  /^desktop helper \S+ wrote a line that is not a message: /,
  /^pty \S+ last screen: (?!\(nothing\)$)/,
  /^(?:\[[^\]]*\])* ?(?:limit choice not found|auto-prompt held|auto-prompt fallback) .*? tail=/,
  /^.*?(?:hook event parse skipped|unknown message|line that is not JSON, ignored|message failed|a malformed session signal was dropped|understanding agent output (?:not json|unusable)|The report said|the Windows sandbox setup of \S+ failed): /
]
/** What stands before somebody else's words in an entry, or null when all of it is Astera's. */
function headOf(entry: string): string | null {
  const mark = entry.indexOf(MARK)
  const heads = WORDS_AFTER.flatMap((re) => re.exec(entry)?.[0] ?? [])
  if (mark >= 0) heads.push(entry.slice(0, mark + MARK.length))
  // The first of them: an old form's words may hold the mark
  return heads.length === 0 ? null : heads.reduce((a, b) => (b.length < a.length ? b : a))
}

/** The lines with the words of other programs replaced by how many characters they were. Who and when stay. */
export function withoutForeign(lines: readonly string[]): string[] {
  const out: string[] = []
  /** The entry being taken out: where its first line is in `out`, what stands before its words, and the words. */
  let open: { at: number; head: string; words: string } | null = null
  const close = (): void => {
    if (open) out[open.at] = `${open.head}[left out: ${open.words.trimEnd().length} characters another program wrote]`
    open = null
  }
  for (const line of lines) {
    const time = TIME.exec(line)?.[0]
    if (time === undefined) {
      if (open) open.words += `\n${line}`
      else out.push(line)
      continue
    }
    close()
    const entry = line.slice(time.length)
    const head = headOf(entry)
    out.push(line)
    if (head !== null) open = { at: out.length - 1, head: time + head, words: entry.slice(head.length) }
  }
  close()
  return out
}
