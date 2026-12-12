/** One command a `/` list offers, as its row draws it. */
export interface SlashRow {
  /** What goes on the line, without the leading slash. */
  name: string
  description: string
}

/** The most rows one `/` list shows. */
export const SLASH_ROWS_MAX = 50

/** Which of `rows` the text typed so far is asking for, or null when the list does not belong.
 *
 *  `composerText` is the whole composer, and the list only belongs on a line that *starts* a command: a `/` further in
 *  is a path or a date. Once a space has been typed the name is settled and the person is writing arguments, so the
 *  list goes away rather than hovering over what they are typing.
 *
 *  A name that *starts* with what was typed comes first, then one that merely contains it (case ignored): the row Enter
 *  takes is the first row, so the order decides what pressing return gives. Ties keep the caller's own order. */
export function filterSlashRows(rows: readonly SlashRow[], composerText: string): SlashRow[] | null {
  if (!composerText.startsWith('/')) return null
  const typed = composerText.slice(1)
  if (/\s/.test(typed)) return null
  const needle = typed.toLowerCase()
  const starts: SlashRow[] = []
  const contains: SlashRow[] = []
  for (const row of rows) {
    const name = row.name.toLowerCase()
    if (name.startsWith(needle)) starts.push(row)
    else if (name.includes(needle)) contains.push(row)
  }
  return [...starts, ...contains].slice(0, SLASH_ROWS_MAX)
}
