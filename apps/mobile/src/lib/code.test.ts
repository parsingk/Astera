import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { inked, type Ink } from './code'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')
/** What of a line has an ink, in short. */
const of = (line: string, file: string): string[] => inked(line, file).flatMap((p) => (p.ink === 'text' ? [] : [`${p.ink}:${p.text}`]))

describe('a line of code', () => {
  it.each<[string, string, `${Ink}:${string}`[]]>([
    ['a.ts', "import { ApiError } from './types'", ['word:import', 'word:from', "string:'./types'"]],
    ['a.ts', 'export function toError(e: ApiError) {', ['word:export', 'word:function', 'name:toError']],
    ['a.tsx', '  const n = 0x1f + 1_000.5e3 // so many', ['word:const', 'number:0x1f', 'number:1_000.5e3', 'comment:// so many']],
    ['a.ts', '  code: e.code ?? `a ${b} "c"`, /* why */ d', ['string:`a ${b} "c"`', 'comment:/* why */']],
    ['a.ts', ' * the middle of a remark', ['comment: * the middle of a remark']],
    ['a.ts', "const url = 'https://x.y' // there", ['word:const', "string:'https://x.y'", 'comment:// there']],
    ['a.ts', "'it\\'s' + v1", ["string:'it\\'s'"]],
    ['a.rs', "fn first<'a>(x: &'a str) -> u8 {", ['word:fn', 'name:first']],
    ['a.py', "def go(self): # don't", ['word:def', 'name:go', 'word:self', "comment:# don't"]],
    ['a.sh', 'echo "$#" ${#x} # how many', ['string:"$#"', 'comment:# how many']],
    ['Dockerfile', '# from here', ['comment:# from here']],
    ['a.sql', "select 1 -- 'one'", ['word:select', 'number:1', "comment:-- 'one'"]],
    ['a.css', '  color: #fff; /* white */', ['comment:/* white */']],
    ['a.html', '<a href="x"><!-- y --></a>', ['string:"x"', 'comment:<!-- y -->']],
    ['a.json', '{ "n": 12, "ok": true }', ['string:"n"', 'number:12', 'string:"ok"', 'word:true']]
  ])('%s: %s', (file, line, inks) => expect(of(line, file)).toEqual(inks))

  it('of a file nobody knows, and of plain words, is as it is', () => {
    for (const f of ['README.md', 'notes.txt', 'LICENSE', 'x.unknown', '']) expect(inked("don't import 1 // this", f)).toEqual([{ text: "don't import 1 // this", ink: 'text' }])
    expect(inked('', 'a.ts')).toEqual([])
  })

  it('is all there, whatever it is', () => {
    const files = ['src/host/phoneReads.ts', 'apps/mobile/src/ui/Markdown.tsx', 'src/renderer/src/styles.css', 'package.json', '.github/workflows/ci.yml', 'README.md', 'scripts/mac-check/ci.mjs', 'apps/mobile/modules/astera-link/android/src/main/java/run/astera/link/Link.kt', 'src/core/i18n/messages/ko.ts', 'apps/mobile/src/lib/code.test.ts']
    for (const f of files) {
      const lines = readFileSync(path.join(ROOT, f), 'utf8').split('\n')
      expect(lines.length, f).toBeGreaterThan(5)
      for (const line of lines) expect(inked(line, f).map((p) => p.text).join(''), f).toBe(line)
    }
  })
  it('of quotes that never close is read at once', () => {
    const from = performance.now()
    for (const line of [`'${'\\'.repeat(2_000)}`, '"'.repeat(1_999), `${'/*'.repeat(1_000)}`, "'a".repeat(1_000)]) expect(inked(line, 'a.ts').map((p) => p.text).join('')).toBe(line)
    expect(performance.now() - from).toBeLessThan(100)
  })
})
