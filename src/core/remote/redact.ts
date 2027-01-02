// What every remote-related log line passes through (remote runtime design §4.7): the Gateway's stderr on its way
// to gateway.log, and the Host's own remote lines. It removes the shapes a secret travels in, so a line that echoes
// a frame or an argument by mistake still writes nothing usable. It is a backstop, not a licence: code still never
// logs a token on purpose.

/** Just after a letter that belongs to no word: an escaped line end's (`\n`, as JSON writes a program's output), or the one a
 *  colour ends with. The source of a lookbehind, bounded so that a long run of near misses stays linear. */
export const AFTER_ESCAPE = String.raw`(?<=\\[nrt]|(?:\u001b|\\u001b|\\x1b)\[[0-9;]{0,16}m)`
/** The beginnings of the credentials known by their shape, each with the characters it goes on with. */
const SHAPES: ReadonlyArray<[start: string, rest: string]> = [
  ['sk-', '[A-Za-z0-9_-]{20,}'],
  ['gh[pousr]_', '[A-Za-z0-9]{20,}'],
  ['github_pat_', '[A-Za-z0-9_]{20,}'],
  ['glpat-', '[A-Za-z0-9_-]{20,}'],
  ['xox[a-z]-', '[A-Za-z0-9-]{10,}'],
  ['xapp-', '[A-Za-z0-9-]{10,}'],
  ['npm_', '[A-Za-z0-9]{36,}'],
  ['hf_', '[A-Za-z0-9]{30,}'],
  ['AIza', '[A-Za-z0-9_-]{35,}'],
  ['eyJ', '[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*)?']
]
/** Where a credential may start: not inside a run of its own characters. */
const START = `(?:(?<![A-Za-z0-9_-])|${AFTER_ESCAPE})`

const RULES: Array<[RegExp, string]> = [
  // JSON fields: "token", "tokenHash", "code" (pairing codes), and a phone's "offer" and "digits", whatever their value.
  [/("(?:token|tokenHash|code|offer|digits)"\s*:\s*)"[^"]*"/g, '$1"[redacted]"'],
  // The same fields as Node's inspect prints them (an Error or an object on stderr): bare keys, values in '.
  [/(\b(?:token|tokenHash|code|offer|digits)\s*:\s*)'[^']*'/g, "$1'[redacted]'"],
  // Command-line arguments: --token x, --token=x, --code x, --code=x.
  [/(--(?:token|code)(?:=|\s+))\S+/g, '$1[redacted]'],
  // The pairing string carries the code.
  [/astera-pair:v1:\S+/g, 'astera-pair:[redacted]'],
  // So does the text of a phone's QR code.
  [/astera-phone:v1:\S+/g, 'astera-phone:[redacted]'],
  // A 43-character base64url run (a 32-byte token) after the word "token".
  [/(token\W{1,3})[A-Za-z0-9_-]{43}\b/gi, '$1[redacted]'],
  // Credentials known by their shape alone (remote logs and diagnosis design §5.2). Each starts only where a run of its
  // own characters starts, so a long run is walked once: megabytes of near misses stay linear.
  [new RegExp(`${START}(?:${SHAPES.map(([start, rest]) => start + rest).join('|')})`, 'g'), '[redacted]'],
  [new RegExp(`(?:(?<![A-Za-z0-9])|${AFTER_ESCAPE})(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`, 'g'), '[redacted]'],
  // The user and password in front of an address's host
  [/(?<=:\/\/)[^\s/@:"']{1,256}:[^\s/@"']{1,512}@/g, '[redacted]@']
]

// The secret values this process handed to a child (a registered agent's environment): taken out of every line first.
// Module state, the most recent distinct values only; the terms are rebuilt only after the set changes.
const REMEMBER_MAX = 512
const remembered = new Set<string>()
let rememberedCache: string[] | null = null

function rememberedTerms(): string[] {
  return (rememberedCache ??= redactionTerms(remembered))
}

/** Remembers values so `redactSecrets` removes them (raw and as JSON writes them) from every line. Values shorter than
 *  `REDACT_MIN` are ignored; beyond 512 the oldest go. */
export function rememberSecretValues(values: Iterable<string>): void {
  let changed = false
  for (const v of values) {
    if (v.length < REDACT_MIN) continue
    if (remembered.has(v)) remembered.delete(v)
    remembered.add(v)
    changed = true
  }
  if (!changed) return
  while (remembered.size > REMEMBER_MAX) remembered.delete(remembered.values().next().value as string)
  rememberedCache = null
}

export function redactSecrets(line: string): string {
  let out = remembered.size ? redactTerms(line, rememberedTerms()) : line
  for (const [re, to] of RULES) out = out.replace(re, to)
  return out
}

/** A secret shorter than this is too common a run of text to take out of a log line (docs/cli.md says so). */
export const REDACT_MIN = 4
/** A line of a secret of many lines shorter than this is too common to take out on its own. */
const REDACT_LINE_MIN = 8

/** What is left of a credential whose end is not there yet: its beginning at the end of a text. */
const CUT_SHAPE = new RegExp(`${START}(?:${[...SHAPES.map(([start]) => start), 'AKIA', 'ASIA'].join('|')})[A-Za-z0-9_.-]*$`)
/** The text without a credential that had only begun at its end. For a text that goes on: `sk-learn` ends a whole line. */
export const redactCutShape = (s: string): string => s.replace(CUT_SHAPE, '[redacted]')

/** What a log hides for a set of secret values, a plugin's (2c final review I4, M15) or the shared extensions' (Agent
 *  Control Plane release 1 design §4.9): each value; each line of a value of many lines, since a log is written a line
 *  at a time; and each value as JSON writes it, for a plugin that prints its settings. Longest first, so a secret that
 *  holds a shorter one is hidden whole. */
export function redactionTerms(values: Iterable<string>): string[] {
  const terms = new Set<string>()
  for (const v of values) {
    if (v.length < REDACT_MIN) continue
    terms.add(v)
    if (/[\r\n]/.test(v))
      for (const l of v.split(/\r\n|\r|\n/)) if (l.trim().length >= REDACT_LINE_MIN) terms.add(l.trim())
    const json = JSON.stringify(v).slice(1, -1)
    if (json !== v) terms.add(json)
  }
  return [...terms].sort((a, b) => b.length - a.length)
}

/** The line with every term (from `redactionTerms`, longest first) replaced by `[redacted]`. */
export function redactTerms(line: string, terms: readonly string[]): string {
  let out = line
  for (const t of terms) out = out.split(t).join('[redacted]')
  return out
}

/** What replaces a text whose redaction failed: never the text itself. */
export const UNCHECKED = '[redacted: the text could not be checked for secrets]'

/** The keys whose value is a secret, quoted as JSON writes them or bare as a header, an argument or a query writes them,
 *  also at the end of a longer name (`GEMINI_API_KEY`, `x-api-key`, `client_secret`). */
const SECRET_KEYS = 'api[-_]?key|password|secret|secret[-_]?access[-_]?key|access[-_]?token|refresh[-_]?token'
/** A JSON name that is a secret key, alone or after words each ended by `_` or `-`. Tested on the name alone, so the
 *  pattern that finds names needs no repeated group: a repeated group over a long name overflows V8's regexp stack. */
const SECRET_NAME = new RegExp(`(?:^|[_-])(?:${SECRET_KEYS}|authorization)$|[_-]token$`, 'i')
/** The camel-case form of the same names (`clientSecret`, `dbPassword`, `myApiKey`, `authToken`), after a lower-case letter or a digit so
 *  that `Secretary` or a name that is only `Secret` is not one. Case-sensitive: `secretary` and `passwordHint` stay. */
const SECRET_NAME_CAMEL = /[a-z0-9](?:Api[-_]?Key|Password|Secret|Token|Authorization)$/
/** A JSON name, the colon and the quote that opens its string value; the value itself is scanned, not matched. */
const JSON_STRING_FIELD = /"([A-Za-z0-9_-]*)"\s*:\s*"/g

/** The journal's rules beyond redactSecrets (S5 Ruling) that a regular expression does: bearer credentials and bare secret
 *  keys. A tool result can be megabytes, so no pattern repeats a group: each is a plain character-class loop, linear in
 *  time and stack (shared.test.ts runs them on 8 MiB). JSON values are redactJsonValues's. */
const AGENT_RULES: Array<[RegExp, string]> = [
  // A bearer credential: `Bearer <token>`, and `authorization: bearer <token>` in any case
  [/(\bBearer\s+)[A-Za-z0-9\-._~+/]+=*/g, '$1[redacted]'],
  [/(\bauthorization\s*[:=]\s*(?:basic|bearer|digest|token|negotiate|apikey|aws4-hmac-sha256)\s+)(?!\[redacted\])[^\s"',;]+/gi, '$1[redacted]'],
  // With no scheme in front of it, what is long enough to be one: `authorization: required` is a sentence
  [/(\bauthorization\s*[:=]\s*)[A-Za-z0-9\-._~+/=]{16,}/gi, '$1[redacted]'],
  // A bare key: `password=x`, `api_key: x`, `secret: 'x'`, `GEMINI_API_KEY=x`. A key starts after anything but a letter or a
  // digit, so a prefix ended by `_` or `-` stays in front of it untouched
  [new RegExp(`((?<![A-Za-z0-9])(?:${SECRET_KEYS})\\s*[:=]\\s*)(?!\\[redacted\\])(?:'[^']*'|[^\\s"',;&}]+)`, 'gi'), '$1[redacted]'],
  // A name that ends in `_token` or `-token` (`GITLAB_TOKEN=x`, `PRIVATE-TOKEN: x`), but not one that is given what a call
  // answers: `next_token = readToken(input)` is code
  [/((?<=[_-])token\s*[:=]\s*)(?![A-Za-z_$][\w$.]{0,64}\()(?:'[^']{8,}'|[A-Za-z0-9._~+/=-]{8,})/gi, '$1[redacted]'],
  // The same after a lower-case letter or a digit, camel case: `clientSecret=x`, `dbPassword: x`. `Secretary=x` is not one,
  // since the key must be followed by the separator
  [/((?<=[a-z0-9])(?:Secret|Password|ApiKey|AccessToken|RefreshToken)\s*[:=]\s*)(?!\[redacted\])(?:'[^']*'|[^\s"',;&}]+)/g, '$1[redacted]']
]

/** The index of the quote that closes the JSON string whose content starts at `i`, or -1 when the text ends first. A
 *  scan, one step per character or escape: an escape-heavy value costs no regexp recursion. */
function closingQuote(s: string, i: number): number {
  while (i < s.length) {
    const c = s.charCodeAt(i)
    if (c === 0x22) return i
    i += c === 0x5c ? 2 : 1
  }
  return -1
}

/** Every JSON string value whose name is a secret key, replaced by `[redacted]`: to its closing quote, or to the end of
 *  the text when it was cut before one. */
function redactJsonValues(s: string): string {
  const field = new RegExp(JSON_STRING_FIELD)
  let out = ''
  let from = 0
  for (let m = field.exec(s); m !== null; m = field.exec(s)) {
    const content = m.index + m[0].length
    const close = closingQuote(s, content)
    const end = close === -1 ? s.length : close + 1
    if (SECRET_NAME.test(m[1]) || SECRET_NAME_CAMEL.test(m[1])) {
      out += `${s.slice(from, content)}[redacted]${close === -1 ? '' : '"'}`
      from = end
    }
    // Past the value either way: nothing inside a string is a name
    field.lastIndex = end
  }
  return from === 0 ? s : out + s.slice(from)
}

/** A redaction marker with a token run glued to it: what a merge of message chunks leaves when the chunk with the start of
 *  a credential was redacted alone (`Bearer [redacted]`) and the next brought the rest (`ciOiJIUz…`), which no rule above
 *  matches any more since `[` is outside their character classes. The run is taken into the marker. */
const GLUED_TOKEN = /\[redacted\][A-Za-z0-9\-._~+/]+=*/g

/** `s` with every secret shape Astera knows hidden: `redactSecrets`, bearer credentials, values beside a secret's name,
 *  JSON strings under one. What an agent's words pass (acp/shared.ts `redactAgentText`) and what a log line passes on its
 *  way to a person (log/hider.ts). It may throw on input nobody foresaw; the caller then shows none of the text. */
export function redactShapes(s: string): string {
  let out = redactSecrets(s)
  for (const [re, to] of AGENT_RULES) out = out.replace(re, to)
  return redactJsonValues(out).replace(GLUED_TOKEN, '[redacted]')
}

// ---- a text that goes on: where a secret may have begun that has not ended ----

/** How far back from a text's end an unfinished secret is looked for. A longer one is no longer waited for. */
const UNFINISHED_MAX = 4096
/** Fewer characters than this of a remembered value are any word's: `Zx9` alone says nothing. */
const BEGUN_MIN = REDACT_MIN
/** This many are a value that was cut off, when nothing follows them. */
const CUT_OFF_MIN = 8
/** What a rule above reads in front of a value, as [pattern, flags]: the rules' own keys. */
const KEYS: ReadonlyArray<[string, string]> = [
  [`(?<![A-Za-z0-9])(?:${SECRET_KEYS})\\s*[:=]\\s*`, 'i'],
  ['(?<=[_-])token\\s*[:=]\\s*', 'i'],
  ['(?<=[a-z0-9])(?:Secret|Password|ApiKey|AccessToken|RefreshToken)\\s*[:=]\\s*', '']
]
const INSPECT_KEY = '\\b(?:token|tokenHash|code|offer|digits)\\s*:\\s*'
/** A value in `'` with no closing one. */
const OPEN_QUOTED = [...KEYS, [INSPECT_KEY, ''] as const].map(([key, flags]) => new RegExp(`(${key})'[^']*$`, flags))
/** The other values that reach the text's end, so that what follows may still be theirs. Group 1 is what is in front. */
const OPEN_BARE = [
  ...KEYS.map(([key, flags]) => new RegExp(`(${key})[^\\s"',;&}]+$`, flags)),
  /(--(?:token|code)(?:=|\s+))\S+$/,
  /()astera-(?:pair|phone):v1:\S*$/,
  /(token\W{1,3})[A-Za-z0-9_-]{8,}$/i,
  /(\bBearer\s+)\S+$/,
  /(\bauthorization\s*[:=]\s*)(?:[a-z0-9-]+\s+)?[^\s"',;]*$/i,
  /(:\/\/)[^\s/@:"']{1,256}:[^\s/@"']{0,512}$/,
  new RegExp(`()${CUT_SHAPE.source}`)
]
/** A credential's beginning at a text's end that no word is: letters of both cases and a digit after it, or an AWS key's. */
const CUT_OFF_SHAPE = new RegExp(
  `${START}(?:(?:${SHAPES.map(([start]) => start).join('|')})(?=[A-Za-z0-9_.-]*[a-z])(?=[A-Za-z0-9_.-]*[A-Z])(?=[A-Za-z0-9_.-]*[0-9])[A-Za-z0-9_.-]{${CUT_OFF_MIN},}|(?:AKIA|ASIA)[A-Z0-9]{4,})$`
)

/** Where a remembered value begins that `s` ends inside of, with at least `min` characters of it there; else the end. */
function rememberedBegunAt(s: string, min: number): number {
  let at = s.length
  for (const term of remembered.size ? rememberedTerms() : []) {
    if (term.length <= min) continue
    const head = term.slice(0, min)
    for (let i = s.indexOf(head, Math.max(0, s.length - term.length + 1)); i !== -1 && i < at; i = s.indexOf(head, i + 1)) if (term.startsWith(s.slice(i))) at = i
  }
  return at
}

/** Where the value of a JSON secret begins that `s` ends inside of; else the end. */
function jsonValueOpenAt(s: string): number {
  const field = new RegExp(JSON_STRING_FIELD)
  for (let m = field.exec(s); m !== null; m = field.exec(s)) {
    const content = m.index + m[0].length
    const close = closingQuote(s, content)
    if (close === -1) return SECRET_NAME.test(m[1]) || SECRET_NAME_CAMEL.test(m[1]) || /^(?:token|tokenHash|code|offer|digits)$/.test(m[1]) ? content : s.length
    field.lastIndex = close + 1
  }
  return s.length
}

/** Where a secret may begin that has not ended at the end of `s`, or `s.length`: what is in front of it reads the same
 *  whatever follows, what is after it does not yet. For a text that arrives in pieces: a piece written up to here never
 *  holds the first half of a secret whose second half is in the next one. */
export function unfinishedSecretAt(s: string): number {
  const from = Math.max(0, s.length - UNFINISHED_MAX)
  const end = s.slice(from)
  let at = Math.min(rememberedBegunAt(s, BEGUN_MIN), from + jsonValueOpenAt(end))
  for (const re of [...OPEN_QUOTED, ...OPEN_BARE]) {
    const m = re.exec(end)
    if (m !== null) at = Math.min(at, from + m.index + m[1].length)
  }
  return at
}

/** The text without a secret it ends inside of, for one that will not go on (a turn stopped, an agent that died). Only
 *  what no word is: `use sk-learn` stays. */
export function redactCutOff(s: string): string {
  const from = Math.max(0, s.length - UNFINISHED_MAX)
  const begun = rememberedBegunAt(s, CUT_OFF_MIN)
  if (begun < s.length) return `${s.slice(0, begun)}[redacted]`
  let end = s.slice(from)
  for (const re of OPEN_QUOTED) end = end.replace(re, '$1[redacted]')
  return s.slice(0, from) + end.replace(CUT_OFF_SHAPE, '[redacted]')
}
