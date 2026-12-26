// Takes out who a diagnostic file came from (remote logs and diagnosis design §5.5): the login name, the computer's name,
// accounts, e-mail and network addresses. Secrets are out already (core/log/hider.ts). Project and folder names stay,
// and the window that saves the file says so.
import { isIPv4, isIPv6 } from 'node:net'
import path from 'node:path'
import { AFTER_ESCAPE } from '../remote/redact'

export interface ScrubNames {
  home: string
  /** The login name. */
  user: string
  /** What this computer calls itself. */
  computers: readonly string[]
  /** The registered accounts, in the order they are numbered. */
  accounts: readonly { dir: string; label: string }[]
  /** Paths compare without case and with either separator. */
  windows: boolean
}

/** Names that come with the system and say nothing of a person or a computer. */
const COMMON: ReadonlySet<string> = new Set(['root', 'ubuntu', 'admin', 'user', 'debian', 'ec2-user', 'localhost'])
/** What a person may call a computer that says no more than what it is, and is a word of every path. */
const PLAIN: ReadonlySet<string> = new Set(['home', 'work', 'office', 'server', 'host', 'remote', 'laptop', 'desktop', 'pc', 'mac', 'macbook', 'linux', 'windows', 'test', 'dev', 'astera'])
/** A provider's own folder: taken out, it would leave `~/.claude/settings.json` unreadable and tell nothing more. */
const OWN_FOLDERS: readonly string[] = ['.claude', '.codex']

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
/** Where a name or an address may start: after none of `characters`, or after a letter that is an escape's, as a program's
 *  output is written in JSON and a path in an address (`\nlee`, `%2Flee`). */
const after = (characters: string): string => `(?:(?<![${characters}])|${AFTER_ESCAPE}|(?<=%[0-9A-Fa-f]{2}))`
/** `name` where no letter or digit goes on with it: `lee` in `-home-lee-work`, not in `leeway`. */
const word = (name: string): RegExp => new RegExp(`${after('A-Za-z0-9')}${escaped(name)}(?![A-Za-z0-9])`, 'gi')
/** `folder` as a path starts with it. On Windows a separator is either slash, once or as JSON writes it. */
const folder = (dir: string, windows: boolean): RegExp | null => {
  const trimmed = dir.replace(/[\\/]+$/, '')
  if (trimmed.length < 2) return null
  const source = windows ? trimmed.split(/[\\/]+/).map(escaped).join('[\\\\/]+') : escaped(trimmed)
  return new RegExp(`${after('A-Za-z0-9_.-')}${source}(?![\\w-]|\\.\\w)`, windows ? 'gi' : 'g')
}
/** Whether an account's label or folder name, taken out wherever it stands as a word, would take out no ordinary word. */
const tells = (name: string): boolean => name.length >= 3 && (name.length >= 8 || /[\d@.-]/.test(name)) && !COMMON.has(name.toLowerCase())

const EMAIL = /(?<![\w.%+-])(?!git@)[\w.%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g
/** What may be an IPv6 address: a run of its characters with two colons. `isIPv6` decides; a time is not one. */
const V6 = new RegExp(`${after('\\w:.')}(?=[0-9a-f.]*:[0-9a-f.]*:)[0-9a-f:.]{2,45}(?:%\\w{1,16})?(?![\\w:])`, 'gi')
/** Not the kernel of WSL, whose version has four numbers (`5.15.167.4-microsoft-standard-WSL2`). */
const V4 = new RegExp(`${after('\\w.')}\\d{1,3}(?:\\.\\d{1,3}){3}(?!\\w|\\.\\d|-microsoft)`, 'g')

/** The text with each name replaced by what it is: `~`, `<user>`, `<computer>`, `<account 1>`, `<email>`, `<ip>`. */
export function createScrubber(c: ScrubNames): (text: string) => string {
  const steps: Array<[RegExp, string]> = []
  const add = (re: RegExp | null, to: string): void => {
    if (re) steps.push([re, to])
  }
  const paths = c.windows ? path.win32 : path.posix
  const same = (a: string, b: string): boolean => (c.windows ? a.toLowerCase() === b.toLowerCase() : a === b)
  const own = OWN_FOLDERS.map((f) => paths.join(c.home, f))
  const accounts = c.accounts.map((a, i) => ({ ...a, dir: paths.normalize(a.dir), to: `<account ${i + 1}>` }))
  const apart = accounts.filter((a) => !own.some((o) => same(o, a.dir)))
  // The longest path first, so that none is cut by one it begins with; the home folder after what is in it
  for (const a of [...apart].sort((x, y) => y.dir.length - x.dir.length)) add(folder(a.dir, c.windows), a.to)
  add(folder(c.home, c.windows), '~')
  const names = [...accounts.map((a) => ({ name: a.label.trim(), to: a.to })), ...apart.map((a) => ({ name: paths.basename(a.dir), to: a.to }))]
  for (const n of names.filter((x) => tells(x.name)).sort((x, y) => y.name.length - x.name.length)) add(word(n.name), n.to)
  add(EMAIL, '<email>')
  for (const name of [...new Set(c.computers)].filter((n) => n !== '' && !COMMON.has(n.toLowerCase()) && !PLAIN.has(n.toLowerCase())).sort((x, y) => y.length - x.length)) add(word(name), '<computer>')
  if (c.user !== '' && !COMMON.has(c.user.toLowerCase())) add(word(c.user), '<user>')

  return (text) => {
    let out = text
    for (const [re, to] of steps) out = out.replace(re, to)
    out = out.replace(V6, (m) => {
      const address = m.replace(/[.:]$/, (x, at: number) => (isIPv6(m) || at === 0 ? x : ''))
      if (!isIPv6(address) || address === '::' || address === '::1') return m
      return `<ip>${m.slice(address.length)}`
    })
    return out.replace(V4, (m) => (isIPv4(m) && !m.startsWith('127.') && m !== '0.0.0.0' ? '<ip>' : m))
  }
}

/** How many lines are scrubbed before whoever else the process serves gets a turn: a Host's terminals go on meanwhile. */
export const LINES_A_TURN = 2_000

/** The lines through a scrubber, a few thousand at a time. As many come back as went in: no name runs over a line's end. */
export async function scrubLines(lines: readonly string[], scrub: (text: string) => string): Promise<string[]> {
  const out: string[] = []
  for (let i = 0; i < lines.length; i += LINES_A_TURN) {
    out.push(...scrub(lines.slice(i, i + LINES_A_TURN).join('\n')).split('\n'))
    await new Promise<void>((r) => setImmediate(r))
  }
  return out
}
