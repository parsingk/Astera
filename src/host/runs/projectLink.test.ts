// Remote render and outputs design §7.8: the file of a project that a printed path names, for a run's console and for
// a remote session's terminal alike
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveProjectLink } from './projectLink'

let dir: string
let root: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plink-'))
  root = path.join(dir, 'proj')
  await fs.mkdir(path.join(root, 'src', 'main', 'java', 'com', 'x'), { recursive: true })
  await fs.mkdir(path.join(root, 'out'))
  await fs.mkdir(path.join(root, 'dir'))
  await fs.writeFile(path.join(root, 'src', 'a.ts'), 'x')
  await fs.writeFile(path.join(root, 'src', 'main', 'java', 'com', 'x', 'App.java'), 'class App {}')
  await fs.writeFile(path.join(root, 'out', 'clip.mp4'), 'x')
  await fs.writeFile(path.join(root, '.env'), 'TOKEN=1')
  await fs.writeFile(path.join(dir, 'outside.txt'), 'x')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('resolveProjectLink', () => {
  it('resolves a relative target from the folder it was printed in', async () => {
    expect(await resolveProjectLink({ root, cwd: path.join(root, 'out'), target: 'clip.mp4' })).toEqual({ rel: 'out/clip.mp4' })
    expect(await resolveProjectLink({ root, cwd: root, target: 'out/clip.mp4' })).toEqual({ rel: 'out/clip.mp4' })
    expect(await resolveProjectLink({ root, cwd: path.join(root, 'out'), target: '../src/a.ts' })).toEqual({ rel: 'src/a.ts' })
  })

  it('resolves an absolute target inside the project', async () => {
    expect(await resolveProjectLink({ root, cwd: root, target: path.join(root, 'src', 'a.ts') })).toEqual({ rel: 'src/a.ts' })
  })

  it('tries the source roots for a path a stack trace prints', async () => {
    expect(await resolveProjectLink({ root, cwd: root, target: 'com/x/App.java' })).toEqual({ rel: 'src/main/java/com/x/App.java' })
  })

  it('answers null for a target that leaves the project, a folder, a missing file and a credential file', async () => {
    for (const target of ['../outside.txt', path.join(dir, 'outside.txt'), 'dir', 'nope.txt', '.env', '.', ''])
      expect(await resolveProjectLink({ root, cwd: root, target }), target).toBeNull()
  })
})
