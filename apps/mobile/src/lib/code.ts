// The colours of a line of code (Mobile M3c design §6): its strings, its remarks, its numbers and the words most languages
// share. One line at a time, since a diff has no more than that: what began above it is not known, and a line that is taken
// wrongly is only coloured wrongly.

export type Ink = 'text' | 'word' | 'name' | 'string' | 'comment' | 'number'

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const WORDS = set(
  'abstract and as async await break case catch class const continue def default defer del delete do elif else enum export extends ' +
    'extern final finally fn for from fun func function global go if impl implements import in instanceof interface internal is let ' +
    'loop match mod module mut namespace new not object of open or override package pass private protected pub public raise readonly ' +
    'return satisfies sealed select self static struct super switch this throw throws trait try type typeof union unless unsafe until ' +
    'use using val var virtual void when where while with yield true false null nil None True False undefined ' +
    'then fi done esac local'
)
const SQL = set('add all alter and as asc begin by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction union unique update using values view when where with')
const DATA = set('true false null yes no on off')
const NONE = set('')
/** What gives the word after it as a name. */
const NAMES = set('class def enum fn fun func function impl interface mod module namespace object struct trait type')

interface Language {
  words: ReadonlySet<string>
  remark: string
  /** What a string is between, where it is not all three: `'` is a lifetime in Rust and an apostrophe in a page. */
  quotes?: string
}
const SLASHES = String.raw`\/\/.*|\/\*.*?(?:\*\/|$)`
const HASH = '#.*'
const languages: [string, Language][] = [
  ['ts tsx mts cts js jsx mjs cjs java kt kts swift go c h cc cpp hpp cxx m mm cs php scala dart gradle groovy proto glsl', { words: WORDS, remark: SLASHES }],
  ['rs', { words: WORDS, remark: SLASHES, quotes: '"' }],
  ['scss less', { words: NONE, remark: SLASHES }],
  ['css', { words: NONE, remark: String.raw`\/\*.*?(?:\*\/|$)` }],
  ['py rb sh bash zsh fish ps1 r pl ex exs dockerfile makefile mk cmake', { words: WORDS, remark: HASH }],
  ['yml yaml toml ini env conf properties gitignore', { words: DATA, remark: HASH }],
  ['json jsonc json5', { words: DATA, remark: SLASHES }],
  ['sql', { words: SQL, remark: '--.*' }],
  ['lua hs elm', { words: WORDS, remark: '--.*' }],
  ['html htm xml svg vue svelte plist', { words: NONE, remark: '<!--.*?(?:-->|$)', quotes: '"' }]
]
const BY_NAME = new Map(languages.flatMap(([names, l]) => names.split(' ').map((n) => [n, l] as const)))
/** What a line is made of, in the order it is looked for: a remark, a string that closes, a number, a word. */
const TOKENS = new Map(
  languages.map(([, l]) => {
    const strings = [...(l.quotes ?? `"'${'`'}`)].map((q) => `${q}(?:\\\\.|[^${q}\\\\])*${q}`).join('|')
    return [l, new RegExp(`(${l.remark})|(${strings})|(\\d(?:[\\w.]*\\w)?)|([\\p{L}_$][\\p{L}\\p{N}_$]*)`, 'gu')]
  })
)

const languageOf = (path: string): Language | undefined => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  return BY_NAME.get(name.slice(name.lastIndexOf('.') + 1))
}

export function inked(line: string, path: string): { text: string; ink: Ink }[] {
  if (line === '') return []
  const language = languageOf(path)
  if (!language) return [{ text: line, ink: 'text' }]
  if (language.remark !== HASH && /^\s*\*(?:[\s/]|$)/.test(line)) return [{ text: line, ink: 'comment' }]
  const parts: { text: string; ink: Ink }[] = []
  const put = (text: string, ink: Ink): void => {
    const last = parts.at(-1)
    if (text === '') return
    if (last?.ink === ink) last.text += text
    else parts.push({ text, ink })
  }
  const tokens = TOKENS.get(language)!
  tokens.lastIndex = 0
  let at = 0
  let before = ''
  for (let m = tokens.exec(line); m; m = tokens.exec(line)) {
    const [all, remark, string, number, word] = m
    // `$#` and `a#b` are none
    if (remark && language.remark === HASH && m.index > 0 && !/\s/.test(line[m.index - 1])) {
      tokens.lastIndex = m.index + 1
      continue
    }
    put(line.slice(at, m.index), 'text')
    at = m.index + all.length
    // `m.default` and `e.type` are names somebody gave
    const known = word !== undefined && line[m.index - 1] !== '.' && language.words.has(language.words === SQL ? word.toLowerCase() : word)
    const named = word !== undefined && language.words === WORDS && NAMES.has(before) && !NAMES.has(word)
    put(all, remark ? 'comment' : string ? 'string' : number ? 'number' : named ? 'name' : known ? 'word' : 'text')
    before = known ? word : ''
  }
  put(line.slice(at), 'text')
  return parts
}
