// What other programs said into Astera's own log (remote logs and diagnosis design §5.1): an agent's stderr, its last
// words before it ended, a shared MCP server's stderr. A person reading the log sees them; a diagnostic file leaves them
// out unless it is asked for them, since they can hold code or a conversation. So whoever writes such a line writes it
// here, and what is written here is known again here.

/** A line for the log that is somebody else's words: `<who> wrote: <text>`, on one line whatever they held. */
export const foreignLine = (who: string, text: string): string => `${who} wrote: ${text.trimEnd().replace(/\r?\n/g, ' ⏎ ')}`

/** The time an entry of a log begins with. A line without one goes on with the entry before it. */
const TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /
/** Where the words begin in an entry that is not Astera's own. The later ones are the forms from before `foreignLine`,
 *  which a log keeps for as long as it is not rotated away. */
const WORDS_AFTER: readonly RegExp[] = [
  /^(?:proc pid|acp session|gateway:|desktop helper) .*? wrote: /,
  /^proc pid \S+ stderr: /,
  /^acp session \S+: the agent's last words: /,
  /^gateway: [^:(]{1,80}: /,
  /^desktop helper \S+ wrote a line that is not a message: /
]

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
    const head = WORDS_AFTER.map((re) => re.exec(entry)?.[0]).find((h) => h !== undefined)
    out.push(line)
    if (head !== undefined) open = { at: out.length - 1, head: time + head, words: entry.slice(head.length) }
  }
  close()
  return out
}
