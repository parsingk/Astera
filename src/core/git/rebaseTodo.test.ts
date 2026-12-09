// The todo the Git panel hands git for an interactive rebase (design §10): one line per commit in the order the person
// left them, a reword as a pick followed by an amend that reads its message file, a drop written out.
import { describe, it, expect } from 'vitest'
import { rebaseTodo, shq } from './rebaseTodo'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)

describe('rebaseTodo', () => {
  it('writes each action and hash on its own line, in order', () => {
    const todo = rebaseTodo(
      [
        { hash: B, action: 'pick' },
        { hash: A, action: 'squash' },
        { hash: C, action: 'fixup' },
        { hash: D, action: 'drop' }
      ],
      () => 'unused'
    )
    expect(todo).toBe(`pick ${B}\nsquash ${A}\nfixup ${C}\ndrop ${D}\n`)
  })

  it('writes a reword as a pick and an amend reading its message file, counting rewords from 1', () => {
    const todo = rebaseTodo(
      [
        { hash: A, action: 'reword', message: 'one' },
        { hash: B, action: 'pick' },
        { hash: C, action: 'reword', message: 'two' }
      ],
      (i) => `/g/astera-rebase/${i}.msg`
    )
    expect(todo).toBe(
      `pick ${A}\nexec git commit --amend --allow-empty --cleanup=whitespace -F '/g/astera-rebase/1.msg'\npick ${B}\npick ${C}\nexec git commit --amend --allow-empty --cleanup=whitespace -F '/g/astera-rebase/2.msg'\n`
    )
  })

  it('never leaves a dropped commit out, as git refuses a todo missing a commit', () => {
    expect(rebaseTodo([{ hash: A, action: 'drop' }, { hash: B, action: 'pick' }], () => '')).toContain(`drop ${A}`)
  })
})

describe('shq', () => {
  it('quotes for sh, a single quote closed, escaped and opened again', () => {
    expect(shq('a b')).toBe("'a b'")
    expect(shq("it's")).toBe("'it'\\''s'")
  })
})
