// One of the computer's files, opened on this phone (Mobile M3d design §4.2): the module holds what came of it in the app's cache
// and plays it from there, and `lib/film.ts` knows what is read next.
import Link from '../modules/astera-link'
import { createFilm } from './lib/film'

type Wants = Parameters<typeof createFilm>[0]
export interface OpenFilm {
  /** What `FilmView` and `Link.filmFirst` know it by. */
  id: string
  /** Where it is. Nothing but the module may read it before it is whole. */
  path: string
  need(offset: number, length: number): void
  retry(): void
  /** Nothing of it stays: false where the phone would not delete it. */
  close(): Promise<boolean>
}

/** Rejects with the code `NO_ROOM`. */
export async function openFilm(o: Omit<Wants, 'put'> & { name: string }): Promise<OpenFilm> {
  const id = Link.newId()
  const path = await Link.filmOpen(id, o.size, o.name)
  const film = createFilm({ ...o, put: (offset, base64, sha256) => Link.filmPut(id, offset, base64, sha256) })
  const heard = Link.addListener('need', (e) => void (e.id === id && film.need(e.offset, e.length)))
  return {
    id, path, need: film.need, retry: film.retry,
    close: () => {
      heard.remove()
      film.close()
      return Link.filmClose(id)
    }
  }
}
