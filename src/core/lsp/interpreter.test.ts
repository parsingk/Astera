import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterpreterLookup, pathInterpreters, venvInterpreterFor } from './interpreter'
import { venvInterpreterPaths } from '../run/python'
import { languageServersOf } from '../settings/languageServers'

const A = path.resolve('rootA')

// pyright's interpreter for a root (design §5 Part 3, the person's decision): the project's venv once allowed for it,
// else the one the person picked, else the first found outside the project; never a batch file. Final review C1: nothing
// inside the project runs to find it: an allowed venv is only checked to exist, and the search outside skips the project
describe('createInterpreterLookup', () => {
  const venv = venvInterpreterPaths(A, process.platform)[0]
  const outside = path.resolve('py', 'python.exe')
  const rig = (existing: string[] = [venv]) => {
    const exists = vi.fn(async (p: string) => existing.includes(p))
    const listOutside = vi.fn(async (_root: string) => [{ path: path.resolve('py', 'python3.cmd'), version: '3.9' }, { path: outside, version: '3.11.4' }])
    return { exists, listOutside, lookup: createInterpreterLookup({ exists, listOutside, platform: process.platform }) }
  }

  it('never runs a project interpreter: an allowed venv is only checked to exist, the search skips the project', async () => {
    const r = rig()
    expect(await r.lookup(A, languageServersOf({ python: { venvProjects: [A] } }))).toBe(venv)
    expect(r.listOutside).not.toHaveBeenCalled()
    expect(await r.lookup(A, languageServersOf(undefined))).toBe(outside)
    expect(r.listOutside).toHaveBeenCalledWith(A)
    // Not allowed: the venv is not even looked at
    expect(r.exists.mock.calls.filter((c) => c[0] === venv)).toHaveLength(1)
  })

  it('takes the person’s own interpreter before the one found, and none while Python is off', async () => {
    const own = path.resolve('mine', 'python.exe')
    const r = rig()
    expect(await r.lookup(A, languageServersOf({ python: { interpreter: own } }))).toBe(own)
    expect(await r.lookup(A, languageServersOf({ python: { enabled: false } }))).toBeNull()
    expect(await rig([]).lookup(A, languageServersOf({ python: { venvProjects: [A] } }))).toBe(outside)
  })

  it('names the venv found in a project by looking, never by running it', async () => {
    const r = rig()
    expect(await venvInterpreterFor(A, r.exists, process.platform)).toBe(venv)
    expect(await venvInterpreterFor(A, rig([]).exists, process.platform)).toBeNull()
  })
})

// Server language servers (Task 1): a server Host finds its own Python on PATH by looking at the folders, never by
// running anything, python3 before python
describe('pathInterpreters', () => {
  const look = (existing: string[]) => vi.fn(async (p: string) => existing.includes(p))
  it('finds python3 then python on PATH as absolute paths, by looking only', async () => {
    const exists = look(['/usr/bin/python3', '/opt/a/python'])
    const found = await pathInterpreters({ env: { PATH: '/opt/a:/usr/bin' }, exists, platform: 'linux' })
    expect(found.map((i) => i.path)).toEqual(['/usr/bin/python3', '/opt/a/python'])
    const source = readFileSync(fileURLToPath(new URL('./interpreter.ts', import.meta.url)), 'utf8')
    expect(source).not.toMatch(/child_process|execFile|spawn/)
  })
  it('skips relative PATH entries and empty ones', async () => {
    const exists = look(['/usr/bin/python3', 'bin/python3', './python3'])
    const found = await pathInterpreters({ env: { PATH: ':.:bin:/usr/bin' }, exists, platform: 'linux' })
    expect(found.map((i) => i.path)).toEqual(['/usr/bin/python3'])
  })
  it('on win32 looks for python.exe', async () => {
    const exists = look(['C:\\Py\\python.exe'])
    const found = await pathInterpreters({ env: { Path: 'C:\\Py' }, exists, platform: 'win32' })
    expect(found.map((i) => i.path)).toEqual(['C:\\Py\\python.exe'])
  })
  it('names each one found once', async () => {
    const exists = look(['/usr/bin/python3'])
    const found = await pathInterpreters({ env: { PATH: '/usr/bin:/usr/bin' }, exists, platform: 'linux' })
    expect(found).toHaveLength(1)
  })
})
