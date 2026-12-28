// A path a remote file command names, checked before anything touches the disk (remote files design, Paths).
import { describe, it, expect } from 'vitest'
import { relPathRefusal, relSegments } from './relPath'

const refusal = (rel: string, allowEmpty = false) => relPathRefusal(rel, { allowEmpty })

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

  // Review Focus 3, and final review C1: a case-insensitive disk is mounted on every platform (a Windows drive in WSL,
  // CIFS, casefold ext4), and nobody keeps a real folder called .GIT, so every case is refused everywhere
  for (const rel of ['.GIT/config', '.Git/x', 'src/.gIt/HEAD'])
    it(`refuses ${rel} with 403`, () => {
      expect(refusal(rel)?.status).toBe(403)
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
