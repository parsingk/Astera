// What an agent wrote, as what the app draws (Mobile M3a design §6). It is text from outside: HTML is shown as text, a picture
// is a link, and a link is one only where it goes to the web or names a video or an image of the computer.
import type { Nodes, PhrasingContent, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

export type Inline =
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; of: Inline[] }
  | { kind: 'link'; to: string; of: Inline[] }
  /** A video or an image, by the name it was given: whether there is one, the computer says. */
  | { kind: 'file'; to: string; of: Inline[] }
  | { kind: 'break' }
export interface Item {
  /** Of a list of things to do. */
  done?: boolean
  of: Block[]
}
export type Block =
  | { kind: 'text'; of: Inline[] }
  | { kind: 'heading'; depth: number; of: Inline[] }
  | { kind: 'list'; start: number | null; items: Item[] }
  | { kind: 'quote'; of: Block[] }
  /** `left`: how many lines of it are not here. */
  | { kind: 'code'; text: string; left: number }
  | { kind: 'table'; align: ('left' | 'right' | 'center' | null)[]; rows: Inline[][][] }
  | { kind: 'rule' }

/** Of one block of code. */
export const LINES_MAX = 400
/** What is longer is not read as Markdown: on a phone that takes a tenth of a second for each 7,000 letters (measured). */
export const TEXT_MAX = 20_000
/** Lists and quotes inside one another, and marks inside marks. */
const DEEP = 8

const WEB = /^https?:\/\//i

/** Those of core/files/media.ts. */
const EXT = 'mp4|mov|webm|m4v|png|jpe?g|webp|gif|avif|bmp|ico'
const WHOLE = new RegExp(`^(?![\\\\/]{2})(?:[a-z]:(?=[\\\\/]))?[^:*?<>|"'\`\\n]*[^:*?<>|"'\`\\n\\\\/]\\.(?:${EXT})$`, 'i')
/** One in a folder, at the start of a word, which may go on: in Korean what follows a name is written to it. */
const HEAD = new RegExp(`^(?![\\\\/]{2})(?:[a-z]:(?=[\\\\/]))?[^:]*[\\\\/][^:\\\\/]+?\\.(?:${EXT})(?![\\w\\\\/]|\\.\\w)`, 'i')
const WORD = /[^\s"'`<>|*?;,()[\]{}]+/g
const NAME_MAX = 1_024

/** What an address that is not of the web names. */
function fileOf(url: string): string | null {
  const bare = url.replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, '')
  let name = bare
  try {
    name = decodeURI(bare)
  } catch {
    // As it is
  }
  return name.length <= NAME_MAX && WHOLE.test(name) ? name : null
}
/** Code is a name where all of it is one. With a space in it, it may be a command that ends in one. */
const isName = (code: string): boolean => code.length <= NAME_MAX && WHOLE.test(code) && (!/\s/.test(code) || (/^(?:[a-z]:|[~.]{0,2})[\\/]/i.test(code) && !/\s-/.test(code)))
/** A text, and the files it names. */
function named(text: string): Inline[] {
  const out: Inline[] = []
  let from = 0
  for (const m of text.matchAll(WORD)) {
    const name = m[0].length <= NAME_MAX ? HEAD.exec(m[0])?.[0] : undefined
    if (name === undefined) continue
    if (m.index > from) out.push({ kind: 'text', text: text.slice(from, m.index) })
    out.push({ kind: 'file', to: name, of: [{ kind: 'text', text: name }] })
    from = m.index + name.length
  }
  if (from < text.length || out.length === 0) out.push({ kind: 'text', text: text.slice(from) })
  return out
}
/** What is inside a link opens what the link does. */
const unnamed = (of: readonly Inline[]): Inline[] => of.flatMap((x) => (x.kind === 'file' ? unnamed(x.of) : 'of' in x ? [{ ...x, of: unnamed(x.of) }] : [x]))

export function blocks(text: string): Block[] {
  if (text.length > TEXT_MAX) return text.split(/\n{2,}/).flatMap((t) => (t.trim() === '' ? [] : [{ kind: 'text' as const, of: named(t) }]))
  const root = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
  const urls = new Map(root.children.flatMap((n) => (n.type === 'definition' ? [[n.identifier, n.url] as const] : [])))
  /** As it was written. */
  const raw = (n: Nodes): string => text.slice(n.position?.start.offset, n.position?.end.offset)
  const linked = (url: string | undefined, of: Inline[]): Inline[] => {
    if (url === undefined) return of
    if (WEB.test(url)) return [{ kind: 'link', to: url, of: unnamed(of) }]
    const to = fileOf(url)
    return to === null ? of : [{ kind: 'file', to, of: unnamed(of) }]
  }
  const pictured = (url: string | undefined, alt: string | null | undefined): Inline[] => linked(url, [{ kind: 'text', text: alt || url || '' }])

  const inlines = (nodes: readonly PhrasingContent[], deep = 0): Inline[] => nodes.flatMap((n) => (deep > DEEP ? [{ kind: 'text' as const, text: raw(n) }] : inline(n, deep)))
  const inline = (n: PhrasingContent, deep: number): Inline[] => {
    const inside = (nodes: readonly PhrasingContent[]): Inline[] => inlines(nodes, deep + 1)
    switch (n.type) {
      case 'text':
        return named(n.value)
      case 'inlineCode': {
        const code: Inline = { kind: 'code', text: n.value }
        return isName(n.value) ? [{ kind: 'file', to: n.value, of: [code] }] : [code]
      }
      case 'strong':
        return [{ kind: 'strong', of: inside(n.children) }]
      case 'emphasis':
        return [{ kind: 'em', of: inside(n.children) }]
      case 'delete':
        return [{ kind: 'del', of: inside(n.children) }]
      case 'break':
        return [{ kind: 'break' }]
      case 'link':
        return linked(n.url, inside(n.children))
      case 'linkReference':
        return linked(urls.get(n.identifier), inside(n.children))
      case 'image':
        return pictured(n.url, n.alt)
      case 'imageReference':
        return pictured(urls.get(n.identifier), n.alt)
      default:
        return [{ kind: 'text', text: raw(n) }]
    }
  }
  const block = (n: RootContent, deep: number): Block[] => {
    if (deep > DEEP) return [{ kind: 'text', of: [{ kind: 'text', text: raw(n) }] }]
    const inside = (nodes: readonly RootContent[]): Block[] => nodes.flatMap((c) => block(c, deep + 1))
    switch (n.type) {
      case 'paragraph':
        return [{ kind: 'text', of: inlines(n.children) }]
      case 'heading':
        return [{ kind: 'heading', depth: n.depth, of: inlines(n.children) }]
      case 'blockquote':
        return [{ kind: 'quote', of: inside(n.children) }]
      case 'list':
        return [{ kind: 'list', start: n.ordered ? (n.start ?? 1) : null, items: n.children.map((i) => ({ ...(typeof i.checked === 'boolean' ? { done: i.checked } : {}), of: inside(i.children) })) }]
      case 'code': {
        const lines = n.value.split('\n')
        return [{ kind: 'code', text: lines.slice(0, LINES_MAX).join('\n'), left: Math.max(0, lines.length - LINES_MAX) }]
      }
      case 'table':
        return [{ kind: 'table', align: [...(n.align ?? [])], rows: n.children.map((r) => r.children.map((cell) => inlines(cell.children))) }]
      case 'thematicBreak':
        return [{ kind: 'rule' }]
      case 'definition':
        return []
      default:
        // HTML, and a footnote
        return [{ kind: 'text', of: [{ kind: 'text', text: raw(n) }] }]
    }
  }
  return root.children.flatMap((n) => block(n, 0))
}

/** The words alone, as they are read aloud. */
export const spoken = (of: readonly Inline[]): string => of.map((x) => (x.kind === 'break' ? '\n' : 'text' in x ? x.text : spoken(x.of))).join('')

/** Longer, and it has to be able to break. */
const SHORT = 24
/** Whether a piece of code in a line is drawn on a ground of its own, which makes it no text of that line: a screen reader then
 *  finds nothing to press in a link. */
export const isChip = (code: string, at: { cell: boolean; link: boolean; term: boolean }): boolean => !at.cell && !at.link && !at.term && code.length <= SHORT

const wide = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/gu
/** How many letters wide each column of a table is. */
export function columns(rows: readonly Inline[][][]): number[] {
  const most = Math.max(0, ...rows.map((r) => r.length))
  return Array.from({ length: most }, (_, i) => {
    const letters = rows.map((r) => spoken(r[i] ?? [])).map((x) => x.length + (x.match(wide)?.length ?? 0))
    return Math.min(28, Math.max(4, ...letters))
  })
}
