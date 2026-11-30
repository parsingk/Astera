import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { takeTurn, inTurn, turnKeyOf } from './turns'
import { makeRepo, tempDir } from './testRepo'
import { comparablePath } from '../files/tree'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

describe('takeTurn', () => {
  it('one asked while another holds the repo starts once that one ends', async () => {
    const repo = path.resolve('turns-repo-a')
    const endFirst = await takeTurn(repo)
    let secondIn = false
    const second = takeTurn(repo).then((end) => ((secondIn = true), end))
    await tick()
    expect(secondIn).toBe(false)
    endFirst()
    ;(await second)()
    expect(secondIn).toBe(true)
  })

  it('one cancelled while it waits ends at once, and the one after it still waits for the turn before it', async () => {
    const repo = path.resolve('turns-repo-b')
    const endFirst = await takeTurn(repo)
    const ac = new AbortController()
    const cancelled = takeTurn(repo, ac.signal)
    let thirdIn = false
    const third = takeTurn(repo).then((end) => ((thirdIn = true), end))
    ac.abort()
    await expect(cancelled).rejects.toThrow(/WORKTREE_CANCELLED/)
    await tick()
    expect(thirdIn).toBe(false)
    endFirst()
    ;(await third)()
    expect(thirdIn).toBe(true)
  })

  it('one already cancelled is refused without waiting', async () => {
    const repo = path.resolve('turns-repo-c')
    const endFirst = await takeTurn(repo)
    const ac = new AbortController()
    ac.abort()
    await expect(takeTurn(repo, ac.signal)).rejects.toThrow(/WORKTREE_CANCELLED/)
    endFirst()
  })

  it('two repos do not wait for each other', async () => {
    const endA = await takeTurn(path.resolve('turns-repo-d'))
    const endB = await takeTurn(path.resolve('turns-repo-e'))
    endA()
    endB()
  })
})

describe('inTurn', () => {
  it('ends the turn when the work throws, so the next one gets in', async () => {
    const repo = path.resolve('turns-repo-f')
    await expect(inTurn(repo, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await inTurn(repo, async () => 'next')).toBe('next')
  })
})

describe('turnKeyOf', () => {
  it('a repo and every worktree of it share one key: the common git directory', async () => {
    const repo = await makeRepo('astera-wt-turnkey-')
    const linked = path.join(await tempDir('astera-wt-turnkey-wt-'), 'linked')
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'linked', linked, 'main'], { cwd: repo, windowsHide: true })
    const fromRepo = await turnKeyOf(repo)
    expect(comparablePath(fromRepo)).toBe(comparablePath(path.join(repo, '.git')))
    expect(comparablePath(await turnKeyOf(linked))).toBe(comparablePath(fromRepo))
  })

  it('a folder git cannot answer for keeps its own path', async () => {
    const plain = await tempDir('astera-wt-turnkey-plain-')
    expect(await turnKeyOf(plain)).toBe(plain)
  })
})
