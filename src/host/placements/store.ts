// The files of the work orders a paired computer handed this one (several-remotes design §10): the pieces of the commits that
// arrive, and of finished work its evidence and the bundle its commits go back in. One folder a key, under the profile. A key
// was checked to be one before it gets here (isPlacementKey), so it names no other folder.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isPlacementKey } from '../../core/remote/placements'

export interface PlacementFiles {
  /** Keeps one piece, and answers which are held. A piece of another bundle than the last drops that one's. */
  put(key: string, sha256: string, index: number, data: Buffer): Promise<number[]>
  held(key: string, sha256: string): Promise<number[]>
  /** The bundle in one file, or null while a piece is missing. Its digest is the reader's to check. */
  join(key: string, sha256: string, pieces: number): Promise<string | null>
  dropPieces(key: string): Promise<void>
  saveResult(key: string, result: unknown): Promise<void>
  /** Null when none was kept, and for one that cannot be read: it is worked out again. */
  result(key: string): Promise<unknown>
  /** Where the bundle of finished work goes; its folder is there. */
  bundleFile(key: string): Promise<string>
  /** Piece `index` of that bundle in pieces of `size` bytes, or null past its end or when there is none. */
  piece(key: string, index: number, size: number): Promise<Buffer | null>
  /** The repository whose ref holds the commit the work started from: said before the ref is made, to let it go by later. */
  savePlace(key: string, root: string): Promise<void>
  place(key: string): Promise<string | null>
  /** When a piece last arrived, as a time in ms. */
  touchedAt(key: string): Promise<number>
  drop(key: string): Promise<void>
  keys(): Promise<string[]>
}

const absent = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

export function createPlacementFiles(root: string): PlacementFiles {
  const at = (key: string, ...rest: string[]): string => path.join(root, key, ...rest)
  const IN = 'in-'
  const names = async (dir: string): Promise<string[]> =>
    await fs.readdir(dir).catch((e: unknown) => {
      if (absent(e)) return []
      throw e
    })
  const held = async (key: string, sha256: string): Promise<number[]> =>
    (await names(at(key, IN + sha256)))
      .filter((n) => /^\d+$/.test(n))
      .map(Number)
      .sort((a, b) => a - b)
  const dropPieces = async (key: string, but?: string): Promise<void> => {
    for (const n of await names(at(key))) if (n.startsWith(IN) && n !== but) await fs.rm(at(key, n), { recursive: true, force: true })
  }
  /** Written beside and moved into place, so a Host that ends in the middle leaves no half that passes for a whole. */
  const write = async (file: string, data: Buffer | string): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(`${file}.tmp`, data)
    await fs.rename(`${file}.tmp`, file)
  }
  const read = async (file: string): Promise<unknown> => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8')) as unknown
    } catch {
      return null
    }
  }

  return {
    put: async (key, sha256, index, data) => {
      await dropPieces(key, IN + sha256)
      await write(at(key, IN + sha256, String(index)), data)
      const now = new Date()
      await fs.utimes(at(key), now, now)
      return await held(key, sha256)
    },
    held,
    join: async (key, sha256, pieces) => {
      const have = new Set(await held(key, sha256))
      for (let i = 0; i < pieces; i++) if (!have.has(i)) return null
      const file = at(key, IN + sha256, 'bundle')
      const out = await fs.open(file, 'w')
      try {
        for (let i = 0; i < pieces; i++) await out.write(await fs.readFile(at(key, IN + sha256, String(i))))
      } finally {
        await out.close()
      }
      return file
    },
    dropPieces: (key) => dropPieces(key),
    saveResult: (key, result) => write(at(key, 'result.json'), JSON.stringify(result)),
    result: (key) => read(at(key, 'result.json')),
    savePlace: (key, root) => write(at(key, 'place.json'), JSON.stringify({ root })),
    place: async (key) => {
      const root = ((await read(at(key, 'place.json'))) as { root?: unknown } | null)?.root
      return typeof root === 'string' ? root : null
    },
    touchedAt: async (key) => (await fs.stat(at(key))).mtimeMs,
    bundleFile: async (key) => {
      await fs.mkdir(at(key), { recursive: true })
      return at(key, 'result.bundle')
    },
    piece: async (key, index, size) => {
      let file: fs.FileHandle
      try {
        file = await fs.open(at(key, 'result.bundle'), 'r')
      } catch (e) {
        if (absent(e)) return null
        throw e
      }
      try {
        const { bytesRead, buffer } = await file.read(Buffer.alloc(size), 0, size, index * size)
        return bytesRead === 0 ? null : buffer.subarray(0, bytesRead)
      } finally {
        await file.close()
      }
    },
    drop: async (key) => {
      await fs.rm(at(key), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
    keys: async () => (await names(root)).filter(isPlacementKey)
  }
}
