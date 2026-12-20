// A path a remote file command names, checked before anything touches the disk (remote files design, Paths).
import { describe, it, expect } from 'vitest'
import { relPathRefusal, relSegments } from './relPath'

const refusal = (rel: string, allowEmpty = false, platform = 'linux') => relPathRefusal(rel, { allowEmpty, platform })

describe('relPathRefusal', () => {
  for (const rel of ['/x', 'C:x', 'C:\\x', '\\\\server\\s', 'a\\b', 'a/./b', 'a/../b', '..', '.', 'a//b', 'a/b/', 'a\u0000b', 'a\u0007b', 'a\u007fb'])
    it(`refuses ${JSON.stringify(rel)} with 400`, () => {
      expect(refusal(rel)?.status).toBe(400)
    })

  it('refuses an empty path where a file is needed, and allows it for the root itself', () => {
    expect(refusal('')?.status).toBe(400)
    expect(refusal('', true)).toBeNull()
  })

  for (const rel of ['.git', '.git/config', 'sub/.git/HEAD'])
    it(`refuses ${rel} with 403 for everyone`, () => {
      expect(refusal(rel)?.status).toBe(403)
    })

  // Review Focus 3: win32 and darwin fold case, so `.GIT` is the same folder there
  for (const platform of ['win32', 'darwin'])
    for (const rel of ['.GIT/config', '.Git/x'])
      it(`refuses ${rel} with 403 on ${platform}`, () => {
        expect(refusal(rel, false, platform)?.status).toBe(403)
      })

  it('leaves .GIT alone on linux, where it is another folder', () => {
    expect(refusal('.GIT/config', false, 'linux')).toBeNull()
  })

  for (const rel of ['src/a.ts', '.github/workflows/ci.yml', '.gitignore', '문서/메모.md', 'a b/c.txt'])
    it(`allows ${rel}`, () => {
      expect(refusal(rel)).toBeNull()
    })

  it('names the path it refused, never anything resolved', () => {
    expect(refusal('a/../b')?.message).toContain('a/../b')
  })
})

describe('relSegments', () => {
  it('splits on / and gives no segment for the root', () => {
    expect(relSegments('src/a.ts')).toEqual(['src', 'a.ts'])
    expect(relSegments('')).toEqual([])
  })
})
