// Claude Code 2.1.358 writes into a conversation which account began it, and when another account resumes it, asks
// before going on: "This session belongs to another account", with Exit Claude Code, Change login and Copy to <account>
// and continue, and after the copy, "Copy this session to <account>?", with Continue and Go Back, which says that the
// history and the files Claude read are shared with that account (and that its organization's admins may read them).
// Astera moves a conversation to another account itself, on a roll and on a person's resume, so it answers both with the
// copy and says nothing of its own about what is shared (the user's rulings of 2026-12-29). Claude then goes on in a
// conversation of its own, with a new id, and leaves the first be.
import type { Terminal as HeadlessTerminal } from '@xterm/headless'

/** How long after the start the question is still answered: a trust question comes before it, and a person may be the one
 *  answering that. */
export const OWNER_ANSWER_MS = 10 * 60_000
const KEY_DELAY_MS = 400 // as the trust question's Enter: a key typed while the screen is being drawn can be lost

const DOWN = '\x1b[B'
const UP = '\x1b[A'
const ENTER = '\r'

/** The choice the cursor is on: the first question's three, and the second's two. */
type Place = 'exit' | 'login' | 'copy' | 'back' | 'continue'
const KEY: Record<Place, string> = { exit: DOWN, login: DOWN, copy: ENTER, back: UP, continue: ENTER }
const CHOICES: { place: Place; label: RegExp }[] = [
  { place: 'exit', label: /^exit claude code$/i },
  { place: 'login', label: /^change login$/i },
  { place: 'copy', label: /^copy to \S/i }, // the account after it, and the row may go on in the next
  { place: 'continue', label: /^continue$/i },
  { place: 'back', label: /^go back$/i }
]
const CURSOR_RE = /^\s*[❯>]\s+(?:\d+[.)]\s*)?(\S.*)$/
const FOOTER_RE = /^\s*enter to confirm\b.*\besc to (?:exit|cancel)\s*$/i
const OWNER_TITLE_RE = /thissessionbelongstoanotheraccount/i
const COPY_TITLE_RE = /copythissessionto\S+?\?/i

/** Where the cursor is in one of the two questions, or null when the screen shows neither. Its footer must be the last
 *  thing on the screen: in a conversation that merely quotes the question, the prompt comes after it. */
export function ownerPlace(rows: readonly string[]): Place | null {
  let end = rows.length - 1
  while (end >= 0 && rows[end].trim() === '') end--
  if (end < 0 || !FOOTER_RE.test(rows[end])) return null
  const above = rows.slice(0, end)
  const on = above.flatMap((r) => {
    const label = CURSOR_RE.exec(r)?.[1].trim()
    return CHOICES.filter((c) => label !== undefined && c.label.test(label)).map((c) => c.place)
  })
  if (on.length !== 1) return null // none, or one drawn and the last not wiped yet
  const second = on[0] === 'back' || on[0] === 'continue'
  return (second ? COPY_TITLE_RE : OWNER_TITLE_RE).test(above.join('').replace(/\s+/g, '')) ? on[0] : null
}

/** The terminal, loaded on the first need. A default export is what the CommonJS build gives an import. */
const loadTerminal = async (): Promise<typeof HeadlessTerminal> => {
  const m: typeof import('@xterm/headless') & { default?: typeof import('@xterm/headless') } = await import('@xterm/headless')
  return (m.default ?? m).Terminal
}

/** Answers the two questions in one resumed Claude session. It reads the screen, not the output: Claude writes only the
 *  cells that changed, so a word of the second question can come without the letters the first left in place. One key for
 *  each choice the cursor is seen on, and Enter only on the copy and on Continue: the choices it starts on end the
 *  session and go back, so no key is typed on a count. A screen it does not know gets no key, and stays for a person. */
export class OwnerAnswer {
  /** Settles once the terminal is there (or could not be loaded). */
  readonly ready: Promise<void>
  private term: HeadlessTerminal | null = null
  /** What came before the terminal was loaded, in order. */
  private early: ((t: HeadlessTerminal) => void)[] = []
  private last: Place | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private asking = false
  /** The copy was chosen here, so its confirmation is this one's to answer. */
  private chose = false
  private confirmed = false
  private over = false
  private readonly until = Date.now() + OWNER_ANSWER_MS

  constructor(
    private readonly d: {
      cols: number
      rows: number
      write: (keys: string) => void
      /** One of the questions came up, or both are gone. */
      asked: (on: boolean) => void
      log: (line: string) => void
    }
  ) {
    this.ready = loadTerminal().then(
      (Terminal) => {
        if (this.over) return
        const t = new Terminal({ cols: d.cols, rows: d.rows, scrollback: 0, allowProposedApi: true })
        this.term = t
        for (const f of this.early.splice(0)) f(t)
      },
      (err) => {
        d.log(`whose conversation it is cannot be answered, the terminal did not load: ${String(err)}`)
        this.stop()
      }
    )
  }

  push(data: string): void {
    if (this.over) return
    if (Date.now() >= this.until) return this.stop()
    this.queue((t) => t.write(data, () => this.look()))
  }

  /** The terminal's new size, at its place in the output. */
  resize(cols: number, rows: number): void {
    if (this.over) return
    this.queue((t) =>
      t.write('', () => {
        if (!this.over) t.resize(Math.max(1, cols), Math.max(1, rows))
      })
    )
  }

  stop(): void {
    this.over = true
    this.early = []
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.term?.dispose()
    this.term = null
  }

  private queue(f: (t: HeadlessTerminal) => void): void {
    if (this.term) f(this.term)
    else this.early.push(f)
  }

  private place(): Place | null {
    const t = this.term
    if (!t) return null
    const b = t.buffer.active
    return ownerPlace(Array.from({ length: t.rows }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? ''))
  }

  /** The screen changed: a key for the choice the cursor is on now, or the questions' end, once it has stood a moment. */
  private look(): void {
    if (this.over) return
    const at = this.place()
    if (at === this.last || (at === null && !this.asking)) return
    if (at !== null && !this.asking) {
      this.asking = true
      this.d.log('the conversation is of another account: copying it to this one, as asked for')
      this.d.asked(true)
    }
    this.last = at
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.place() !== at) return this.look()
      if (at === null) return this.gone()
      const second = at === 'back' || at === 'continue'
      if (second !== this.chose) return // the copy is a person's own, or the first question again: theirs to answer
      this.d.write(KEY[at])
      if (at === 'copy') this.chose = true
      if (at === 'continue') this.confirmed = true
    }, KEY_DELAY_MS)
  }

  private gone(): void {
    this.asking = false
    this.d.asked(false)
    if (this.confirmed) this.stop()
  }
}
