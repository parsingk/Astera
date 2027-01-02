import { describe, expect, it } from 'vitest'
import { MEDIA_EXTENSIONS } from '../../../../src/core/files/media'
import { LINES_MAX, TEXT_MAX, blocks, columns, isChip, spoken, type Block, type Inline } from './markdown'

const text = (t: string): Inline => ({ kind: 'text', text: t })
const said = (t: string): Block => ({ kind: 'text', of: [text(t)] })
/** Every word that is drawn. */
const words = (of: readonly (Block | Inline)[]): string => JSON.stringify(of)

describe('blocks', () => {
  it('reads what agents write', () => {
    expect(blocks('## 제목\n\n**굵게** _기울여_ ~~지움~~ `code`')).toEqual([
      { kind: 'heading', depth: 2, of: [text('제목')] },
      { kind: 'text', of: [{ kind: 'strong', of: [text('굵게')] }, text(' '), { kind: 'em', of: [text('기울여')] }, text(' '), { kind: 'del', of: [text('지움')] }, text(' '), { kind: 'code', text: 'code' }] }
    ])
    expect(blocks('> 인용\n\n---\n')).toEqual([{ kind: 'quote', of: [said('인용')] }, { kind: 'rule' }])
    expect(blocks('3. 셋\n4. 넷\n   - 안')).toEqual([{ kind: 'list', start: 3, items: [{ of: [said('셋')] }, { of: [said('넷'), { kind: 'list', start: null, items: [{ of: [said('안')] }] }] }] }])
    expect(blocks('- [x] 끝\n- [ ] 남음')).toEqual([{ kind: 'list', start: null, items: [{ done: true, of: [said('끝')] }, { done: false, of: [said('남음')] }] }])
    expect(blocks('| a | b |\n|:-:|--:|\n| 1 | `2` |')).toEqual([{ kind: 'table', align: ['center', 'right'], rows: [[[text('a')], [text('b')]], [[text('1')], [{ kind: 'code', text: '2' }]]] }])
  })
  it('keeps the lines somebody broke by hand', () => {
    expect(blocks('하나\n둘  \n셋')).toEqual([{ kind: 'text', of: [text('하나\n둘'), { kind: 'break' }, text('셋')] }])
  })
  it('opens links to the web and nothing else', () => {
    expect(blocks('[문서](https://x.y/z) https://a.b')).toEqual([{ kind: 'text', of: [{ kind: 'link', to: 'https://x.y/z', of: [text('문서')] }, text(' '), { kind: 'link', to: 'https://a.b', of: [text('https://a.b')] }] }])
    for (const to of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'intent://x#Intent;end', 'file:///etc/passwd', 'data:text/html,x', 'tel:123', 'astera://x', 'src/orders/cancel.ts:12', '//x.y', ' https://x.y'])
      expect(words(blocks(`[여기](<${to}>)`)), to).not.toContain('"link"')
    expect(blocks('[여기](javascript:alert)')).toEqual([said('여기')])
  })
  it('draws no picture: one on the web is a link to it, by its name', () => {
    expect(blocks('![구조](https://x.y/a.png) ![](https://x.y/b.png) ![집](a.png)')).toEqual([
      { kind: 'text', of: [{ kind: 'link', to: 'https://x.y/a.png', of: [text('구조')] }, text(' '), { kind: 'link', to: 'https://x.y/b.png', of: [text('https://x.y/b.png')] }, text(' '), { kind: 'file', to: 'a.png', of: [text('집')] }] }
    ])
  })
  it('shows HTML as the text it is', () => {
    expect(blocks('<script>alert(1)</script>')).toEqual([said('<script>alert(1)</script>')])
    expect(blocks('a <b onclick="x">b</b>')).toEqual([{ kind: 'text', of: [text('a '), text('<b onclick="x">'), text('b'), text('</b>')] }])
  })
  it('follows a link that is described elsewhere, and shows a footnote as it was written', () => {
    expect(blocks('[문서][a]\n\n[a]: https://x.y')).toEqual([{ kind: 'text', of: [{ kind: 'link', to: 'https://x.y', of: [text('문서')] }] }])
    expect(words(blocks('가[^1]\n\n[^1]: 나'))).toMatch(/\[\^1\].*나/)
  })
  it('cuts a long block of code, and says by how much', () => {
    const [short] = blocks('```ts\na\nb\n```')
    expect(short).toEqual({ kind: 'code', text: 'a\nb', left: 0 })
    const [long] = blocks(`\`\`\`\n${'x\n'.repeat(LINES_MAX + 5)}\`\`\``) as [Extract<Block, { kind: 'code' }>]
    expect([long.text.split('\n').length, long.left]).toEqual([LINES_MAX, 5])
  })
  it('shows what lies too deep, or is too long, as it was written', () => {
    const deep = blocks(`${'> '.repeat(60)}끝`)
    expect(words(deep).split('"quote"').length).toBeLessThan(12)
    expect(words(deep)).toContain('끝')
    expect(words(blocks(Array.from({ length: 40 }, (_, i) => `${' '.repeat(i * 2)}- ${i}`).join('\n')))).toContain('39')
    const long = `# 하나\n\n${'가'.repeat(TEXT_MAX)}\n\n**둘**`
    expect(blocks(long)).toEqual([said('# 하나'), said('가'.repeat(TEXT_MAX)), said('**둘**')])
  })
  it('puts no more than a few marks inside one another', () => {
    const drawn = words(blocks(`${'*'.repeat(3_000)}가${'*'.repeat(3_000)}`))
    expect(drawn).toContain('가')
    expect(drawn.split('"strong"').length).toBeLessThan(12)
  })
  it('reads 256 KB in less than 200 ms', () => {
    const long = '## 제목\n\n주문 조회 API의 **오류** 응답을 `code`로 맞췄습니다.\n\n'.repeat(6_000)
    const from = performance.now()
    blocks(long)
    expect(performance.now() - from).toBeLessThan(200)
  })
  it('is nothing for nothing', () => {
    expect(blocks('')).toEqual([])
    expect(blocks(' \n\n')).toEqual([])
  })
})

describe('a video or an image that is named', () => {
  /** What opens, by the name it is asked for. */
  const files = (t: string): string[] => {
    const of = (x: Block | Inline): string[] => (x.kind === 'file' ? [x.to] : 'of' in x ? x.of.flatMap(of) : x.kind === 'list' ? x.items.flatMap((i) => i.of.flatMap(of)) : x.kind === 'table' ? x.rows.flat(2).flatMap(of) : [])
    return blocks(t).flatMap(of)
  }
  it('opens where it is code, a link or a picture, and stays what it was drawn as', () => {
    expect(blocks('`out/intro.mp4`')).toEqual([{ kind: 'text', of: [{ kind: 'file', to: 'out/intro.mp4', of: [{ kind: 'code', text: 'out/intro.mp4' }] }] }])
    expect(blocks('[`intro.mp4`](out/my%20intro.mp4)')).toEqual([{ kind: 'text', of: [{ kind: 'file', to: 'out/my intro.mp4', of: [{ kind: 'code', text: 'intro.mp4' }] }] }])
    expect(files('![표지](./out/cover.jpg)\n\n| a |\n|--|\n| `b.webp` |\n\n- **`c.MOV`**')).toEqual(['./out/cover.jpg', 'b.webp', 'c.MOV'])
    expect(files('[영상](file:///F:/work/out/intro.mp4) [둘](<file:///home/me/a b.mp4>)')).toEqual(['F:/work/out/intro.mp4', '/home/me/a b.mp4'])
  })
  it('opens in a sentence where it has a folder', () => {
    expect(blocks('영상은 out/intro.mp4에 저장했습니다')).toEqual([{ kind: 'text', of: [text('영상은 '), { kind: 'file', to: 'out/intro.mp4', of: [text('out/intro.mp4')] }, text('에 저장했습니다')] }])
    expect(files('(out/a.mp4, "video/out/b_1_c.png") F:\\work\\out\\d.mov. /home/me/e.gif ../f/g.webm')).toEqual(['out/a.mp4', 'video/out/b_1_c.png', 'F:\\work\\out\\d.mov', '/home/me/e.gif', '../f/g.webm'])
    expect(files(`${'가'.repeat(TEXT_MAX)}\n\nout/intro.mp4`)).toEqual(['out/intro.mp4'])
  })
  it('is not a command, a pattern, another file, or one on the web', () => {
    for (const t of ['`ffmpeg -i a.mov out/intro.mp4`', '`open out/intro.mp4`', '`out/*.png`', '`.mp4`', '`out/intro.mp4:12`', '`src/a.ts`', 'intro.mp4 파일', 'out/a.png.map', 'out/a.mp4/b.ts', 'https://x.y/a.png', '[x](//x.y/a.png)', '[x](https://x.y/a.png)', '`https://x.y/a.png`', '[x](data:image/png;base64,a.png)', '[x](javascript:a.png)', '[x](astera://a/b.png)'])
      expect(files(t), t).toEqual([])
    expect(files('`C:\\My Films\\my intro.mp4` `/home/me/my intro.mp4`')).toEqual(['C:\\My Films\\my intro.mp4', '/home/me/my intro.mp4'])
  })
  it('inside a link to the web, the link opens', () => {
    expect(blocks('[`a.png`](https://x.y/a)')).toEqual([{ kind: 'text', of: [{ kind: 'link', to: 'https://x.y/a', of: [{ kind: 'code', text: 'a.png' }] }] }])
  })
  it('is every kind the computer shows', () => {
    for (const x of MEDIA_EXTENSIONS) expect(files(`\`a.${x}\``), x).toEqual([`a.${x}`])
  })
  it('is looked for in 256 KB in less than 200 ms', () => {
    for (const long of ['a/'.repeat(128_000), 'a.png/'.repeat(43_000), 'out/a.mp4 '.repeat(25_000), '/'.repeat(256_000), 'a.'.repeat(128_000)]) {
      const from = performance.now()
      blocks(long)
      expect(performance.now() - from, long.slice(0, 10)).toBeLessThan(200)
    }
  })
})

describe('spoken', () => {
  it('is the words alone', () => {
    const [b] = blocks('**굵게** `code`와 [문서](https://x.y)  \n끝') as [Extract<Block, { kind: 'text' }>]
    expect(spoken(b.of)).toBe('굵게 code와 문서\n끝')
  })
})

describe('columns', () => {
  it('are as wide as what is in them, within bounds, a Korean letter as two', () => {
    const [b] = blocks(`| a | 이름 | long |\n|---|---|---|\n| 1 | 주문 조회 | ${'x'.repeat(90)} |`) as [Extract<Block, { kind: 'table' }>]
    expect(columns(b.rows)).toEqual([4, 9, 28])
  })
})

describe('a short piece of code', () => {
  const plain = { cell: false, link: false, term: false }
  it('has a ground of its own in a line of text', () => expect(isChip('npm test', plain)).toBe(true))
  it('has none where it has to be able to break, or stands in a table or a terminal', () => {
    expect([isChip('x'.repeat(25), plain), isChip('npm test', { ...plain, cell: true }), isChip('npm test', { ...plain, term: true })]).toEqual([false, false, false])
  })
  // What is no text of the line is nothing a screen reader can press there
  it('has none in a link', () => expect(isChip('out/intro.mp4', { ...plain, link: true })).toBe(false))
})
