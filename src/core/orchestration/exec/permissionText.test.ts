import { describe, expect, it } from 'vitest'
import { askedFor, permissionText } from './permissionText'

const of = (title?: string, kind?: string, name = 'Goose'): string => askedFor(permissionText(name, { ...(title === undefined ? {} : { title }), ...(kind === undefined ? {} : { kind }) }))

describe('askedFor', () => {
  it('is what is asked for alone, out of the sentence a person is asked with', () => {
    expect(permissionText('Goose', { title: 'npm test', kind: 'execute' })).toBe('외부 에이전트 Goose의 권한 요청: npm test (execute)')
    expect(of('npm test', 'execute')).toBe('npm test')
    expect(of('npm test')).toBe('npm test')
    expect(of(undefined, 'execute')).toBe('execute')
    expect(of('npm test', 'execute', 'My (best) Goose')).toBe('npm test')
  })
  it('leaves out nothing of a command: its lines, brackets of its own and a sentence like this one', () => {
    for (const title of ['a \\\n  && b', 'echo (execute)', 'echo "외부 에이전트 X의 권한 요청: ls"', 'say (hello)']) {
      for (const kind of [undefined, 'execute', 'some_new_kind']) expect(of(title, kind)).toBe(title)
    }
  })
  it('is any other question as it is', () => {
    for (const q of ['어느 쪽으로 할까요? (read)', 'run npm?', '']) expect(askedFor(q)).toBe(q)
  })
})
