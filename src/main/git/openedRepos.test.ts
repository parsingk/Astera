import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isSamePath } from '../../core/files/tree'
import { OpenedReposStore, OPENED_REPOS_MAX } from './openedRepos'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-git-opened-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const file = (): string => path.join(dir, 'git-opened-repos.json')
const win32Same = (a: string, b: string): boolean => isSamePath(a, b, 'win32')

describe('OpenedReposStore', () => {
  it('a missing file starts empty and is not a recovery', async () => {
    const store = new OpenedReposStore(file())
    expect(await store.load()).toEqual({ recovered: false })
    expect(store.list()).toEqual([])
  })

  it('add keeps one entry per folder whatever its case', async () => {
    const store = new OpenedReposStore(file(), win32Same)
    await store.load()
    await store.add('D:\\Repo')
    await store.add('d:\\repo')
    expect(store.list()).toEqual(['d:\\repo'])
    expect(store.has('D:\\REPO')).toBe(true)
  })

  it('lists the most recently used first, and touch moves to the front', async () => {
    const store = new OpenedReposStore(file())
    await store.load()
    await store.add('/a')
    await store.add('/b')
    expect(store.list()).toEqual(['/b', '/a'])
    await store.touch('/a')
    expect(store.list()).toEqual(['/a', '/b'])
    await store.touch('/absent')
    expect(store.list()).toEqual(['/a', '/b'])
  })

  it('add past the limit drops the oldest', async () => {
    const store = new OpenedReposStore(file())
    await store.load()
    for (let i = 0; i <= OPENED_REPOS_MAX; i++) await store.add(`/r${i}`)
    expect(store.list()).toHaveLength(OPENED_REPOS_MAX)
    expect(store.list()[0]).toBe(`/r${OPENED_REPOS_MAX}`)
    expect(store.has('/r0')).toBe(false)
  })

  it('remove persists', async () => {
    const a = new OpenedReposStore(file())
    await a.load()
    await a.add('/x')
    await a.add('/y')
    await a.remove('/x')
    const b = new OpenedReposStore(file())
    await b.load()
    expect(b.list()).toEqual(['/y'])
  })

  it('a broken file starts empty, keeps a .bak and says recovered', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new OpenedReposStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.list()).toEqual([])
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe('{ not json')
  })

  it('drops entries that are not strings', async () => {
    await fs.writeFile(file(), JSON.stringify({ repos: ['/ok', 3, null, ''] }), 'utf8')
    const store = new OpenedReposStore(file())
    expect(await store.load()).toEqual({ recovered: false })
    expect(store.list()).toEqual(['/ok'])
  })
})
