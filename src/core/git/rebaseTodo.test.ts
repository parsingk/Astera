// The todo the Git panel hands git for an interactive rebase (design §10): one line per commit in the order the person
// left them, a chain whose message the panel sets (a reword, a squash) between an exec noting HEAD and an amend run only
// when HEAD moved, each squash folded as a fixup with the message joined here, a drop written out, and a branch moved
// after the chain that holds its commit.
import { describe, it, expect } from 'vitest'
import { rebaseTodo, shq } from './rebaseTodo'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)

const ORIGINAL: Record<string, string> = { [A]: 'msg a\n', [B]: '#7 msg b\n\nbody b  \n', [C]: 'msg c\n', [D]: 'msg d\n' }
const o = { message: (h: string) => ORIGINAL[h], file: (name: string) => `/g/astera-rebase/${name}` }
const before = (k: number): string => `exec git rev-parse HEAD >'/g/astera-rebase/${k}.head'`
const amend = (k: number): string => `exec test "$(git rev-parse HEAD)" = "$(cat '/g/astera-rebase/${k}.head')" || git commit --amend --allow-empty --cleanup=whitespace -F '/g/astera-rebase/${k}.msg'`
const lines = (...l: string[]): string => l.map((x) => x + '\n').join('')

describe('rebaseTodo', () => {
  it('writes picks, fixups and drops as they are, with no message to set', () => {
    const r = rebaseTodo(
      [
        { hash: B, action: 'pick' },
        { hash: C, action: 'fixup' },
        { hash: D, action: 'drop' },
        { hash: A, action: 'pick' }
      ],
      o
    )
    expect(r).toEqual({ todo: lines(`pick ${B}`, `fixup ${C}`, `drop ${D}`, `pick ${A}`), files: [] })
  })

  it('sets a reword message only when the pick made a commit, so a skipped pick leaves the commit before it alone', () => {
    const r = rebaseTodo(
      [
        { hash: A, action: 'reword', message: 'one\r\n\r\nbody  ' },
        { hash: B, action: 'pick' },
        { hash: C, action: 'reword', message: 'two' }
      ],
      o
    )
    expect(r.todo).toBe(lines(before(1), `pick ${A}`, amend(1), `pick ${B}`, before(2), `pick ${C}`, amend(2)))
    expect(r.files).toEqual([
      { name: '1.msg', text: 'one\n\nbody\n' },
      { name: '2.msg', text: 'two\n' }
    ])
  })

  it('joins a squash chain message itself, keeping lines that start with #, and folds each squash as a fixup', () => {
    const r = rebaseTodo(
      [
        { hash: A, action: 'pick' },
        { hash: B, action: 'squash' },
        { hash: D, action: 'drop' },
        { hash: C, action: 'fixup' }
      ],
      o
    )
    expect(r.todo).toBe(lines(before(1), `pick ${A}`, `fixup ${B}`, `drop ${D}`, `fixup ${C}`, amend(1)))
    expect(r.files).toEqual([{ name: '1.msg', text: 'msg a\n\n#7 msg b\n\nbody b\n' }])
  })

  it('starts a squash chain from the reworded message', () => {
    const r = rebaseTodo(
      [
        { hash: A, action: 'reword', message: '#42 title' },
        { hash: B, action: 'squash' }
      ],
      o
    )
    expect(r.files).toEqual([{ name: '1.msg', text: '#42 title\n\n#7 msg b\n\nbody b\n' }])
  })

  it('moves a branch after the chain holding its commit, and after a dropped commit at once', () => {
    const r = rebaseTodo(
      [
        { hash: D, action: 'drop' },
        { hash: A, action: 'reword', message: 'x' },
        { hash: B, action: 'fixup' },
        { hash: C, action: 'pick' }
      ],
      { ...o, updateRefs: [{ ref: 'refs/heads/side', at: A }, { ref: 'refs/heads/gone', at: D }, { ref: 'refs/heads/tip', at: C }] }
    )
    expect(r.todo).toBe(lines(`drop ${D}`, 'update-ref refs/heads/gone', before(1), `pick ${A}`, `fixup ${B}`, amend(1), 'update-ref refs/heads/side', `pick ${C}`, 'update-ref refs/heads/tip'))
  })
})

describe('shq', () => {
  it('quotes for sh, a single quote closed, escaped and opened again', () => {
    expect(shq('a b')).toBe("'a b'")
    expect(shq("it's")).toBe("'it'\\''s'")
  })
})
