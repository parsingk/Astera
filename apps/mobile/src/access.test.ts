// What a screen reader, a finger and large text need of every screen, as far as the source says it. How large a thing is to
// the finger and what is cut are seen on a phone only.
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseAst, transformWithEsbuild } from 'vite'
import { expect, it } from 'vitest'

type Node = { type: string; [key: string]: unknown }
interface Tag {
  /** The file and what it is, for whoever reads the failure. */
  at: string
  name: string
  props: Map<string, Node | null>
  /** Everything within it, itself left out. */
  within: Tag[]
  /** What it was given to hold, which the one that uses it wrote. */
  given: boolean
}

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string'
const below = (n: Node): Node[] => Object.values(n).flat().filter(isNode)
const nameOf = (n: Node): string => (n.type === 'JSXMemberExpression' ? `${nameOf(n.object as Node)}.${nameOf(n.property as Node)}` : String(n.name))

function tagsOf(n: Node, file: string): Tag[] {
  if (n.type !== 'JSXElement') return below(n).flatMap((b) => tagsOf(b, file))
  const { name, attributes } = n.openingElement as { name: Node; attributes: Node[] }
  const props = new Map(attributes.filter((a) => a.type === 'JSXAttribute').map((a) => [nameOf(a.name as Node), a.value as Node | null]))
  const children = n.children as Node[]
  const within = children.flatMap((b) => tagsOf(b, file))
  const given = children.some((b) => b.type === 'JSXExpressionContainer' && (b.expression as Node).type === 'Identifier' && (b.expression as Node).name === 'children')
  const says = [...props].map(([k, v]) => (v?.type === 'Literal' ? `${k}=${String(v.value)}` : k)).join(' ')
  // A tag may be handed over in an attribute as well: `end={<Icon />}`
  return [{ at: `${file} <${nameOf(name)} ${says}>`, name: nameOf(name), props, within, given }, ...within, ...attributes.flatMap((a) => tagsOf(a, file))]
}

const root = fileURLToPath(new URL('.', import.meta.url))
const tags: Tag[] = []
for (const file of globSync('{ui,app}/**/*.tsx', { cwd: root })) {
  const { code } = await transformWithEsbuild(readFileSync(root + file, 'utf8'), file, { jsx: 'preserve', target: 'esnext', sourcemap: false })
  tags.push(...tagsOf(parseAst(code, { jsx: true }) as unknown as Node, file.replaceAll('\\', '/')))
}
const failing = (is: (t: Tag) => boolean): string[] => tags.filter(is).map((t) => t.at)
const has = (t: Tag, prop: string): boolean => t.props.has(prop)
const holdsText = (t: Tag): boolean => t.given || t.within.some((w) => w.name === 'Text')
/** For the finger only: what it does is done for a screen reader in another way. An iPhone goes by the first, Android by both. */
const hidden = (t: Tag): boolean => has(t, 'accessible') && (t.props.get('importantForAccessibility') as { value?: string } | undefined)?.value === 'no'
/** A height of its own that no text can stretch: a number in the style it is written with. */
function fixed(n: Node | null | undefined): boolean {
  if (!n) return false
  // A shadow's has a height too, which is how far it falls
  if (n.type === 'Property' && nameOf(n.key as Node) === 'shadowOffset') return false
  if (n.type === 'Property' && nameOf(n.key as Node) === 'height') return (n.value as Node).type === 'Literal'
  return below(n).some(fixed)
}

it('reads every screen', () => {
  expect(tags.filter((t) => t.name === 'Pressable').length).toBeGreaterThan(40)
})
it('says of all that can be pressed what it is', () => {
  expect(failing((t) => t.name === 'Pressable' && !has(t, 'accessibilityRole') && !hidden(t))).toEqual([])
  expect(failing((t) => t.name === 'Text' && has(t, 'onPress') && !has(t, 'accessibilityRole'))).toEqual([])
})
it('names what shows no words', () => {
  expect(failing((t) => t.name === 'Pressable' && !has(t, 'accessibilityLabel') && !holdsText(t) && !hidden(t))).toEqual([])
  // The phone says itself that it is typed in; not what
  expect(failing((t) => t.name === 'TextInput' && !has(t, 'accessibilityLabel'))).toEqual([])
})
it('names a list or a part of the settings as what it heads', () => {
  // Taken together to be read as one, the title in it is no longer known for one
  const titles = (t: Tag): boolean => t.name === 'View' && has(t, 'accessible') && !has(t, 'accessibilityRole') && t.within.some((w) => w.name === 'Text' && (w.props.get('as') as { value?: string } | undefined)?.value === 'section')
  expect(failing(titles)).toEqual([])
})
it('reads out what comes up by itself, on an iPhone too', () => {
  // Only Android does by the attribute alone (ui/Live.tsx)
  const quiet = new Set(tags.filter((t) => has(t, 'accessibilityLiveRegion')).map((t) => t.at.split(' ')[0]))
  expect([...quiet].filter((file) => !/\buseSaid\(/.test(readFileSync(root + file, 'utf8')))).toEqual([])
})
it('says whose words they are in a conversation', () => {
  // To the eye their side of the screen says it, or the sign before them
  const words = tags.filter((t) => t.name === 'Long' && t.at.startsWith('ui/Turn.tsx'))
  expect(words.length).toBeGreaterThan(0)
  expect(words.filter((t) => !has(t, 'by')).map((t) => t.at)).toEqual([])
})
it('moves nothing by itself where the person asked for less of that', () => {
  const moving = [...new Set(tags.map((t) => t.at.split(' ')[0]))].filter((file) => /Animated\.(timing|spring)\(|animated: (true|!)/.test(readFileSync(root + file, 'utf8')))
  expect(moving.length).toBeGreaterThan(2)
  expect(moving.filter((file) => !/isReduceMotionEnabled|\buseStill\(/.test(readFileSync(root + file, 'utf8')))).toEqual([])
})
it('lets text be as large as the person has it', () => {
  expect(failing((t) => has(t, 'allowFontScaling'))).toEqual([])
  const free = (w: Tag): boolean => w.name === 'Text' && !has(w, 'maxFontSizeMultiplier')
  expect(failing((t) => fixed(t.props.get('style')) && t.within.some(free))).toEqual([])
})
