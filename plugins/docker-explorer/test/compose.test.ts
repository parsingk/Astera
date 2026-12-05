// The open project's Compose files (PE-04's Run Configuration link): the ones in its root, never one reached through a
// link out of it, and Windows paths compared without case.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'

const { COMPOSE_FILES, composeFilesIn, insideRoot, markProjects } = await import('../lib/compose.mjs')

const made: string[] = []
const temp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'astera-docker-compose-'))
  made.push(d)
  return d
}
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})

/** Paths as given, every one a file: for comparing paths of another OS than the one the test runs on. */
const fsStub = { realpath: async (p: string) => p, stat: async () => ({ isFile: () => true }) }

describe('Compose files', () => {
  it('knows the four names Compose reads', () => {
    expect([...COMPOSE_FILES]).toEqual(['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'])
  })

  it('finds the Compose files in the root', async () => {
    const root = temp()
    for (const f of ['compose.yaml', 'docker-compose.yml', 'other.yaml']) writeFileSync(path.join(root, f), 'services: {}\n')
    mkdirSync(path.join(root, 'compose.yml'))
    expect(await composeFilesIn(root, fs, process.platform)).toEqual([path.join(root, 'compose.yaml'), path.join(root, 'docker-compose.yml')])
    expect(await composeFilesIn(path.join(root, 'missing'), fs, process.platform)).toEqual([])
  })

  it('refuses a file reached through a link out of the root', async () => {
    const root = temp()
    const outside = temp()
    writeFileSync(path.join(outside, 'compose.yaml'), 'services: {}\n')
    // A junction needs no privilege on Windows; elsewhere a directory link
    symlinkSync(outside, path.join(root, 'sub'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await insideRoot(root, path.join(root, 'sub', 'compose.yaml'), fs, process.platform)).toBe(false)
    expect(await insideRoot(root, path.join(outside, 'compose.yaml'), fs, process.platform)).toBe(false)
    writeFileSync(path.join(root, 'compose.yaml'), 'services: {}\n')
    expect(await insideRoot(root, path.join(root, 'compose.yaml'), fs, process.platform)).toBe(true)
    // The root itself is not inside itself, and a file that is not there is not inside anything
    expect(await insideRoot(root, root, fs, process.platform)).toBe(false)
    expect(await insideRoot(root, path.join(root, 'nope.yaml'), fs, process.platform)).toBe(false)
  })

  it('compares Windows paths without case', async () => {
    expect(await insideRoot('C:\\Work\\App', 'c:\\work\\app\\compose.yaml', fsStub, 'win32')).toBe(true)
    expect(await insideRoot('C:\\Work\\App', 'C:\\Work\\AppX\\compose.yaml', fsStub, 'win32')).toBe(false)
    expect(await insideRoot('C:\\Work\\App\\', 'C:\\Work\\App\\deep\\compose.yaml', fsStub, 'win32')).toBe(true)
    // POSIX paths keep their case
    expect(await insideRoot('/work/App', '/work/app/compose.yaml', fsStub, 'linux')).toBe(false)
  })

  it('marks the projects whose files are in the open project', async () => {
    const projects = [
      { name: 'shop', status: 'running(1)', configFiles: ['C:\\Work\\Shop\\compose.yaml'] },
      { name: 'other', status: 'exited(2)', configFiles: ['D:\\Else\\compose.yaml'] }
    ]
    expect((await markProjects(projects, 'c:\\work\\shop', fsStub, 'win32')).map((p: { inProject: boolean }) => p.inProject)).toEqual([true, false])
    expect((await markProjects(projects, null, fsStub, 'win32')).map((p: { inProject: boolean }) => p.inProject)).toEqual([false, false])
  })
})
