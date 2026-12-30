import { describe, expect, it } from 'vitest'
import { blocks, columns, LINES_MAX, spoken, TEXT_MAX, type Block, type Inline } from './markdown'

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
      { kind: 'text', of: [{ kind: 'link', to: 'https://x.y/a.png', of: [text('구조')] }, text(' '), { kind: 'link', to: 'https://x.y/b.png', of: [text('https://x.y/b.png')] }, text(' '), text('집')] }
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
