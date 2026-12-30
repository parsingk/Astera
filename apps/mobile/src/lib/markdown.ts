// What an agent wrote, as what the app draws (Mobile M3a design §6). It is text from outside: HTML is shown as text, a picture
// is a link, and a link is one only where it goes to the web.
import type { Nodes, PhrasingContent, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

export type Inline =
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; of: Inline[] }
  | { kind: 'link'; to: string; of: Inline[] }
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

export function blocks(text: string): Block[] {
  if (text.length > TEXT_MAX) return text.split(/\n{2,}/).flatMap((t) => (t.trim() === '' ? [] : [{ kind: 'text' as const, of: [{ kind: 'text' as const, text: t }] }]))
  const root = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
  const urls = new Map(root.children.flatMap((n) => (n.type === 'definition' ? [[n.identifier, n.url] as const] : [])))
  /** As it was written. */
  const raw = (n: Nodes): string => text.slice(n.position?.start.offset, n.position?.end.offset)
  const linked = (url: string | undefined, of: Inline[]): Inline[] => (url !== undefined && WEB.test(url) ? [{ kind: 'link', to: url, of }] : of)
  const pictured = (url: string | undefined, alt: string | null | undefined): Inline[] => linked(url, [{ kind: 'text', text: alt || url || '' }])

  const inlines = (nodes: readonly PhrasingContent[], deep = 0): Inline[] => nodes.flatMap((n) => (deep > DEEP ? [{ kind: 'text' as const, text: raw(n) }] : inline(n, deep)))
  const inline = (n: PhrasingContent, deep: number): Inline[] => {
    const inside = (nodes: readonly PhrasingContent[]): Inline[] => inlines(nodes, deep + 1)
    switch (n.type) {
      case 'text':
        return [{ kind: 'text', text: n.value }]
      case 'inlineCode':
        return [{ kind: 'code', text: n.value }]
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

const wide = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/gu
/** How many letters wide each column of a table is. */
export function columns(rows: readonly Inline[][][]): number[] {
  const most = Math.max(0, ...rows.map((r) => r.length))
  return Array.from({ length: most }, (_, i) => {
    const letters = rows.map((r) => spoken(r[i] ?? [])).map((x) => x.length + (x.match(wide)?.length ?? 0))
    return Math.min(28, Math.max(4, ...letters))
  })
}
