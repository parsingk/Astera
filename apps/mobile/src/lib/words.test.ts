import { describe, expect, it } from 'vitest'
import { flow, inside, linesIn, plain, whole } from './words'

const J = String.fromCharCode(0x2060)
const seen = (s: string): string => s.replaceAll(J, '~')

describe('words that are not cut at the end of a line', () => {
  it.each([
    ['연결합니다.', '연~결~합~니~다~.'],
    ['PC에서 하던 작업', 'PC~에~서 하~던 작~업'],
    ['2분 전', '2~분 전'],
    ['Connect to a PC', 'Connect to a PC'],
    ['가\n나다', '가\n나~다'],
    ['좋👍아', '좋~👍~아'],
    ['', '']
  ])('%j', (text, want) => expect(seen(whole(text))).toBe(want))
})

describe('lines broken by hand', () => {
  it('stay at the usual size of text', () => expect(flow('설정 앱에서 허용하거나\n직접 입력해 주세요.', 1)).toBe('설정 앱에서 허용하거나\n직접 입력해 주세요.'))
  it('run on where the text is large, and a new sentence keeps its line', () => {
    expect(flow('연결 코드를\n붙여 넣어 주세요', 2)).toBe('연결 코드를 붙여 넣어 주세요')
    expect(flow('다른 컴퓨터일 수 있습니다.\n연결하지 마세요.', 2)).toBe('다른 컴퓨터일 수 있습니다.\n연결하지 마세요.')
  })
  it('run on with no space in Japanese, which has none between its words', () => {
    expect(flow('接続コードを\n貼り付けてください', 2)).toBe('接続コードを貼り付けてください')
    expect(flow('PCの\nAstera を更新', 2)).toBe('PCのAstera を更新')
    expect(flow('接続しないでください。\n番号が違います。', 2)).toBe('接続しないでください。\n番号が違います。')
  })
})

describe('what is cut to some lines', () => {
  it('has as many as were asked for at the usual size', () => expect([linesIn(1, 1), linesIn(2, 1.3)]).toEqual([1, 2]))
  it('has twice as many of large text, a line of which holds a word or two', () => expect([linesIn(1, 1.31), linesIn(2, 2)]).toEqual([2, 4]))
})

describe('inside', () => {
  it('keeps a word whole over the edge of what is drawn in another way', () => {
    expect(seen(inside('와 끝', true, false))).toBe('~와 끝')
    expect(seen(inside('값은', false, true))).toBe('값~은~')
    expect(seen(inside(' 두 ', true, true))).toBe(' 두 ')
    expect(seen(inside('see ', false, true))).toBe('see ')
  })
})

describe('plain', () => {
  it('is one line, with nothing in it that turns the text around', () => {
    const [rlo, isolate] = [0x202e, 0x2067].map((n) => String.fromCharCode(n))
    expect(plain(` 가\n\t나${rlo}다${isolate}\u0007 `)).toBe('가 나다')
    expect(plain('👩‍👩‍👧 عربي')).toBe('👩‍👩‍👧 عربي')
  })
})
