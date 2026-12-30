import { describe, expect, it } from 'vitest'
import { flow, whole } from './words'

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
})
